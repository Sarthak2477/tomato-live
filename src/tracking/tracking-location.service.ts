import { Injectable } from '@nestjs/common';
import { PrismaService } from '../infrastructure/database/prisma.service.js';
import { EtaService } from './eta.service.js';
import { TrackingPublisher } from './tracking.publisher.js';
import type { EtaResult } from './tracking.types.js';

@Injectable()
export class TrackingLocationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly etaService: EtaService,
    private readonly trackingPublisher: TrackingPublisher,
  ) {}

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
