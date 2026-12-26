import { Module } from '@nestjs/common';

import { QueuesModule } from '../infrastructure/queues/queues.module.js';
import { PrismaModule } from '../infrastructure/database/prisma.module.js';
import { OfferTimeoutWorker } from '../jobs/offer-timeout.worker.js';
import { RedisModule } from '../infrastructure/redis/redis.module.js';
import { RiderSearchService } from '../riders/rider-search.service.js';
import { DispatchWorker } from '../infrastructure/queues/dispatch.worker.js';
import { DispatchService } from './dispatch.service.js';
import { OfferExpiryService } from './offer-expiry.service.js';

@Module({
  imports: [QueuesModule, RedisModule, PrismaModule],
  providers: [
    DispatchService,
    OfferExpiryService,
    RiderSearchService,
    DispatchWorker,
    OfferTimeoutWorker,
  ],
  exports: [DispatchService, OfferExpiryService],
})
export class DispatchModule {}
