import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import { Observable, Subject } from 'rxjs';
import type { TrackingEvent } from './tracking.types.js';

@Injectable()
export class TrackingGateway implements OnModuleInit, OnModuleDestroy {
  private readonly subscriber: Redis;
  private readonly channels = new Map<string, Subject<TrackingEvent>>();
  private readonly listenerCounts = new Map<string, number>();

  constructor() {
    this.subscriber = new Redis({
      host: process.env.REDIS_HOST || 'localhost',
      port: Number(process.env.REDIS_PORT || 6379),
      lazyConnect: true,
      maxRetriesPerRequest: null,
    });
  }

  async onModuleInit(): Promise<void> {
    await this.subscriber.connect();
    await this.subscriber.psubscribe('tracking:*');

    this.subscriber.on('pmessage', (_pattern, channel, message) => {
      const orderId = channel.replace('tracking:', '');
      const subject = this.channels.get(orderId);

      if (!subject) return;

      try {
        const event = JSON.parse(message) as TrackingEvent;
        subject.next(event);
      } catch {
        // Ignore malformed Redis messages.
        // Do not log access tokens or message contents.
      }
    });
  }

  subscribe(orderId: string): Observable<TrackingEvent> {
    return new Observable((subscriber) => {
      let subject = this.channels.get(orderId);

      if (!subject) {
        subject = new Subject<TrackingEvent>();
        this.channels.set(orderId, subject);
      }

      this.listenerCounts.set(
        orderId,
        (this.listenerCounts.get(orderId) || 0) + 1,
      );

      const subscription = subject.subscribe(subscriber);

      return () => {
        subscription.unsubscribe();

        const remaining = (this.listenerCounts.get(orderId) || 1) - 1;

        if (remaining <= 0) {
          this.listenerCounts.delete(orderId);
          const current = this.channels.get(orderId);
          if (current === subject) {
            current?.complete();
            this.channels.delete(orderId);
          }
        } else {
          this.listenerCounts.set(orderId, remaining);
        }
      };
    });
  }

  async onModuleDestroy(): Promise<void> {
    for (const subject of this.channels.values()) {
      subject.complete();
    }

    this.channels.clear();
    this.listenerCounts.clear();

    await this.subscriber.punsubscribe('tracking:*');
    await this.subscriber.quit();
  }
}
