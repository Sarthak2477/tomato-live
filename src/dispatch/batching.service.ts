import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../infrastructure/database/prisma.service.js';
import { EtaService, type Coordinates } from '../tracking/eta.service.js';
import type { AvailableRider } from '../riders/rider-search.service.js';

export interface BatchOrderContext {
  id: string;
  restaurant: Coordinates;
  deliveryLat: number | null;
  deliveryLng: number | null;
}

export interface OrderedStop {
  sequence: number;
  orderId: string;
  type: 'PICKUP' | 'DROP';
  lat: number;
  lng: number;
  distanceFromPrevKm: number;
}

interface PendingOrderStops {
  orderId: string;
  status: string;
  pickup: Coordinates | null;
  drop: Coordinates | null;
}

@Injectable()
export class BatchingService {
  private readonly MAX_PICKUP_KM = Number(
    process.env.BATCH_MAX_PICKUP_KM || 2.0,
  );
  private readonly MAX_DROP_KM = Number(process.env.BATCH_MAX_DROP_KM || 3.0);
  private readonly BASE_BATCH_BONUS_KM = 3.0;

  constructor(
    @Inject(PrismaService)
    private readonly prisma: PrismaService,
    @Inject(EtaService)
    private readonly etaService: EtaService,
  ) {}

  async rankCandidates(
    newOrder: BatchOrderContext,
    candidates: AvailableRider[],
    surgeMultiplier = 1.0,
  ): Promise<AvailableRider[]> {
    if (candidates.length <= 1) {
      return candidates;
    }

    const riderIds = candidates.map((c) => c.riderId);
    const activeAssignments = await this.prisma.assignment.findMany({
      where: {
        riderId: { in: riderIds },
        status: 'ACTIVE',
      },
      include: {
        order: {
          select: {
            id: true,
            deliveryLat: true,
            deliveryLng: true,
            restaurant: {
              select: { latitude: true, longitude: true },
            },
          },
        },
      },
    });

    const assignmentsByRider = new Map<string, typeof activeAssignments>();
    for (const assignment of activeAssignments) {
      const list = assignmentsByRider.get(assignment.riderId) ?? [];
      list.push(assignment);
      assignmentsByRider.set(assignment.riderId, list);
    }

    const newDrop =
      newOrder.deliveryLat != null && newOrder.deliveryLng != null
        ? { lat: newOrder.deliveryLat, lng: newOrder.deliveryLng }
        : null;

    const scored = candidates.map((candidate) => {
      const baseDist = candidate.distanceKm ?? 0;
      const riderAssignments = assignmentsByRider.get(candidate.riderId) ?? [];
      let bonusKm = 0;

      // Favour a rider with exactly 1 active order whose pickup & drop are close.
      if (
        riderAssignments.length === 1 &&
        candidate.load < candidate.capacity
      ) {
        const active = riderAssignments[0].order;
        const activePickup =
          active.restaurant.latitude != null &&
          active.restaurant.longitude != null
            ? {
                lat: active.restaurant.latitude,
                lng: active.restaurant.longitude,
              }
            : null;

        const pickupClose =
          activePickup != null &&
          this.etaService.haversineDistance(newOrder.restaurant, activePickup) <=
            this.MAX_PICKUP_KM;

        const activeDrop =
          active.deliveryLat != null && active.deliveryLng != null
            ? { lat: active.deliveryLat, lng: active.deliveryLng }
            : null;

        const dropClose =
          newDrop == null ||
          activeDrop == null ||
          this.etaService.haversineDistance(newDrop, activeDrop) <=
            this.MAX_DROP_KM;

        if (pickupClose && dropClose) {
          bonusKm = this.BASE_BATCH_BONUS_KM * surgeMultiplier;
        }
      }

      // During surge, slightly favour riders with higher remaining capacity.
      const capacityBonus =
        surgeMultiplier > 1.0
          ? Math.max(0, candidate.capacity - candidate.load) * 0.25
          : 0;

      return {
        candidate,
        score: baseDist - bonusKm - capacityBonus,
      };
    });

    scored.sort((a, b) => a.score - b.score);
    return scored.map((entry) => entry.candidate);
  }

  orderStops(
    riderLocation: Coordinates | null,
    orders: PendingOrderStops[],
  ): OrderedStop[] {
    const remaining: {
      orderId: string;
      type: 'PICKUP' | 'DROP';
      lat: number;
      lng: number;
      unlocked: boolean;
    }[] = [];

    for (const order of orders) {
      const isPickedUp = order.status === 'PICKED_UP';

      if (!isPickedUp && order.pickup) {
        remaining.push({
          orderId: order.orderId,
          type: 'PICKUP',
          lat: order.pickup.lat,
          lng: order.pickup.lng,
          unlocked: true,
        });
      }

      if (order.drop) {
        remaining.push({
          orderId: order.orderId,
          type: 'DROP',
          lat: order.drop.lat,
          lng: order.drop.lng,
          unlocked: isPickedUp || !order.pickup,
        });
      }
    }

    const ordered: OrderedStop[] = [];
    let current = riderLocation;

    while (remaining.length > 0) {
      const unlockedIndices = remaining
        .map((stop, idx) => (stop.unlocked ? idx : -1))
        .filter((idx) => idx !== -1);

      if (unlockedIndices.length === 0) {
        break;
      }

      let bestIdx = unlockedIndices[0];
      let bestDist = current
        ? this.etaService.haversineDistance(current, remaining[bestIdx])
        : 0;

      if (current) {
        for (const idx of unlockedIndices.slice(1)) {
          const dist = this.etaService.haversineDistance(
            current,
            remaining[idx],
          );
          if (dist < bestDist) {
            bestDist = dist;
            bestIdx = idx;
          }
        }
      }

      const [chosen] = remaining.splice(bestIdx, 1);

      ordered.push({
        sequence: ordered.length + 1,
        orderId: chosen.orderId,
        type: chosen.type,
        lat: chosen.lat,
        lng: chosen.lng,
        distanceFromPrevKm: Number(bestDist.toFixed(3)),
      });

      current = { lat: chosen.lat, lng: chosen.lng };

      // Unlock the matching DROP once its PICKUP is visited.
      if (chosen.type === 'PICKUP') {
        for (const stop of remaining) {
          if (stop.orderId === chosen.orderId && stop.type === 'DROP') {
            stop.unlocked = true;
          }
        }
      }
    }

    return ordered;
  }

  async getRiderRoute(
    riderId: string,
    riderLocation: Coordinates | null,
  ): Promise<OrderedStop[]> {
    const assignments = await this.prisma.assignment.findMany({
      where: {
        riderId,
        status: 'ACTIVE',
        order: {
          status: { in: ['ACCEPTED', 'READY', 'PICKED_UP'] },
        },
      },
      include: {
        order: {
          select: {
            id: true,
            status: true,
            deliveryLat: true,
            deliveryLng: true,
            restaurant: {
              select: { latitude: true, longitude: true },
            },
          },
        },
      },
    });

    const pending: PendingOrderStops[] = assignments.map((a) => ({
      orderId: a.order.id,
      status: a.order.status,
      pickup:
        a.order.restaurant.latitude != null &&
        a.order.restaurant.longitude != null
          ? {
              lat: a.order.restaurant.latitude,
              lng: a.order.restaurant.longitude,
            }
          : null,
      drop:
        a.order.deliveryLat != null && a.order.deliveryLng != null
          ? { lat: a.order.deliveryLat, lng: a.order.deliveryLng }
          : null,
    }));

    return this.orderStops(riderLocation, pending);
  }
}
