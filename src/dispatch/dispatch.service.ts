
import {
  Inject,
  Injectable,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../infrastructure/database/prisma.service.js';
import { TrackingPublisher } from '../tracking/tracking.publisher.js';

@Injectable()
export class DispatchService {
  constructor(
    @Inject(PrismaService)
    private readonly prisma: PrismaService,
    private readonly trackingPublisher: TrackingPublisher,
  ) {}

  async getOrderForDispatch(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        restaurant: {
          select: {
            latitude: true,
            longitude: true,
          },
        },
        offers: {
          where: {
            status: 'PENDING',
            expiresAt: { gt: new Date() },
          },
          select: { id: true },
          take: 1,
        },
        assignments: {
          where: { status: 'ACTIVE' },
          select: { id: true },
          take: 1,
        },
      },
    });

    if (
      !order ||
      order.restaurant.latitude === null ||
      order.restaurant.longitude === null
    ) {
      return null;
    }

    return {
      id: order.id,
      status: order.status,
      dispatchRound: order.dispatchRound,
      deliveryLat: order.deliveryLat,
      deliveryLng: order.deliveryLng,
      restaurant: {
        lat: order.restaurant.latitude,
        lng: order.restaurant.longitude,
      },
      hasPendingOffer: order.offers.length > 0,
      hasActiveAssignment: order.assignments.length > 0,
    };
  }

  async getTriedRiders(orderId: string, round: number): Promise<string[]> {
    const offers = await this.prisma.riderOffer.findMany({
      where: { orderId, round },
      select: { riderId: true },
      distinct: ['riderId'],
    });

    return offers.map((offer) => offer.riderId);
  }

  async handleNoCandidate(orderId: string, round: number): Promise<void> {
    await this.prisma.order.updateMany({
      where: {
        id: orderId,
        status: 'READY',
        dispatchRound: round,
      },
      data: {
        dispatchRound: { increment: 1 },
      },
    });
  }

  async getRiderOffers(riderId: string, userId: string) {
    const rider = await this.prisma.rider.findFirst({
      where: { id: riderId, userId },
      select: { id: true },
    });

    if (!rider) {
      throw new ForbiddenException('Cannot access another rider offers');
    }

    const offers = await this.prisma.riderOffer.findMany({
      where: {
        riderId,
        status: 'PENDING',
        expiresAt: { gt: new Date() },
        order: { status: 'READY' },
      },
      select: {
        id: true,
        orderId: true,
        expiresAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    return {
      offers: offers.map((offer) => ({
        offer_id: offer.id,
        order_id: offer.orderId,
        expires_at: offer.expiresAt,
      })),
    };
  }

  async acceptOffer(riderId: string, offerId: string, userId: string) {
    const rider = await this.prisma.rider.findFirst({
      where: { id: riderId, userId },
      select: { id: true },
    });

    if (!rider) {
      throw new ForbiddenException('Cannot accept offers for another rider');
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const initialOffer = await tx.riderOffer.findUnique({
        where: { id: offerId },
        select: { orderId: true, riderId: true },
      });

      if (!initialOffer) {
        throw new NotFoundException('Offer not found');
      }

      const orders = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "orders"
        WHERE id = ${initialOffer.orderId}
        FOR UPDATE
      `;

      if (orders.length === 0) {
        throw new NotFoundException('Order not found');
      }

      const riders = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "riders"
        WHERE id = ${riderId}
        FOR UPDATE
      `;

      if (riders.length === 0) {
        throw new ForbiddenException('Rider profile no longer exists');
      }

      const lockedOffers = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "rider_offers"
        WHERE id = ${offerId}
        FOR UPDATE
      `;

      if (lockedOffers.length === 0) {
        throw new NotFoundException('Offer not found');
      }

      const offer = await tx.riderOffer.findUnique({
        where: { id: offerId },
        include: { order: true },
      });

      if (!offer) {
        throw new NotFoundException('Offer not found');
      }

      if (offer.riderId !== riderId) {
        throw new ForbiddenException('This offer belongs to another rider');
      }

      if (offer.status !== 'PENDING') {
        throw new ConflictException('Offer is no longer pending');
      }

      if (offer.expiresAt.getTime() <= Date.now()) {
        throw new ConflictException('Offer has expired');
      }

      if (offer.order.status !== 'READY') {
        throw new ConflictException('Order is no longer available');
      }

      const activeAssignment = await tx.assignment.findFirst({
        where: {
          orderId: offer.orderId,
          status: 'ACTIVE',
        },
        select: { id: true },
      });

      if (activeAssignment) {
        throw new ConflictException('Order already has an active assignment');
      }

      const [activeAssignments, pendingOffers, riderRecord] =
        await Promise.all([
          tx.assignment.count({
            where: { riderId, status: 'ACTIVE' },
          }),
          tx.riderOffer.count({
            where: {
              riderId,
              status: 'PENDING',
              expiresAt: { gt: new Date() },
            },
          }),
          tx.rider.findUnique({ where: { id: riderId } }),
        ]);

      if (!riderRecord || activeAssignments + pendingOffers > riderRecord.capacity) {
        throw new ConflictException('Rider capacity reservation is invalid');
      }

      const offerUpdate = await tx.riderOffer.updateMany({
        where: {
          id: offerId,
          riderId,
          status: 'PENDING',
          expiresAt: { gt: new Date() },
        },
        data: { status: 'ACCEPTED' },
      });

      if (offerUpdate.count !== 1) {
        throw new ConflictException('Offer is no longer pending');
      }

      await tx.assignment.create({
        data: {
          orderId: offer.orderId,
          riderId,
          status: 'ACTIVE',
        },
      });

      const orderUpdate = await tx.order.updateMany({
        where: { id: offer.orderId, status: 'READY' },
        data: { status: 'ACCEPTED' },
      });

      if (orderUpdate.count !== 1) {
        throw new ConflictException('Order is no longer available');
      }

      return {
        success: true,
        order_id: offer.orderId,
        offer_id: offerId,
        status: 'ACCEPTED',
      };
    });

    await this.trackingPublisher.publishStatus(
      result.order_id,
      result.status,
    );

    return result;
  }

  async createOffer(
    orderId: string,
    riderId: string,
    round: number,
  ) {
    const result = await this.prisma.$transaction(async (tx) => {
      // 1. Lock the order row.
      const orders = await tx.$queryRaw<
        { id: string; status: string }[]
      >`
        SELECT id, status
        FROM "orders"
        WHERE id = ${orderId}
        FOR UPDATE
      `;

      if (!orders.length || orders[0].status !== 'READY') {
        return null;
      }

      // 2. Ensure no assignment or pending offer exists.
      const existingAssignment =
        await tx.assignment.findFirst({
          where: {
            orderId,
            status: 'ACTIVE',
          },
        });

      if (existingAssignment) return null;

      const existingOffer =
        await tx.riderOffer.findFirst({
          where: {
            orderId,
            status: 'PENDING',
          },
        });

      if (existingOffer) return null;

      // 3. Lock the rider row.
      const riders = await tx.$queryRaw<
        { id: string; capacity: number }[]
      >`
        SELECT id, capacity
        FROM "riders"
        WHERE id = ${riderId}
        FOR UPDATE
      `;

      if (!riders.length) return null;

      // 4. Count occupied capacity.
      const [activeAssignments, pendingOffers] =
        await Promise.all([
          tx.assignment.count({
            where: {
              riderId,
              status: 'ACTIVE',
            },
          }),
          tx.riderOffer.count({
            where: {
              riderId,
              status: 'PENDING',
              expiresAt: { gt: new Date() },
            },
          }),
        ]);

      const occupied =
        activeAssignments + pendingOffers;

      if (occupied >= riders[0].capacity) {
        return null;
      }

      // 5. Check this rider has not been tried in this round.
      const alreadyTried =
        await tx.riderOffer.findFirst({
          where: {
            orderId,
            riderId,
            round,
          },
        });

      if (alreadyTried) return null;

      // 6. Create a 30-second offer.
      const expiresAt = new Date(
        Date.now() + 30_000,
      );

      const offer = await tx.riderOffer.create({
        data: {
          orderId,
          riderId,
          round,
          status: 'PENDING',
          expiresAt,
        },
      });

      return offer;
    });

    return result;
  }

  
}