import { Worker } from 'bullmq';

import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';

import { DispatchSweeperService } from '../dispatch/dispathc-sweeper.service.js';

@Injectable()
export class DispatchSweeperWorker
  implements OnModuleInit, OnModuleDestroy
{
  private worker: Worker;

  constructor(
    private readonly sweeper: DispatchSweeperService,
  ) {}

  onModuleInit() {
    this.worker = new Worker(
      'dispatch-sweeper',
      async (job) => {
        if (job.name === 'sweep-dispatch') {
          return this.sweeper.sweep();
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
  }

  async onModuleDestroy() {
    await this.worker?.close();
  }
}