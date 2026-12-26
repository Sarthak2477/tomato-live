import { Module } from '@nestjs/common';

import { RedisModule } from '../infrastructure/redis/redis.module.js';
import { DispatchModule } from '../dispatch/dispatch.module.js';
import { TrackingEventsModule } from '../tracking/tracking-events.module.js';
import { RiderCleanupWorker } from '../jobs/rider-cleanup.worker.js';
import { RidersController } from './rider.controller.js';
import { RiderLocationService } from './rider.service.js';
import { RiderCleanupService } from './riders-cleanup.service.js';

@Module({
  imports: [RedisModule, DispatchModule, TrackingEventsModule],
  controllers: [RidersController],
  providers: [
    RiderLocationService,
    RiderCleanupService,
    RiderCleanupWorker,
  ],
  exports: [RiderLocationService, RiderCleanupService],
})
export class RidersModule {}
