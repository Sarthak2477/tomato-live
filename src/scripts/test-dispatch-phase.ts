
import 'dotenv/config';

import { randomUUID, createHmac } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';

import { Queue } from 'bullmq';
import { NestFactory } from '@nestjs/core';

import { DispatchModule } from '../dispatch/dispatch.module.js';
import { PrismaService } from '../infrastructure/database/prisma.service.js';
import { RedisService } from '../infrastructure/redis/redis.service.js';

import {
  DISPATCH_JOB,
  DISPATCH_QUEUE,
  OFFER_EXPIRY_QUEUE,
} from '../infrastructure/queues/dispatch.constants.js';

// --------------------------------------------------
// CONFIGURATION
// --------------------------------------------------

const API_URL = process.env.API_URL || 'http://localhost:3000/api';

const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  throw new Error('JWT_SECRET must match the API authentication configuration');
}

const connection = {
  host: process.env.REDIS_HOST || '127.0.0.1',
  port: Number(process.env.REDIS_PORT || 6379),
};

const runId = randomUUID();

const CENTER = {
  lat: 19.9975,
  lng: 73.7898,
};

const OFFER_WAIT_MS = 45_000;
const EXPIRY_WAIT_MS = 75_000;
const POLL_INTERVAL_MS = 250;

const stateKey = (id: string) => `rider:${id}:state`;

const dispatchQueue = new Queue(DISPATCH_QUEUE, { connection });
const expiryQueue = new Queue(OFFER_EXPIRY_QUEUE, { connection });

let prisma: PrismaService;
let redis: any;

// --------------------------------------------------
// JWT
// --------------------------------------------------

