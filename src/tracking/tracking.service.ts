import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../infrastructure/database/prisma.service.js';
import { RiderLocationService } from '../riders/rider.service.js';
import { EtaService } from './eta.service.js';
import { TrackingPublisher } from './tracking.publisher.js';
import type { EtaResult, TrackingEvent } from './tracking.types.js';

@Injectable()
export class TrackingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly etaService: EtaService,
    private readonly riderLocation: RiderLocationService,
    private readonly trackingPublisher: TrackingPublisher,
  ) {}

  async assertCanTrack(orderId: string, customerUserId: string): Promise<void> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        customer: {
          select: { userId: true },
        },
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (order.customer.userId !== customerUserId) {
      throw new ForbiddenException('You cannot track this order');
    }
  }

  async getSnapshot(
    orderId: string,
    customerUserId: string,
  ): Promise<TrackingEvent> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        customer: {
          select: { userId: true },
        },
        restaurant: {
          select: { latitude: true, longitude: true },
        },
        assignments: {
          where: { status: 'ACTIVE' },
          take: 1,
        },
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (order.customer.userId !== customerUserId) {
      throw new ForbiddenException('You cannot track this order');
    }

    const assignment = order.assignments[0] ?? null;

    const riderLocation = assignment
      ? await this.riderLocation.getLocation(assignment.riderId)
      : null;

    const isPickedUp = ['PICKED_UP', 'DELIVERED'].includes(order.status);

    const remainingPrepMinutes = order.estimatedReadyAt
      ? Math.max(0, (order.estimatedReadyAt.getTime() - Date.now()) / 60_000)
      : 0;

    let eta: EtaResult;

    if (
      order.deliveryLat != null &&
      order.deliveryLng != null &&
      order.restaurant.latitude != null &&
      order.restaurant.longitude != null
    ) {
      eta = this.etaService.calculate({
        rider: riderLocation
          ? { lat: riderLocation.lat, lng: riderLocation.lng }
          : null,
        restaurant: {
          lat: order.restaurant.latitude,
          lng: order.restaurant.longitude,
        },
        customer: {
          lat: order.deliveryLat,
          lng: order.deliveryLng,
        },
        remainingPrepMinutes,
        isPickedUp,
      });
    } else {
      eta = {
        minutes: null,
        estimatedDeliveryAt: null,
        reason: 'COORDINATES_UNAVAILABLE',
      };
    }

    return {
      type: 'snapshot',
      orderId,
      timestamp: new Date().toISOString(),
      data: {
        status: order.status,
        rider: assignment
          ? {
              id: assignment.riderId,
              location: riderLocation,
            }
          : null,
        eta,
      },
    };
  }

  async publishRiderLocation(
    riderId: string,
    lat: number,
    lng: number,
  ): Promise<void> {
    const assignments = await this.prisma.assignment.findMany({
      where: {
        riderId,
        status: 'ACTIVE',
        order: {
          status: {
            in: ['ACCEPTED', 'PICKED_UP'],
          },
        },
      },
      include: {
        order: {
          include: {
            restaurant: {
              select: { latitude: true, longitude: true },
            },
          },
        },
      },
    });

    for (const assignment of assignments) {
      const order = assignment.order;
      const isPickedUp = order.status === 'PICKED_UP';
      const remainingPrepMinutes = order.estimatedReadyAt
        ? Math.max(0, (order.estimatedReadyAt.getTime() - Date.now()) / 60_000)
        : 0;

      const eta: EtaResult =
        order.deliveryLat != null &&
        order.deliveryLng != null &&
        order.restaurant.latitude != null &&
        order.restaurant.longitude != null
          ? this.etaService.calculate({
              rider: { lat, lng },
              restaurant: {
                lat: order.restaurant.latitude,
                lng: order.restaurant.longitude,
              },
              customer: {
                lat: order.deliveryLat,
                lng: order.deliveryLng,
              },
              remainingPrepMinutes,
              isPickedUp,
            })
          : {
              minutes: null,
              estimatedDeliveryAt: null,
              reason: 'COORDINATES_UNAVAILABLE',
            };

      await this.trackingPublisher.publishLocation(
        order.id,
        lat,
        lng,
        eta as unknown as Record<string, unknown>,
      );
    }
  }
}
