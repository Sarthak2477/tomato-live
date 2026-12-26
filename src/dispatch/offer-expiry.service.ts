import { Inject, Injectable } from '@nestjs/common';

import { DispatchQueueService } from '../infrastructure/queues/dispatch.queue.js';
import { PrismaService } from '../infrastructure/database/prisma.service.js';

@Injectable()
export class OfferExpiryService {
  constructor(
    @Inject(PrismaService)
    private readonly prisma: PrismaService,
    @Inject(DispatchQueueService)
    private readonly dispatchQueue: DispatchQueueService,
  ) {}

  async expireOffer(offerId: string): Promise<boolean> {
    const initialOffer = await this.prisma.riderOffer.findUnique({
      where: { id: offerId },
      select: { orderId: true, riderId: true },
    });

    if (!initialOffer) return false;

    const orderId = await this.prisma.$transaction(async (tx) => {
      const orders = await tx.$queryRaw<{ id: string }[]>`
        SELECT id
        FROM "orders"
        WHERE id = ${initialOffer.orderId}
        FOR UPDATE
      `;

      if (orders.length === 0) return null;

      const riders = await tx.$queryRaw<{ id: string }[]>`
        SELECT id
        FROM "riders"
        WHERE id = ${initialOffer.riderId}
        FOR UPDATE
      `;

      if (riders.length === 0) return null;

      const offers = await tx.$queryRaw<{ id: string }[]>`
        SELECT id
        FROM "rider_offers"
        WHERE id = ${offerId}
        FOR UPDATE
      `;

      if (offers.length === 0) return null;

      const offer = await tx.riderOffer.findUnique({
        where: { id: offerId },
        select: {
          orderId: true,
          riderId: true,
          status: true,
          expiresAt: true,
        },
      });
      const now = new Date();

      if (
        !offer ||
        offer.orderId !== initialOffer.orderId ||
        offer.riderId !== initialOffer.riderId ||
        offer.status !== 'PENDING' ||
        offer.expiresAt > now
      ) {
        return null;
      }

      const update = await tx.riderOffer.updateMany({
        where: {
          id: offerId,
          status: 'PENDING',
          expiresAt: { lte: now },
        },
        data: { status: 'EXPIRED' },
      });

      return update.count === 1 ? offer.orderId : null;
    });

    if (!orderId) return false;

    await this.dispatchQueue.enqueueDispatch(orderId);
    return true;
  }
}