function createJwt(userId: string, role: string): string {
  const header = Buffer.from(
    JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
  ).toString('base64url');

  const payload = Buffer.from(
    JSON.stringify({
      sub: userId,
      role,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  ).toString('base64url');

  const unsigned = `${header}.${payload}`;

  const signature = createHmac('sha256', JWT_SECRET!)
    .update(unsigned)
    .digest('base64url');

  return `${unsigned}.${signature}`;
}

// --------------------------------------------------
// TEST HELPERS
// --------------------------------------------------

function log(message: string) {
  console.log(`\n${'='.repeat(65)}\n${message}\n${'='.repeat(65)}`);
}

function pass(message: string) {
  console.log(`PASS: ${message}`);
}

function fail(message: string): never {
  throw new Error(`FAIL: ${message}`);
}

async function eventually<T>(
  description: string,
  operation: () => Promise<T | null>,
  timeout = OFFER_WAIT_MS,
): Promise<T> {
  const deadline = Date.now() + timeout;

  while (Date.now() < deadline) {
    const result = await operation();

    if (result !== null) {
      return result;
    }

    await sleep(POLL_INTERVAL_MS);
  }

  throw new Error(`Timeout waiting for: ${description}`);
}

async function requestAccept(
  rider: RiderFixture,
  offerId: string,
) {
  return fetch(
    `${API_URL}/riders/${rider.id}/offers/${offerId}/accept`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${rider.token}`,
        'Content-Type': 'application/json',
      },
    },
  );
}

// --------------------------------------------------
// FIXTURE TYPES
// --------------------------------------------------

type RiderFixture = {
  id: string;
  userId: string;
  capacity: number;
  token: string;
};

type OrderFixture = {
  id: string;
  restaurantId: string;
  customerId: string;
};

// --------------------------------------------------
// DATABASE FIXTURES
// --------------------------------------------------

async function createRestaurantAndCustomer() {
  const restaurantUser = await prisma.user.create({
    data: {
      email: `restaurant-${runId}@tomato.test`,
      passwordHash: `test-${runId}`,
      role: 'RESTAURANT',
      restaurant: {
        create: {
          name: `E2E Restaurant ${runId.slice(0, 8)}`,
          address: 'Dispatch E2E fixture',
          latitude: CENTER.lat,
          longitude: CENTER.lng,
        },
      },
    },
    include: { restaurant: true },
  });

  const customerUser = await prisma.user.create({
    data: {
      email: `customer-${runId}@tomato.test`,
      passwordHash: `test-${runId}`,
      role: 'CUSTOMER',
      customer: {
        create: {
          name: 'Dispatch E2E Customer',
        },
      },
    },
    include: { customer: true },
  });

  assert(restaurantUser.restaurant);
  assert(customerUser.customer);

  return {
    restaurantId: restaurantUser.restaurant.id,
    customerId: customerUser.customer.id,
  };
}

async function createRider(
  capacity = 2,
): Promise<RiderFixture> {
  const user = await prisma.user.create({
    data: {
      email: `rider-${randomUUID()}@tomato.test`,
      passwordHash: `test-${runId}`,
      role: 'RIDER',
      rider: {
        create: {
          capacity,
          status: 'ONLINE',
        },
      },
    },
    include: { rider: true },
  });

  assert(user.rider);

  return {
    id: user.rider.id,
    userId: user.id,
    capacity,
    token: createJwt(user.id, 'RIDER'),
  };
}

async function createOrder(
  restaurantId: string,
  customerId: string,
  status = 'READY',
): Promise<OrderFixture> {
  const order = await prisma.order.create({
    data: {
      restaurantId,
      customerId,
      status: status as any,
      totalAmount: '100.00',
    },
  });

  return {
    id: order.id,
    restaurantId,
    customerId,
  };
}

// --------------------------------------------------
// REDIS RIDER LOCATION
// --------------------------------------------------

async function unregisterRider(rider: Pick<RiderFixture, 'id'>) {
  await redis.zrem('riders:last_seen', rider.id);
  await redis.zrem('riders:locations', rider.id);
  await redis.del(stateKey(rider.id));
}

async function registerRider(
  rider: RiderFixture,
  load = 0,
) {
  await redis.geoadd(
    'riders:locations',
    CENTER.lng,
    CENTER.lat,
    rider.id,
  );

  await redis.zadd(
    'riders:last_seen',
    Math.floor(Date.now() / 1000),
    rider.id,
  );

  await redis.hset(stateKey(rider.id), {
    lat: CENTER.lat,
    lng: CENTER.lng,
    load,
    capacity: rider.capacity,
  });

  await redis.expire(stateKey(rider.id), 120);
}

// Keep each scenario isolated from previous test riders.
async function isolateRiders(riders: RiderFixture[]) {
  const currentRiderIds = new Set(riders.map((rider) => rider.id));
  const testRiders = await prisma.user.findMany({
    where: {
      email: {
        startsWith: 'rider-',
        endsWith: '@tomato.test',
      },
    },
    select: {
      rider: { select: { id: true } },
    },
  });

  await Promise.all([
    ...testRiders.flatMap(({ rider }) =>
      rider && !currentRiderIds.has(rider.id)
        ? [unregisterRider(rider)]
        : [],
    ),
    ...riders.map(unregisterRider),
  ]);
}

async function enqueueDispatch(orderId: string) {
  await dispatchQueue.add(
    DISPATCH_JOB,
    { orderId },
    {
      jobId: `e2e-dispatch-${randomUUID()}`,
      removeOnComplete: true,
      attempts: 5,
      backoff: {
        type: 'exponential',
        delay: 1000,
      },
    },
  );
}

async function waitForPendingOffer(
  orderId: string,
  riderId?: string,
) {
  return eventually(
    `pending offer for order ${orderId}`,
    async () => {
      const offer = await prisma.riderOffer.findFirst({
        where: {
          orderId,
          ...(riderId ? { riderId } : {}),
          status: 'PENDING',
          expiresAt: { gt: new Date() },
        },
        orderBy: { createdAt: 'desc' },
      });

      return offer;
    },
  );
}

async function assertNoOfferForRider(
  orderId: string,
  riderId: string,
) {
  const offer = await prisma.riderOffer.findFirst({
    where: {
      orderId,
      riderId,
    },
  });

  assert.equal(
    offer,
    null,
    `Rider ${riderId} unexpectedly received an offer`,
  );
}

async function getAssignments(orderId: string) {
  return prisma.assignment.findMany({
    where: {
      orderId,
      status: 'ACTIVE',
    },
  });
}

// --------------------------------------------------
// TEST B — RIDER ACCEPTS OFFER
// --------------------------------------------------

async function testAcceptOffer(
  restaurantId: string,
  customerId: string,
) {
  log('TEST B — RIDER ACCEPTS AN OFFER');

  const rider = await createRider(2);
  const order = await createOrder(restaurantId, customerId);

  await isolateRiders([rider]);
  await registerRider(rider);

  await enqueueDispatch(order.id);

  const offer = await waitForPendingOffer(
    order.id,
    rider.id,
  );

  const response = await requestAccept(rider, offer.id);

  assert.equal(response.status, 200, 'Acceptance should return HTTP 200');

  const updatedOffer = await prisma.riderOffer.findUniqueOrThrow({
    where: { id: offer.id },
  });

  const updatedOrder = await prisma.order.findUniqueOrThrow({
    where: { id: order.id },
  });

  const assignments = await getAssignments(order.id);

  assert.equal(updatedOffer.status, 'ACCEPTED');
  assert.equal(updatedOrder.status, 'ACCEPTED');
  assert.equal(assignments.length, 1);
  assert.equal(assignments[0].riderId, rider.id);

  pass('Offer transitioned PENDING → ACCEPTED');
  pass('Order transitioned READY → ACCEPTED');
  pass('Exactly one ACTIVE assignment created');

  return { rider, order, offer };
}

// --------------------------------------------------
// TEST C — RIDER IGNORES OFFER / EXPIRATION
// --------------------------------------------------

async function testIgnoredOffer(
  restaurantId: string,
  customerId: string,
) {
  log('TEST C — RIDER IGNORES AN OFFER');

  const rider1 = await createRider(2);
  const rider2 = await createRider(2);

  const order = await createOrder(restaurantId, customerId);

  await isolateRiders([rider1, rider2]);

  await registerRider(rider1);
  await registerRider(rider2);

  await enqueueDispatch(order.id);

  const firstOffer = await waitForPendingOffer(
    order.id,
    rider1.id,
  );

  console.log('First offer:', firstOffer.id);

  // Do not accept or reject it.
  // Allow the actual delayed expiry worker to process it.

  const expiredOffer = await eventually(
    'first offer expiration',
    async () => {
      const offer = await prisma.riderOffer.findUnique({
        where: { id: firstOffer.id },
      });

      return offer?.status === 'EXPIRED' ? offer : null;
    },
    EXPIRY_WAIT_MS,
  );

  assert.equal(expiredOffer.status, 'EXPIRED');

  pass('First rider offer transitioned to EXPIRED');

  // Verify next rider gets the offer.
  const secondOffer = await eventually(
    'second rider offer after expiry',
    async () => {
      return prisma.riderOffer.findFirst({
        where: {
          orderId: order.id,
          riderId: rider2.id,
          status: 'PENDING',
          expiresAt: { gt: new Date() },
        },
        orderBy: { createdAt: 'desc' },
      });
    },
    OFFER_WAIT_MS,
  );

  assert.equal(secondOffer.riderId, rider2.id);

  // Ensure first rider was not retried in the same round.
  const firstRoundAttempts = await prisma.riderOffer.findMany({
    where: {
      orderId: order.id,
      riderId: rider1.id,
      round: firstOffer.round,
    },
  });

  assert.equal(
    firstRoundAttempts.length,
    1,
    'Same rider was offered the order more than once in the same round',
  );

  assert.equal(secondOffer.round, firstOffer.round);

  pass('Next available rider received the next offer');
  pass('First rider was not retried in the same round');

  // Check order remains READY until accepted.
  const currentOrder = await prisma.order.findUniqueOrThrow({
    where: { id: order.id },
  });

  assert.equal(currentOrder.status, 'READY');

  pass('Order remains READY while awaiting rider acceptance');

  return { rider1, rider2, order, firstOffer, secondOffer };
}

// --------------------------------------------------
// TEST D — RIDER CAPACITY
// --------------------------------------------------

async function createActiveAssignments(
  rider: RiderFixture,
  restaurantId: string,
  customerId: string,
  count: number,
) {
  for (let i = 0; i < count; i++) {
    const order = await createOrder(
      restaurantId,
      customerId,
      'ACCEPTED',
    );

    await prisma.assignment.create({
      data: {
        orderId: order.id,
        riderId: rider.id,
        status: 'ACTIVE',
      },
    });
  }
}

async function createPendingOfferForRider(
  rider: RiderFixture,
  restaurantId: string,
  customerId: string,
) {
  const order = await createOrder(restaurantId, customerId);

  await prisma.riderOffer.create({
    data: {
      orderId: order.id,
      riderId: rider.id,
      status: 'PENDING',
      expiresAt: new Date(Date.now() + 120_000),
      round: 1,
    },
  });

  return order;
}

async function testCapacity(
  restaurantId: string,
  customerId: string,
) {
  log('TEST D — RIDER CAPACITY EXCLUSION');

  // D1: 2 active assignments.
  const fullRider = await createRider(2);
  const availableRider = await createRider(2);

  await createActiveAssignments(
    fullRider,
    restaurantId,
    customerId,
    2,
  );

  const order1 = await createOrder(restaurantId, customerId);

  await isolateRiders([fullRider, availableRider]);

  await registerRider(fullRider, 2);
  await registerRider(availableRider, 0);

  await enqueueDispatch(order1.id);

  const offer1 = await waitForPendingOffer(order1.id);

  assert.equal(offer1.riderId, availableRider.id);

  await assertNoOfferForRider(order1.id, fullRider.id);

  pass('D1: Rider with 2 active assignments excluded');

  // D2: 1 active assignment + 1 pending offer.
  const partiallyFullRider = await createRider(2);
  const secondAvailableRider = await createRider(2);

  await createActiveAssignments(
    partiallyFullRider,
    restaurantId,
    customerId,
    1,
  );

  await createPendingOfferForRider(
    partiallyFullRider,
    restaurantId,
    customerId,
  );

  const order2 = await createOrder(restaurantId, customerId);

  await isolateRiders([
    partiallyFullRider,
    secondAvailableRider,
  ]);

  await registerRider(partiallyFullRider, 2);
  await registerRider(secondAvailableRider, 0);

  await enqueueDispatch(order2.id);

  const offer2 = await waitForPendingOffer(order2.id);

  assert.equal(offer2.riderId, secondAvailableRider.id);

  await assertNoOfferForRider(
    order2.id,
    partiallyFullRider.id,
  );

  pass('D2: Rider with 1 active assignment + 1 pending offer excluded');

  return {
    fullRider,
    partiallyFullRider,
    order1,
    order2,
  };
}

// --------------------------------------------------
// TEST E — LATE ACCEPTANCE
// --------------------------------------------------

async function testLateAcceptance(
  restaurantId: string,
  customerId: string,
) {
  log('TEST E — LATE ACCEPTANCE');

  const rider = await createRider(2);
  const order = await createOrder(restaurantId, customerId);

  await isolateRiders([rider]);
  await registerRider(rider);

  await enqueueDispatch(order.id);

  const offer = await waitForPendingOffer(
    order.id,
    rider.id,
  );

  // Simulate the expiry deadline having passed,
  // without allowing the delayed expiry job to execute.
  await prisma.riderOffer.update({
    where: { id: offer.id },
    data: {
      expiresAt: new Date(Date.now() - 1000),
    },
  });

  // Verify the delayed job has not already completed.
  const expiryJob = await expiryQueue.getJob(`expire-${offer.id}`);

  assert(expiryJob, 'Expected an expiry job');

  const expiryState = await expiryJob.getState();

  assert.equal(
    expiryState,
    'delayed',
    'Expiry worker should not have executed yet',
  );

  const response = await requestAccept(rider, offer.id);

  assert.equal(
    response.status,
    409,
    `Expected 409 for late acceptance, got ${response.status}`,
  );

  const updatedOffer = await prisma.riderOffer.findUniqueOrThrow({
    where: { id: offer.id },
  });

  const assignments = await getAssignments(order.id);

  assert.notEqual(updatedOffer.status, 'ACCEPTED');
  assert.equal(assignments.length, 0);

  pass('Late acceptance returned HTTP 409');
  pass('Offer was not accepted before expiry worker execution');
  pass('No ACTIVE assignment was created');

  return { rider, order, offer };
}

// --------------------------------------------------
// TEST F — DUPLICATE / CONCURRENT ACCEPTANCE
// --------------------------------------------------

async function testDuplicateAcceptance(
  restaurantId: string,
  customerId: string,
) {
  log('TEST F — SIMULTANEOUS DUPLICATE ACCEPTANCE');

  const rider = await createRider(2);
  const order = await createOrder(restaurantId, customerId);

  await isolateRiders([rider]);
  await registerRider(rider);

  await enqueueDispatch(order.id);

  const offer = await waitForPendingOffer(
    order.id,
    rider.id,
  );

  // Start both requests concurrently.
  const responses = await Promise.all([
    requestAccept(rider, offer.id),
    requestAccept(rider, offer.id),
  ]);

  const statuses = responses.map((response) => response.status);

  console.log('Concurrent HTTP statuses:', statuses);

  assert.equal(
    statuses.filter((status) => status === 200).length,
    1,
    'Exactly one acceptance should succeed',
  );

  assert.equal(
    statuses.filter((status) => status === 409).length,
    1,
    'Exactly one acceptance should return conflict',
  );

  const updatedOffer = await prisma.riderOffer.findUniqueOrThrow({
    where: { id: offer.id },
  });

  const updatedOrder = await prisma.order.findUniqueOrThrow({
    where: { id: order.id },
  });

  const assignments = await getAssignments(order.id);

  assert.equal(updatedOffer.status, 'ACCEPTED');
  assert.equal(updatedOrder.status, 'ACCEPTED');
  assert.equal(assignments.length, 1);
  assert.equal(assignments[0].riderId, rider.id);

  pass('Exactly one concurrent request succeeded');
  pass('Other request received HTTP 409');
  pass('Offer accepted exactly once');
  pass('Order accepted exactly once');
  pass('Exactly one ACTIVE assignment exists');

  return { rider, order, offer };
}

// --------------------------------------------------
// MAIN TEST RUNNER
// --------------------------------------------------

async function main() {
  const app = await NestFactory.createApplicationContext(
    DispatchModule,
    { logger: false },
  );

  prisma = app.get(PrismaService);
  redis = app.get(RedisService).client;

  try {
    // Verify API availability.
    const health = await fetch(`${API_URL}/health`).catch(() => null);

    if (!health?.ok) {
      throw new Error(
        `API is not available at ${API_URL}. Start the API and workers first.`,
      );
    }

    console.log('\nTOMATO LIVE — DISPATCH E2E TEST');
    console.log(`Run ID: ${runId}`);
    console.log(`API: ${API_URL}`);

    const { restaurantId, customerId } =
      await createRestaurantAndCustomer();

    // Run tests sequentially to isolate dispatch scenarios.
    await testAcceptOffer(restaurantId, customerId);

    await testIgnoredOffer(restaurantId, customerId);

    await testCapacity(restaurantId, customerId);

    await testLateAcceptance(restaurantId, customerId);

    await testDuplicateAcceptance(restaurantId, customerId);

    log('ALL DISPATCH E2E TESTS PASSED');

    console.log('B: Rider acceptance                  PASS');
    console.log('C: Offer expiry and reassignment     PASS');
    console.log('D1: Fully occupied rider             PASS');
    console.log('D2: Active + pending offer capacity  PASS');
    console.log('E: Late acceptance                   PASS');
    console.log('F: Concurrent duplicate acceptance  PASS');

    console.log('\nFixture rows retained for inspection.');
  } catch (error) {
    console.error('\nDISPATCH E2E TEST FAILED');
    console.error(error);
    process.exitCode = 1;
  } finally {
    await Promise.all([
      dispatchQueue.close(),
      expiryQueue.close(),
      app.close(),
    ]);
  }
}

await main();
