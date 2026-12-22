import { ForbiddenException } from '@nestjs/common';
import { OrderStatus, Role } from '../generated/prisma/enums.js';
import { authorizeOrderTransition } from './order-permissions.js';

describe('authorizeOrderTransition', () => {
  it('allows a restaurant to accept a placed order', () => {
    expect(() =>
      authorizeOrderTransition(
        Role.RESTAURANT,
        OrderStatus.PLACED,
        OrderStatus.ACCEPTED,
      ),
    ).not.toThrow();
  });

  it('allows only assigned-role transitions from the permission matrix', () => {
    expect(() =>
      authorizeOrderTransition(
        Role.CUSTOMER,
        OrderStatus.PLACED,
        OrderStatus.ACCEPTED,
      ),
    ).toThrow(ForbiddenException);

    expect(() =>
      authorizeOrderTransition(
        Role.ADMIN,
        OrderStatus.PLACED,
        OrderStatus.ACCEPTED,
      ),
    ).toThrow(ForbiddenException);
  });

  it('denies payment transitions to external callers', () => {
    expect(() =>
      authorizeOrderTransition(
        Role.ADMIN,
        OrderStatus.PENDING_PAYMENT,
        OrderStatus.PLACED,
      ),
    ).toThrow(ForbiddenException);
  });

  it('allows admins only the transitions explicitly granted to admins', () => {
    expect(() =>
      authorizeOrderTransition(
        Role.ADMIN,
        OrderStatus.ACCEPTED,
        OrderStatus.CANCELLED,
      ),
    ).not.toThrow();

    expect(() =>
      authorizeOrderTransition(
        Role.ADMIN,
        OrderStatus.READY,
        OrderStatus.PICKED_UP,
      ),
    ).toThrow(ForbiddenException);
  });
});
