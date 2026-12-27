import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../infrastructure/database/prisma.service.js';
import { RedisService } from '../infrastructure/redis/redis.service.js';
import { TrackingService } from '../tracking/tracking.service.js';
import type { EtaResult } from '../tracking/tracking.types.js';

@Injectable()
export class SupportToolsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly trackingService: TrackingService,
  ) {}

  private async assertCustomerOwnsOrder(
    customerUserId: string,
    orderId: string,
  ): Promise<void> {
    const order = await this.prisma.order.findFirst({
      where: {
        id: orderId,
        customer: { userId: customerUserId },
      },
      select: { id: true },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }
  }

  async getOrderContext(customerUserId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: {
        id: orderId,
        customer: { userId: customerUserId },
      },
      select: {
        id: true,
        status: true,
        totalAmount: true,
        estimatedReadyAt: true,
        createdAt: true,
        payments: {
          select: { status: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
        assignments: {
          where: { status: 'ACTIVE' },
          select: { riderId: true, status: true },
          take: 1,
        },
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const paymentStatus =
      order.payments[0]?.status ??
      (order.status === 'PENDING_PAYMENT' ? 'PENDING' : 'SUCCEEDED');

    return {
      ...order,
      total: order.totalAmount.toString(),
      paymentStatus,
      activeRiderId: order.assignments[0]?.riderId ?? null,
    };
  }

  // TOOL 1: list_my_orders
  async listMyOrders(customerUserId: string) {
    const orders = await this.prisma.order.findMany({
      where: {
        customer: { userId: customerUserId },
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: {
        id: true,
        status: true,
        totalAmount: true,
        createdAt: true,
        payments: {
          select: { status: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    return orders.map((order) => ({
      id: order.id,
      status: order.status,
      total: order.totalAmount.toString(),
      paymentStatus:
        order.payments[0]?.status ??
        (order.status === 'PENDING_PAYMENT' ? 'PENDING' : 'SUCCEEDED'),
      createdAt: order.createdAt,
    }));
  }

  // TOOL 2: get_order_timeline
  async getOrderTimeline(customerUserId: string, orderId: string) {
    await this.assertCustomerOwnsOrder(customerUserId, orderId);

    return this.prisma.orderEvent.findMany({
      where: { orderId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        fromStatus: true,
        toStatus: true,
        createdAt: true,
      },
    });
  }

  // TOOL 3: get_dispatch_attempts
  async getDispatchAttempts(customerUserId: string, orderId: string) {
    await this.assertCustomerOwnsOrder(customerUserId, orderId);

    return this.prisma.riderOffer.findMany({
      where: { orderId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        riderId: true,
        round: true,
        status: true,
        createdAt: true,
        expiresAt: true,
      },
    });
  }

  // TOOL 4: get_eta
  async getEta(
    customerUserId: string,
    orderId: string,
  ): Promise<EtaResult | null> {
    const snapshot = await this.trackingService.getSnapshot(
      orderId,
      customerUserId,
    );
    return (snapshot.data?.eta as EtaResult | undefined) ?? null;
  }

  async getRiderLastSeen(riderId: string | null): Promise<Date | null> {
    if (!riderId) {
      return null;
    }

    const score = await this.redis.client.zscore('riders:last_seen', riderId);
    if (!score) {
      return null;
    }

    const lastSeenSec = Number(score);
    if (!Number.isFinite(lastSeenSec) || lastSeenSec <= 0) {
      return null;
    }

    return new Date(lastSeenSec * 1000);
  }

  async getAdminActiveOrdersWithContext() {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const orders = await this.prisma.order.findMany({
      where: {
        status: {
          notIn: ['DELIVERED', 'CANCELLED'],
        },
        createdAt: { gte: since },
      },
      select: {
        id: true,
        status: true,
        estimatedReadyAt: true,
        createdAt: true,
        payments: {
          select: { status: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
        assignments: {
          where: { status: 'ACTIVE' },
          select: { riderId: true, status: true },
          take: 1,
        },
      },
      take: 500,
      orderBy: { createdAt: 'desc' },
    });

    if (orders.length === 0) {
      return [];
    }

    const orderIds = orders.map((order) => order.id);

    const [events, offers] = await Promise.all([
      this.prisma.orderEvent.findMany({
        where: { orderId: { in: orderIds } },
        orderBy: { createdAt: 'asc' },
        select: { orderId: true, toStatus: true },
      }),
      this.prisma.riderOffer.findMany({
        where: { orderId: { in: orderIds } },
        orderBy: { createdAt: 'asc' },
        select: { orderId: true, status: true },
      }),
    ]);

    const eventsByOrder = new Map<string, { toStatus: string }[]>();
    for (const event of events) {
      const list = eventsByOrder.get(event.orderId) ?? [];
      list.push({ toStatus: event.toStatus });
      eventsByOrder.set(event.orderId, list);
    }

    const offersByOrder = new Map<string, { status: string }[]>();
    for (const offer of offers) {
      const list = offersByOrder.get(offer.orderId) ?? [];
      list.push({ status: offer.status });
      offersByOrder.set(offer.orderId, list);
    }

    const riderIds = [
      ...new Set(
        orders
          .map((order) => order.assignments[0]?.riderId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];

    const lastSeenByRider = new Map<string, Date | null>();
    if (riderIds.length > 0) {
      const pipeline = this.redis.client.pipeline();
      for (const riderId of riderIds) {
        pipeline.zscore('riders:last_seen', riderId);
      }
      const results = await pipeline.exec();
      if (results) {
        riderIds.forEach((riderId, index) => {
          const entry = results[index];
          const score = entry && !entry[0] ? Number(entry[1]) : NaN;
          lastSeenByRider.set(
            riderId,
            Number.isFinite(score) && score > 0 ? new Date(score * 1000) : null,
          );
        });
      }
    }

    return orders.map((order) => {
      const activeRiderId = order.assignments[0]?.riderId ?? null;
      return {
        order: {
          id: order.id,
          status: order.status,
          estimatedReadyAt: order.estimatedReadyAt,
          paymentStatus:
            order.payments[0]?.status ??
            (order.status === 'PENDING_PAYMENT' ? 'PENDING' : 'SUCCEEDED'),
          assignments: order.assignments,
        },
        timeline: eventsByOrder.get(order.id) ?? [],
        attempts: offersByOrder.get(order.id) ?? [],
        riderLastSeen: activeRiderId
          ? (lastSeenByRider.get(activeRiderId) ?? null)
          : null,
      };
    });
  }
}
