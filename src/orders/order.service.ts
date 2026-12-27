import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../infrastructure/database/prisma.service.js';
import { createHash } from 'crypto';
import { CreateOrderDto } from './dto/create-order.dto.js';
import { OrderStatus, Role } from '../generated/prisma/enums.js';
import { isValidTransition } from './orders-state-machine.js';
import { authorizeOrderTransition } from './order-permissions.js';
import { DispatchQueueService } from '../infrastructure/queues/dispatch.queue.js';
import { TrackingPublisher } from '../tracking/tracking.publisher.js';

@Injectable()
export class OrdersService {
  constructor(
    private prisma: PrismaService,
    private readonly dispatchQueue: DispatchQueueService,
    private readonly trackingPublisher: TrackingPublisher,
  ) {}

  async createOrder(userId: string, key: string, dto: CreateOrderDto) {
    if (!key) {
      throw new ConflictException('Idempotency-Key is required');
    }

    const customer = await this.prisma.customer.findUnique({
      where: { userId },
      select: { id: true },
    });

    if (!customer) {
      throw new ForbiddenException(
        'A customer profile is required to create orders',
      );
    }

    const customerId = customer.id;

    // Create a stable hash of the request
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          restaurantId: dto.restaurantId,
          items: dto.items,
        }),
      )
      .digest('hex');

    try {
      return await this.prisma.$transaction(async (tx) => {
        // Reserve the idempotency key
        const idempotency = await tx.idempotencyKey.create({
          data: {
            customerId,
            key,
            requestHash,
          },
        });

        const productIds = [
          ...new Set(dto.items.map((item) => item.productId)),
        ];
        const products = await tx.product.findMany({
          where: {
            id: { in: productIds },
            restaurantId: dto.restaurantId,
            isAvailable: true,
          },
        });

        if (products.length !== productIds.length) {
          throw new NotFoundException(
            'One or more products are unavailable for this restaurant',
          );
        }

        const productsById = new Map(
          products.map((product) => [product.id, product]),
        );
        const lineItems = dto.items.map((item) => {
          const product = productsById.get(item.productId)!;
          return {
            product: { connect: { id: product.id } },
            quantity: item.quantity,
            unitPrice: product.price,
          };
        });
        const totalCents = dto.items.reduce((total, item) => {
          const product = productsById.get(item.productId)!;
          return (
            total +
            decimalToCents(product.price.toFixed(2)) * BigInt(item.quantity)
          );
        }, 0n);

        const order = await tx.order.create({
          data: {
            customerId,
            restaurantId: dto.restaurantId,
            status: 'PENDING_PAYMENT',
            totalAmount: centsToDecimal(totalCents),
            deliveryLat: dto.deliveryLat,
            deliveryLng: dto.deliveryLng,
            items: { create: lineItems },
            payments: {
              create: {
                amount: centsToDecimal(totalCents),
                status: 'PENDING',
                provider: 'STRIPE',
              },
            },
          },
          include: {
            items: true,
          },
        });

        // Store the order reference
        await tx.idempotencyKey.update({
          where: { id: idempotency.id },
          data: { orderId: order.id },
        });

        // Record initial state
        await tx.orderEvent.create({
          data: {
            orderId: order.id,
            fromStatus: null,
            toStatus: 'PENDING_PAYMENT',
            changedBy: userId,
          },
        });

        return {
          ...order,
          total: Number(order.totalAmount),
        };
      });
    } catch (error) {
      // Concurrent requests with the same key
      if (error instanceof Error && 'code' in error && error.code === 'P2002') {
        const existing = await this.prisma.idempotencyKey.findUnique({
          where: {
            customerId_key: {
              customerId,
              key,
            },
          },
          include: {
            order: {
              include: { items: true },
            },
          },
        });

        if (!existing) {
          throw error;
        }

        if (existing.requestHash !== requestHash) {
          throw new ConflictException(
            'Idempotency key reused with different payload',
          );
        }

        return existing.order
          ? {
              ...existing.order,
              total: Number(existing.order.totalAmount),
            }
          : null;
      }

      throw error;
    }
  }

  async getOrder(orderId: string, user: any) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: true,
        events: {
          orderBy: { createdAt: 'asc' },
        },
        customer: {
          select: { userId: true },
        },
        restaurant: {
          select: { userId: true },
        },
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const isCustomer = order.customer.userId === user.sub;

    const isRestaurant =
      user.role === 'RESTAURANT' && order.restaurant.userId === user.sub;

    // Add equivalent rider/assignment ownership checks.
    const isAdmin = user.role === 'ADMIN';

    if (!isCustomer && !isRestaurant && !isAdmin) {
      throw new NotFoundException('Order not found');
    }

    const {
      customer: _customer,
      restaurant: _restaurant,
      ...orderResponse
    } = order;
    return {
      ...orderResponse,
      total: Number(orderResponse.totalAmount),
    };
  }
  async updateStatus(
    orderId: string,
    nextStatus: OrderStatus,
    user: { sub: string; role: Role },
    estimatedPrepMinutes?: number,
  ) {
    const result = await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: {
          restaurant: { select: { userId: true } },
          customer: { select: { userId: true } },
          assignments: {
            where: {
              status: 'ACTIVE',
              rider: { userId: user.sub },
            },
            select: { id: true },
          },
        },
      });

      if (!order) {
        throw new NotFoundException('Order not found');
      }

      if (user.role === Role.RESTAURANT) {
        if (order.restaurant.userId !== user.sub) {
          throw new ForbiddenException(
            'This order belongs to another restaurant',
          );
        }
      } else if (user.role === Role.CUSTOMER) {
        if (order.customer.userId !== user.sub) {
          throw new ForbiddenException(
            'This order belongs to another customer',
          );
        }
      } else if (user.role === Role.RIDER) {
        if (order.assignments.length === 0) {
          throw new ForbiddenException(
            'This order is not assigned to this rider',
          );
        }
      } else if (user.role !== Role.ADMIN) {
        throw new ForbiddenException('Access denied');
      }

      const currentStatus = order.status;

      authorizeOrderTransition(user.role, currentStatus, nextStatus);

      // Validate state machine
      if (!isValidTransition(currentStatus, nextStatus)) {
        throw new ConflictException(
          `Invalid transition: ${currentStatus} -> ${nextStatus}`,
        );
      }

      // Compare-and-swap update:
      // Only update if the status has not changed.
      const updated = await tx.order.updateMany({
        where: {
          id: orderId,
          status: currentStatus,
        },
        data: {
          status: nextStatus,
          ...(estimatedPrepMinutes !== undefined
            ? {
                estimatedReadyAt: new Date(
                  Date.now() + estimatedPrepMinutes * 60_000,
                ),
              }
            : {}),
        },
      });

      if (updated.count !== 1) {
        throw new ConflictException(
          'Order status changed concurrently. Retry.',
        );
      }

      // Record the transition in the same transaction
      await tx.orderEvent.create({
        data: {
          orderId,
          fromStatus: currentStatus,
          toStatus: nextStatus,
          changedBy: user.sub,
        },
      });

      const updatedOrder = await tx.order.findUnique({
        where: { id: orderId },
      });

      return {
        previousStatus: currentStatus,
        updatedOrder,
      };
    });

    if (
      result.updatedOrder &&
      result.previousStatus !== result.updatedOrder.status
    ) {
      await this.trackingPublisher.publishStatus(
        orderId,
        result.updatedOrder.status,
      );
    }

    if (nextStatus === OrderStatus.READY && result.updatedOrder) {
      await this.dispatchQueue.enqueueDispatch(result.updatedOrder.id);
    }

    return result.updatedOrder
      ? {
          ...result.updatedOrder,
          total: Number(result.updatedOrder.totalAmount),
        }
      : null;
  }
}

function decimalToCents(value: string): bigint {
  const negative = value.startsWith('-');
  const [whole, fraction = '00'] = value.replace('-', '').split('.');
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  return negative ? -cents : cents;
}

function centsToDecimal(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const amount = `${absolute / 100n}.${(absolute % 100n).toString().padStart(2, '0')}`;
  return negative ? `-${amount}` : amount;
}
