import {
  Controller,
  MessageEvent,
  Param,
  Req,
  Sse,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { interval, Observable, Subscription } from 'rxjs';
import { TrackingSseGuard } from './tracking-sse.guard.js';
import { TrackingGateway } from './tracking.gateway.js';
import { TrackingService } from './tracking.service.js';
import type { TrackingEvent } from './tracking.types.js';

@ApiTags('Tracking')
@Controller('orders')
export class TrackingController {
  constructor(
    private readonly gateway: TrackingGateway,
    private readonly trackingService: TrackingService,
  ) {}

  @Sse(':id/track')
  @SkipThrottle()
  @UseGuards(TrackingSseGuard)
  async track(
    @Param('id') orderId: string,
    @Req() request: { user: { id: string } },
  ): Promise<Observable<MessageEvent>> {
    const customerUserId = request.user.id;

    // Check order ownership before subscribing to the event stream.
    await this.trackingService.assertCanTrack(orderId, customerUserId);

    return new Observable<MessageEvent>((subscriber) => {
      let snapshotReady = false;
      let closed = false;
      const bufferedEvents: TrackingEvent[] = [];

      // Subscribe before fetching the snapshot so no events are missed.
      const liveSubscription = this.gateway.subscribe(orderId).subscribe({
        next: (event) => {
          if (!snapshotReady) {
            bufferedEvents.push(event);
            return;
          }

          subscriber.next({
            type: event.type,
            data: event,
          });
        },
        error: (error) => subscriber.error(error),
      });

      let heartbeatSubscription: Subscription | undefined;

      void this.trackingService
        .getSnapshot(orderId, customerUserId)
        .then((snapshot) => {
          if (closed) return;

          subscriber.next({
            type: 'snapshot',
            data: snapshot,
          });

          snapshotReady = true;

          bufferedEvents
            .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
            .forEach((event) => {
              subscriber.next({
                type: event.type,
                data: event,
              });
            });

          bufferedEvents.length = 0;

          heartbeatSubscription = interval(15_000).subscribe(() => {
            subscriber.next({
              type: 'heartbeat',
              data: {
                timestamp: new Date().toISOString(),
              },
            });
          });
        })
        .catch((error) => {
          if (!closed) {
            subscriber.error(error);
          }
        });

      return () => {
        closed = true;
        liveSubscription.unsubscribe();
        heartbeatSubscription?.unsubscribe();
        bufferedEvents.length = 0;
      };
    });
  }
}
