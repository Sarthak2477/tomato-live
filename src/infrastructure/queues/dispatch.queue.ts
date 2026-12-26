import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';

import {
  DISPATCH_QUEUE,
  OFFER_EXPIRY_QUEUE,
  DISPATCH_SWEEPER_QUEUE,
  DISPATCH_JOB,
  EXPIRE_OFFER_JOB,
  SWEEP_JOB,
} from './dispatch.constants.js';

@Injectable()
export class DispatchQueueService implements OnModuleDestroy {
  private dispatchQueue: Queue;
  private expiryQueue: Queue;
  private sweeperQueue: Queue;

  constructor() {
    const connection = {
      host: process.env.REDIS_HOST || 'localhost',
      port: Number(process.env.REDIS_PORT || 6379),
    };

    this.dispatchQueue = new Queue(
      DISPATCH_QUEUE,
      { connection },
    );

    this.expiryQueue = new Queue(
      OFFER_EXPIRY_QUEUE,
      { connection },
    );

    this.sweeperQueue = new Queue(
      DISPATCH_SWEEPER_QUEUE,
      { connection },
    );
  }

  async enqueueDispatch(orderId: string) {
    await this.dispatchQueue.add(
      DISPATCH_JOB,
      { orderId },
      {
        jobId: `dispatch-${orderId}`,
        removeOnComplete: true,
        attempts: 5,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
      },
    );
  }

  async enqueueExpiry(offerId: string) {
    await this.expiryQueue.add(
      EXPIRE_OFFER_JOB,
      { offerId },
      {
        jobId: `expire-${offerId}`,
        delay: 30500,
        removeOnComplete: true,
        attempts: 5,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
      },
    );
  }

  async scheduleSweeper() {
    await this.sweeperQueue.upsertJobScheduler(
      SWEEP_JOB,
      { every: 10000 },
      {
        name: SWEEP_JOB,
        data: {},
        opts: { removeOnComplete: true },
      },
    );
  }

  async close() {
    await Promise.all([
      this.dispatchQueue.close(),
      this.expiryQueue.close(),
      this.sweeperQueue.close(),
    ]);
  }

  async onModuleDestroy() {
    await this.close();
  }
}