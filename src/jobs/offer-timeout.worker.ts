import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Worker } from 'bullmq';

import { OFFER_EXPIRY_QUEUE } from '../infrastructure/queues/dispatch.constants.js';
import { OfferExpiryService } from '../dispatch/offer-expiry.service.js';

@Injectable()
export class OfferTimeoutWorker implements OnModuleInit, OnModuleDestroy {
  private worker?: Worker;

  constructor(
    @Inject(OfferExpiryService)
    private readonly offerExpiry: OfferExpiryService,
  ) {}

  onModuleInit(): void {
    this.worker = new Worker(
      OFFER_EXPIRY_QUEUE,
      async (job) => {
        const { offerId } = job.data as { offerId: string };
        await this.offerExpiry.expireOffer(offerId);
      },
      {
        connection: {
          host: process.env.REDIS_HOST || 'localhost',
          port: Number(process.env.REDIS_PORT || 6379),
        },
      },
    );

    this.worker.on('failed', (job, error) => {
      console.error(`Offer expiry failed: ${job?.id}`, error);
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
