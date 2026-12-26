import {
    Injectable,
    BadRequestException,
    NotFoundException,
    ConflictException,
} from '@nestjs/common';

import { PrismaService } from '../infrastructure/database/prisma.service.js';
import { PaymentWebhookDto } from './dto/payment-webhook.dto.js';
import { Prisma } from '../generated/prisma/client.js';
import { TrackingPublisher } from '../tracking/tracking.publisher.js';

@Injectable()
export class PaymentsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly trackingPublisher: TrackingPublisher,
    ) { }

    async processWebhook(dto: PaymentWebhookDto) {
        // Replace with your actual payment provider.
        const provider = 'STRIPE';

        try {
            const result = await this.prisma.$transaction(async (tx) => {

                // 1. Record the webhook event.
                const webhookEvent = await tx.webhookEvent.create({
                    data: {
                        provider,
                        providerEventId: dto.id,
                        eventType: dto.type,
                        payload: dto as unknown as Prisma.InputJsonValue,
                        processed: false,
                    },
                });

                // 2. Retrieve the order.
                const order = await tx.order.findUnique({
                    where: {
                        id: dto.data.order_id,
                    },
                });

                if (!order) {
                    throw new NotFoundException('Order not found');
                }

                // 3. Verify the payment amount.
                // Webhook providers send 40000 for 400.00 currency units.
                const receivedAmount = new Prisma.Decimal(dto.data.amount)
                    .div(100)
                    .toDecimalPlaces(2);

                if (!order.totalAmount.equals(receivedAmount)) {
                    throw new BadRequestException(
                        'Payment amount does not match order total',
                    );
                }

                // 4. Find the pending payment.
                // Payment is a one-to-many relation in your schema.
                const payments = await tx.payment.findMany({
                    where: {
                        orderId: order.id,
                        provider,
                        status: 'PENDING',
                    },
                });

                if (payments.length === 0) {
                    throw new NotFoundException(
                        'Pending payment not found',
                    );
                }

                if (payments.length > 1) {
                    throw new ConflictException(
                        'Multiple pending payments found for order',
                    );
                }

                const payment = payments[0];

                // Also verify the payment record's amount.
                if (!payment.amount.equals(receivedAmount)) {
                    throw new BadRequestException(
                        'Payment amount does not match payment record',
                    );
                }

                // 5. Mark payment as successful.
                const paymentUpdate = await tx.payment.updateMany({
                    where: {
                        id: payment.id,
                        status: 'PENDING',
                    },
                    data: {
                        status: 'SUCCEEDED',
                    },
                });

                if (paymentUpdate.count !== 1) {
                    throw new ConflictException(
                        'Payment was already processed',
                    );
                }

                // 6. Move order into PLACED state.
                const orderUpdate = await tx.order.updateMany({
                    where: {
                        id: order.id,
                        status: 'PENDING_PAYMENT',
                    },
                    data: {
                        status: 'PLACED',
                    },
                });

                if (orderUpdate.count !== 1) {
                    throw new ConflictException(
                        'Order cannot be marked as paid',
                    );
                }

                // 7. Mark webhook event as processed.
                await tx.webhookEvent.update({
                    where: {
                        id: webhookEvent.id,
                    },
                    data: {
                        processed: true,
                        processedAt: new Date(),
                    },
                });

                return {
                    success: true,
                    order_id: order.id,
                    payment_status: 'SUCCEEDED',
                    order_status: 'PLACED',
                };
            });

            await this.trackingPublisher.publishStatus(
                result.order_id,
                result.order_status,
            );

            return result;

        } catch (error) {

            // P2002 = Unique constraint violation.
            // The provider event ID has already been processed.
            if (
                typeof error === 'object' &&
                error !== null &&
                'code' in error &&
                error.code === 'P2002'
            ) {
                return { duplicate: true };
            }

            throw error;
        }
    }
}
