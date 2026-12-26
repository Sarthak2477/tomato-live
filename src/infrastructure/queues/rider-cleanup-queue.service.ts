// rider-cleanup-queue.service.ts
import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';

import { Queue } from 'bullmq';

import {
  RIDER_CLEANUP_QUEUE,
  RIDER_CLEANUP_JOB,
} from './queue.constants.js';

@Injectable()
export class RiderCleanupQueueService
  implements OnModuleInit, OnModuleDestroy
{
  private queue!: Queue;

  async onModuleInit(): Promise<void> {
    this.queue = new Queue(RIDER_CLEANUP_QUEUE, {
      connection: {
        host: process.env.REDIS_HOST || 'localhost',
        port: Number(process.env.REDIS_PORT || 6379),
      },
    });

    await this.queue.upsertJobScheduler(
      RIDER_CLEANUP_JOB,
      {
        every: 5000,
      },
      {
        name: RIDER_CLEANUP_JOB,
        data: {},
        opts: {
          removeOnComplete: true,
          removeOnFail: 100,
        },
      },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
  }
}