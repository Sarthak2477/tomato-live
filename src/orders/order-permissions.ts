import { ForbiddenException } from '@nestjs/common';
import { Role, OrderStatus } from '../generated/prisma/enums.js';

const permissions: Record<string, Role[]> = {
  'PENDING_PAYMENT->PLACED': [],
  'PLACED->ACCEPTED': [Role.RESTAURANT],
  'ACCEPTED->READY': [Role.RESTAURANT],
  'READY->PICKED_UP': [Role.RIDER],
  'PICKED_UP->DELIVERED': [Role.RIDER],
  'PENDING_PAYMENT->CANCELLED': [Role.CUSTOMER, Role.ADMIN],
  'PLACED->CANCELLED': [Role.CUSTOMER, Role.RESTAURANT, Role.ADMIN],
  'ACCEPTED->CANCELLED': [Role.RESTAURANT, Role.ADMIN],
};

export function authorizeOrderTransition(
  role: Role,
  current: OrderStatus,
  next: OrderStatus,
): void {
  const allowedRoles = permissions[`${current}->${next}`];

  if (!allowedRoles?.includes(role)) {
    throw new ForbiddenException(
      'You are not authorized to perform this order transition',
    );
  }
}
