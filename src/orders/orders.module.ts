import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { QueuesModule } from '../infrastructure/queues/queues.module.js';
import { TrackingEventsModule } from '../tracking/tracking-events.module.js';
import { OrdersController } from './order.controller.js';
import { OrdersService } from './order.service.js';

@Module({
  imports: [AuthModule, QueuesModule, TrackingEventsModule],
  controllers: [OrdersController],
  providers: [OrdersService],
})
export class OrdersModule {}