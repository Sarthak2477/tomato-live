import { Worker } from 'bullmq';
import {
  Inject,
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';

import { BatchingService } from '../dispatch/batching.service.js';
import { DispatchService } from '../dispatch/dispatch.service.js';
import { SurgeService } from '../dispatch/surge.service.js';
import { RiderSearchService } from '../riders/rider-search.service.js';
import { DispatchQueueService } from '../infrastructure/queues/dispatch.queue.js';

@Injectable()
export class DispatchWorker
  implements OnModuleInit, OnModuleDestroy
{
  private worker: Worker;

  constructor(
    @Inject(DispatchService)
    private readonly dispatchService: DispatchService,
    @Inject(RiderSearchService)
    private readonly riderSearch: RiderSearchService,
    @Inject(DispatchQueueService)
    private readonly queue: DispatchQueueService,
    @Inject(BatchingService)
    private readonly batchingService: BatchingService,
    @Inject(SurgeService)
    private readonly surgeService: SurgeService,
  ) {}

  onModuleInit() {
    this.worker = new Worker(
      'dispatch',
      async (job) => {
        const { orderId } = job.data;

        await this.dispatchOrder(orderId);
      },
      {
        connection: {
          host: process.env.REDIS_HOST || 'localhost',
          port: Number(process.env.REDIS_PORT || 6379),
        },
        concurrency: 10,
      },
    );
  }

  async dispatchOrder(orderId: string) {
    // Read the order and its restaurant coordinates.
    const order = await this.dispatchService.getOrderForDispatch(
      orderId,
    );

    if (!order || order.status !== 'READY') return;

    if (order.hasPendingOffer || order.hasActiveAssignment) {
      return;
    }

    const round = order.dispatchRound;

    const tried = await this.dispatchService.getTriedRiders(
      orderId,
      round,
    );

    const surge = await this.surgeService.getSurgeInfo(
      order.restaurant.lat,
      order.restaurant.lng,
    );

    const radii =
      surge.multiplier > 1.0 ? [2, 5, 10, 20, 30] : [1, 2, 5, 10, 20];

    for (const radius of radii) {
      const rawCandidates = await this.riderSearch.findNearestAtRadius(
        order.restaurant.lat,
        order.restaurant.lng,
        radius,
        tried,
      );

      const candidates = await this.batchingService.rankCandidates(
        {
          id: order.id,
          restaurant: order.restaurant,
          deliveryLat: order.deliveryLat,
          deliveryLng: order.deliveryLng,
        },
        rawCandidates,
        surge.multiplier,
      );

      for (const rider of candidates) {
        // PostgreSQL is the final authority.
        const offer = await this.dispatchService.createOffer(
          orderId,
          rider.riderId,
          round,
        );

        if (!offer) {
          // The candidate may have become busy or stale.
          continue;
        }

        // Schedule expiry after the offer transaction commits.
        await this.queue.enqueueExpiry(offer.id);

        return;
      }
    }

    // No untried available rider found.
    await this.dispatchService.handleNoCandidate(
      orderId,
      round,
    );
  }

  async onModuleDestroy() {
    await this.worker?.close();
  }
}