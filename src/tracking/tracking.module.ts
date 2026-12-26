import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PrismaModule } from '../infrastructure/database/prisma.module.js';
import { RidersModule } from '../riders/riders.module.js';
import { TrackingEventsModule } from './tracking-events.module.js';
import { TrackingSseGuard } from './tracking-sse.guard.js';
import { TrackingController } from './tracking.controller.js';
import { TrackingGateway } from './tracking.gateway.js';
import { TrackingService } from './tracking.service.js';

@Module({
  imports: [
    PrismaModule,
    RidersModule,
    TrackingEventsModule,
    JwtModule.register({
      secret: process.env.JWT_SECRET,
    }),
  ],
  controllers: [TrackingController],
  providers: [
    TrackingService,
    TrackingGateway,
    TrackingSseGuard,
  ],
  exports: [
    TrackingService,
    TrackingEventsModule,
  ],
})
export class TrackingModule {}
