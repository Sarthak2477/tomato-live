import { Worker } from 'bullmq';
import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';

import { OfferExpiryService } from '../dispatch/offer-expiry.service.js';

@Injectable()
export class OfferExpiryWorker
  implements OnModuleInit, OnModuleDestroy
{
  private worker: Worker;

  constructor(
    private readonly expiryService: OfferExpiryService,
  ) {}

  onModuleInit() {
    this.worker = new Worker(
      'offer-expiry',
      async (job) => {
        if (job.name === 'expire-offer') {
          await this.expiryService.expireOffer(
            job.data.offerId,
          );
        }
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

  async onModuleDestroy() {
    await this.worker?.close();
  }
}