import { Module } from '@nestjs/common';

import { PaymentsController} from './payment.controller.js';
import { PaymentsService } from './payment.service.js';
import { WebhookSignatureService} from './webhook-signature.service.js';
import { TrackingEventsModule } from '../tracking/tracking-events.module.js';

@Module({
  imports: [TrackingEventsModule],
  controllers: [PaymentsController],
  providers: [
    PaymentsService,
    WebhookSignatureService,
  ],
})
export class PaymentsModule {}