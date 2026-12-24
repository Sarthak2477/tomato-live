
import {
  Injectable,
  UnauthorizedException,
  InternalServerErrorException,
} from '@nestjs/common';

import {
  createHmac,
  timingSafeEqual,
} from 'crypto';

import { ConfigService } from '@nestjs/config';

@Injectable()
export class WebhookSignatureService {
  private readonly secret: string;

  constructor(
    private readonly configService: ConfigService,
  ) {
    const secret = this.configService.get<string>(
      'PAYMENT_WEBHOOK_SECRET',
    );

    if (!secret) {
      throw new InternalServerErrorException(
        'Payment webhook secret is not configured',
      );
    }

    this.secret = secret;
  }

  verify(
    rawBody: Buffer | undefined,
    signatureHeader: string | undefined,
  ): void {

    // 1. Validate required inputs.
    if (!rawBody || !signatureHeader) {
      throw new UnauthorizedException(
        'Invalid webhook signature',
      );
    }

    // 2. Extract timestamp and signature.
    const match = signatureHeader.match(
      /^t=(\d+),v1=([a-fA-F0-9]{64})$/,
    );

    if (!match) {
      throw new UnauthorizedException(
        'Malformed webhook signature',
      );
    }

    const timestamp = Number(match[1]);
    const receivedSignature = match[2];

    // 3. Validate timestamp.
    const now = Math.floor(Date.now() / 1000);

    if (
      !Number.isSafeInteger(timestamp) ||
      Math.abs(now - timestamp) > 300
    ) {
      throw new UnauthorizedException(
        'Webhook timestamp expired or invalid',
      );
    }

    // 4. Recreate signed payload.
    const signedPayload = Buffer.concat([
      Buffer.from(`${timestamp}.`, 'utf8'),
      rawBody,
    ]);

    // 5. Generate expected HMAC.
    const expectedSignature = createHmac(
      'sha256',
      this.secret,
    )
      .update(signedPayload)
      .digest();

    // 6. Convert received signature to Buffer.
    const receivedBuffer = Buffer.from(
      receivedSignature,
      'hex',
    );

    // 7. Compare signatures safely.
    if (
      receivedBuffer.length !== expectedSignature.length ||
      !timingSafeEqual(
        receivedBuffer,
        expectedSignature,
      )
    ) {
      throw new UnauthorizedException(
        'Invalid webhook signature',
      );
    }
  }
}
