import { Module } from '@nestjs/common';
import { PrismaModule } from '../infrastructure/database/prisma.module.js';
import { EtaService } from './eta.service.js';
import { TrackingLocationService } from './tracking-location.service.js';
import { TrackingPublisher } from './tracking.publisher.js';

@Module({
  imports: [PrismaModule],
  providers: [TrackingPublisher, EtaService, TrackingLocationService],
  exports: [TrackingPublisher, EtaService, TrackingLocationService],
})
export class TrackingEventsModule {}
