import { Module } from '@nestjs/common';

import { DispatchQueueService } from './dispatch.queue.js';
import { RiderCleanupQueueService } from './rider-cleanup-queue.service.js';

@Module({
  providers: [DispatchQueueService, RiderCleanupQueueService],
  exports: [DispatchQueueService, RiderCleanupQueueService],
})
export class QueuesModule {}
