import { Injectable } from '@nestjs/common';
import { PrismaService } from '../infrastructure/database/prisma.service.js';
import { DispatchQueueService } from '../infrastructure/queues/dispatch.queue.js';

@Injectable()
export class DispatchSweeperService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: DispatchQueueService,
  ) {}

  async sweep() {
    // A. Find overdue pending offers.
    const overdueOffers =
      await this.prisma.riderOffer.findMany({
        where: {
          status: 'PENDING',
          expiresAt: { lte: new Date() },
        },
        select: {
          id: true,
        },
        take: 500,
      });

    for (const offer of overdueOffers) {
      // Uses locks and rechecks the expiry deadline.
      await this.queue.enqueueExpiry(offer.id);
    }

    // B. Find READY orders without an active assignment.
    const readyOrders =
      await this.prisma.order.findMany({
        where: {
          status: 'READY',
          assignments: {
            none: {
              status: 'ACTIVE',
            },
          },
          offers: {
            none: {
              status: 'PENDING',
            },
          },
        },
        select: {
          id: true,
          dispatchRound: true,
        },
        take: 500,
      });

    for (const order of readyOrders) {
      await this.queue.enqueueDispatch(
        order.id,
      );
    }

    return {
      overdueOffersFound: overdueOffers.length,
      readyOrdersFound: readyOrders.length,
    };
  }
}