import { Worker } from 'bullmq';
import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';

import { RiderCleanupService } from '../riders/riders-cleanup.service.js';
import { RIDER_CLEANUP_QUEUE } from '../infrastructure/queues/queue.constants.js';

@Injectable()
export class RiderCleanupWorker
  implements OnModuleInit, OnModuleDestroy
{
  private worker: Worker;

  constructor(
    private readonly cleanupService: RiderCleanupService,
  ) {}

  onModuleInit() {
    this.worker = new Worker(
      RIDER_CLEANUP_QUEUE,
      async (job) => {
        if (job.name === 'remove-stale-riders') {
          const result =
            await this.cleanupService.removeStaleRiders();

          return result;
        }
      },
      {
        connection: {
          host: process.env.REDIS_HOST || 'localhost',
          port: Number(process.env.REDIS_PORT || 6379),
        },
        concurrency: 1,
      },
    );

    this.worker.on('failed', (job, error) => {
      console.error(
        `Rider cleanup failed: ${job?.id}`,
        error,
      );
    });
  }

  async onModuleDestroy() {
    await this.worker?.close();
  }
}