import { Module } from '@nestjs/common';

import { RiderCleanupQueueService } from './rider-cleanup-queue.service.js';

@Module({
  providers: [RiderCleanupQueueService],
  exports: [RiderCleanupQueueService],
})
export class QueuesModule {}
