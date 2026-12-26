import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import type { TrackingEvent } from './tracking.types.js';

@Injectable()
export class TrackingPublisher implements OnModuleDestroy {
  private readonly publisher: Redis;

  constructor() {
    this.publisher = new Redis({
      host: process.env.REDIS_HOST || 'localhost',
      port: Number(process.env.REDIS_PORT || 6379),
      maxRetriesPerRequest: null,
    });
  }

  async publish(orderId: string, event: TrackingEvent): Promise<void> {
    const channel = `tracking:${orderId}`;
    await this.publisher.publish(channel, JSON.stringify(event));
  }

  async publishStatus(orderId: string, status: string): Promise<void> {
    await this.publish(orderId, {
      type: 'order_update',
      orderId,
      timestamp: new Date().toISOString(),
      data: { status },
    });
  }

  async publishLocation(
    orderId: string,
    lat: number,
    lng: number,
    eta: Record<string, unknown>,
  ): Promise<void> {
    await this.publish(orderId, {
      type: 'location_update',
      orderId,
      timestamp: new Date().toISOString(),
      data: {
        location: { lat, lng },
        eta,
      },
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.publisher.quit();
  }
}
