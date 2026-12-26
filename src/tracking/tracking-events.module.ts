import { Module } from '@nestjs/common';
import { EtaService } from './eta.service.js';
import { TrackingPublisher } from './tracking.publisher.js';

@Module({
  providers: [TrackingPublisher, EtaService],
  exports: [TrackingPublisher, EtaService],
})
export class TrackingEventsModule {}
