
import {
  Controller,
  Post,
  Req,
  Headers,
  BadRequestException,
} from '@nestjs/common';

import * as common from '@nestjs/common';
import { Request } from 'express';

import { PaymentsService } from './payment.service.js';
import { WebhookSignatureService } from './webhook-signature.service.js';
import { PaymentWebhookDto } from './dto/payment-webhook.dto.js';

@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly paymentsService: PaymentsService,
    private readonly signatureService: WebhookSignatureService,
  ) {}

  @Post('webhook')
  async handleWebhook(
    @Req() req: common.RawBodyRequest<Request>,
    @Headers('x-signature') signature: string,
  ) {
    // 1. Get original request body.
    const rawBody = req.rawBody;

    if (!rawBody) {
      throw new BadRequestException(
        'Raw request body is missing',
      );
    }

    // 2. Verify webhook signature.
    this.signatureService.verify(
      rawBody,
      signature,
    );

    // 3. Parse and validate the payload.
    const dto = req.body as PaymentWebhookDto;

    // 4. Process the verified webhook.
    return this.paymentsService.processWebhook(dto);
  }
}
