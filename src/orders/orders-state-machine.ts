import { OrderStatus } from '../generated/prisma/enums.js';

const transitions: Record<OrderStatus, OrderStatus[]> = {
  PENDING_PAYMENT: [OrderStatus.PLACED, OrderStatus.CANCELLED],
  PLACED: [OrderStatus.ACCEPTED, OrderStatus.CANCELLED],
  ACCEPTED: [OrderStatus.READY, OrderStatus.CANCELLED],
  READY: [OrderStatus.PICKED_UP],
  PICKED_UP: [OrderStatus.DELIVERED],
  DELIVERED: [],
  CANCELLED: [],
};

export function isValidTransition(
  current: OrderStatus,
  next: OrderStatus,
): boolean {
  return transitions[current]?.includes(next) ?? false;
}