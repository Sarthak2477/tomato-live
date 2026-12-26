import 'dotenv/config';

import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { NestFactory } from '@nestjs/core';
import { Queue } from 'bullmq';

import { DispatchModule } from '../dispatch/dispatch.module.js';
import { PrismaService } from '../infrastructure/database/prisma.service.js';
import { RedisService } from '../infrastructure/redis/redis.service.js';
import {
  DISPATCH_JOB,
  DISPATCH_QUEUE,
  OFFER_EXPIRY_QUEUE,
} from '../infrastructure/queues/dispatch.constants.js';

const RIDER_COUNT = 100;
const ORDER_COUNT = 300;
const RIDER_CAPACITY = 3;
const OFFER_WAIT_MS = 120_000;
const POLL_INTERVAL_MS = 500;
const ACCEPTANCE_BATCH_SIZE = 20;
const OFFER_LIFETIME_MS = 10 * 60_000;
const RIDER_STATE_TTL_SECONDS = 15 * 60;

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
const emailPrefix = `${runId}-`;

type RiderFixture = {
  id: string;
  userId: string;
  capacity: number;
  lat: number;
  lng: number;
  token: string;
};

type PendingOffer = {
  id: string;
  orderId: string;
  riderId: string;
};

type AcceptResult = {
  offerId: string;
  status: number;
  body: string;
};

let prisma: PrismaService;
let redis: RedisService['client'];
let heartbeatTimer: NodeJS.Timeout | undefined;
let heartbeatWork: Promise<void> = Promise.resolve();
const dispatchJobIds: string[] = [];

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

async function eventually<T>(
  description: string,
  operation: () => Promise<T | null>,
  timeout = OFFER_WAIT_MS,
): Promise<T> {
  const deadline = Date.now() + timeout;

  while (Date.now() < deadline) {
    const result = await operation();
    if (result !== null) return result;
    await sleep(POLL_INTERVAL_MS);
  }

  throw new Error(`Timed out waiting for ${description}`);
}

function locationFor(index: number) {
  return {
    lat: -45 + Math.floor(index / 10) * 10,
    lng: -135 + (index % 10) * 30,
  };
}

function fixtureIndex(email: string, type: 'restaurant' | 'rider') {
  const match = email.match(new RegExp(`-${type}-(\\d+)@`));
  assert(match, `Could not read ${type} index from fixture email`);
  return Number(match[1]);
}

async function createFixtures() {
  const restaurantUsers = await prisma.user.createManyAndReturn({
    data: Array.from({ length: RIDER_COUNT }, (_, index) => ({
      email: `${emailPrefix}restaurant-${index}@tomato.test`,
      passwordHash: `load-test-${runId}`,
      role: 'RESTAURANT' as const,
    })),
    select: { id: true, email: true },
  });
  const restaurantIndexByUserId = new Map(
    restaurantUsers.map((user) => [
      user.id,
      fixtureIndex(user.email, 'restaurant'),
    ]),
  );

  const restaurants = await prisma.restaurant.createManyAndReturn({
    data: restaurantUsers.map(({ id }, index) => {
      const { lat, lng } = locationFor(index);
      return {
        userId: id,
        name: `Dispatch Load ${runId.slice(0, 8)}-${index}`,
        address: 'Dispatch load-test fixture',
        latitude: lat,
        longitude: lng,
      };
    }),
    select: { id: true, userId: true },
  });
  const restaurantIdByIndex = new Map<number, string>();
  for (const restaurant of restaurants) {
    const index = restaurantIndexByUserId.get(restaurant.userId);
    assert(index !== undefined, 'Restaurant fixture user index is missing');
    restaurantIdByIndex.set(index, restaurant.id);
  }

  const customerUser = await prisma.user.create({
    data: {
      email: `${emailPrefix}customer@tomato.test`,
      passwordHash: `load-test-${runId}`,
      role: 'CUSTOMER',
      customer: {
        create: { name: `Dispatch Load Customer ${runId.slice(0, 8)}` },
      },
    },
    include: { customer: true },
  });

  assert.equal(restaurants.length, RIDER_COUNT);
  assert(customerUser.customer);

  const riderUsers = await prisma.user.createManyAndReturn({
    data: Array.from({ length: RIDER_COUNT }, (_, index) => ({
      email: `${emailPrefix}rider-${index}@tomato.test`,
      passwordHash: `load-test-${runId}`,
      role: 'RIDER' as const,
    })),
    select: { id: true, email: true },
  });
  const riderIndexByUserId = new Map(
    riderUsers.map((user) => [user.id, fixtureIndex(user.email, 'rider')]),
  );

  const riderRows = await prisma.rider.createManyAndReturn({
    data: riderUsers.map(({ id }) => ({
      userId: id,
      capacity: RIDER_CAPACITY,
      status: 'ONLINE' as const,
    })),
    select: { id: true, userId: true, capacity: true },
  });

  const riders: RiderFixture[] = riderRows.map((rider) => {
    const index = riderIndexByUserId.get(rider.userId);
    assert(index !== undefined, 'Rider fixture user index is missing');
    return {
      ...rider,
      ...locationFor(index),
      token: createJwt(rider.userId, 'RIDER'),
    };
  });

  const orders = await prisma.order.createManyAndReturn({
    data: Array.from({ length: ORDER_COUNT }, (_, index) => {
      const restaurantId = restaurantIdByIndex.get(
        Math.floor(index / (ORDER_COUNT / RIDER_COUNT)),
      );
      assert(restaurantId, 'Restaurant fixture location is missing');
      return {
        restaurantId,
        customerId: customerUser.customer!.id,
        status: 'READY' as const,
        totalAmount: '100.00',
      };
    }),
    select: { id: true },
  });

  return {
    restaurantIds: restaurants.map(({ id }) => id),
    riders,
    orderIds: orders.map(({ id }) => id),
  };
}

async function registerRiders(riders: RiderFixture[]) {
  const pipeline = redis.pipeline();
  const lastSeen = Math.floor(Date.now() / 1000);

  for (const rider of riders) {
    pipeline.geoadd('riders:locations', rider.lng, rider.lat, rider.id);
    pipeline.zadd('riders:last_seen', lastSeen, rider.id);
    pipeline.hset(`rider:${rider.id}:state`, {
      lat: rider.lat,
      lng: rider.lng,
      load: 0,
      capacity: rider.capacity,
    });
    pipeline.expire(
      `rider:${rider.id}:state`,
      RIDER_STATE_TTL_SECONDS,
    );
  }

  const results = await pipeline.exec();
  assert(results, 'Redis rider registration pipeline returned no results');
  assert(
    results.every(([error]) => error === null),
    'One or more Redis rider registrations failed',
  );
}

function startHeartbeat(riders: RiderFixture[], orderIds: string[]) {
  heartbeatTimer = setInterval(() => {
    heartbeatWork = heartbeatWork
      .then(async () => {
        const lastSeen = Math.floor(Date.now() / 1000);
        const pipeline = redis.pipeline();

        for (const rider of riders) {
          pipeline.zadd('riders:last_seen', lastSeen, rider.id);
          pipeline.expire(
            `rider:${rider.id}:state`,
            RIDER_STATE_TTL_SECONDS,
          );
        }

        await Promise.all([
          pipeline.exec(),
          prisma.riderOffer.updateMany({
            where: {
              orderId: { in: orderIds },
              status: 'PENDING',
            },
            data: { expiresAt: new Date(Date.now() + OFFER_LIFETIME_MS) },
          }),
        ]);
      })
      .catch((error: unknown) => {
        console.error('Load-test heartbeat failed:', error);
      });
  }, 15_000);
  heartbeatTimer.unref();
}

async function enqueueDispatchJobs(
  dispatchQueue: Queue,
  orderIds: string[],
) {
  const jobs = orderIds.map((orderId) => {
    const jobId = `dispatch-load-${runId}-${orderId}`;
    dispatchJobIds.push(jobId);

    return {
      name: DISPATCH_JOB,
      data: { orderId },
      opts: {
        jobId,
        removeOnComplete: true,
        attempts: 5,
        backoff: { type: 'exponential' as const, delay: 500 },
      },
    };
  });

  await dispatchQueue.addBulk(jobs);
}

async function waitForOffers(orderIds: string[]): Promise<PendingOffer[]> {
  return eventually(
    `${ORDER_COUNT} pending offers`,
    async () => {
      const offers = await prisma.riderOffer.findMany({
        where: {
          orderId: { in: orderIds },
          status: 'PENDING',
          expiresAt: { gt: new Date() },
        },
        select: { id: true, orderId: true, riderId: true },
      });

      const distinctOrders = new Set(offers.map(({ orderId }) => orderId));
      return offers.length === ORDER_COUNT && distinctOrders.size === ORDER_COUNT
        ? offers
        : null;
    },
  );
}

async function requestAccept(
  rider: RiderFixture,
  offerId: string,
): Promise<AcceptResult> {
  try {
    const response = await fetch(
      `${API_URL}/riders/${rider.id}/offers/${offerId}/accept`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${rider.token}` },
      },
    );

    return {
      offerId,
      status: response.status,
      body: await response.text(),
    };
  } catch (error) {
    return {
      offerId,
      status: 0,
      body: error instanceof Error ? error.message : String(error),
    };
  }
}

async function removeQueueJob(queue: Queue, jobId: string) {
  const deadline = Date.now() + 15_000;

  while (Date.now() < deadline) {
    const job = await queue.getJob(jobId);
    if (!job) return;

    if ((await job.getState()) !== 'active') {
      await job.remove();
      return;
    }

    await sleep(100);
  }

  throw new Error(`Queue job remained active during cleanup: ${jobId}`);
}

async function removeQueueJobs(queue: Queue, jobIds: string[]) {
  const errors: unknown[] = [];

  for (let offset = 0; offset < jobIds.length; offset += 25) {
    const batch = jobIds.slice(offset, offset + 25);
    const results = await Promise.allSettled(
      batch.map((jobId) => removeQueueJob(queue, jobId)),
    );
    errors.push(
      ...results
        .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        .map(({ reason }) => reason),
    );
  }

  return errors;
}

async function cleanupFixtures(
  dispatchQueue: Queue,
  expiryQueue: Queue,
) {
  const users = await prisma.user.findMany({
    where: { email: { startsWith: emailPrefix } },
    select: {
      id: true,
      rider: { select: { id: true } },
      restaurant: { select: { id: true } },
      customer: { select: { id: true } },
    },
  });

  const userIds = users.map(({ id }) => id);
  const riderIds = users.flatMap(({ rider }) =>
    rider ? [rider.id] : [],
  );
  const restaurantIds = users.flatMap(({ restaurant }) =>
    restaurant ? [restaurant.id] : [],
  );
  const customerIds = users.flatMap(({ customer }) =>
    customer ? [customer.id] : [],
  );
  const orders = await prisma.order.findMany({
    where: { restaurantId: { in: restaurantIds } },
    select: { id: true },
  });
  const orderIds = orders.map(({ id }) => id);

  const cleanupErrors: unknown[] = [];
  const redisResults = await Promise.allSettled(
    riderIds.map(async (riderId) => {
      await redis.zrem('riders:last_seen', riderId);
      await redis.zrem('riders:locations', riderId);
      await redis.del(`rider:${riderId}:state`);
    }),
  );
  cleanupErrors.push(
    ...redisResults
      .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      .map(({ reason }) => reason),
  );

  cleanupErrors.push(...await removeQueueJobs(dispatchQueue, dispatchJobIds));

  const offers = orderIds.length
    ? await prisma.riderOffer.findMany({
        where: { orderId: { in: orderIds } },
        select: { id: true },
      })
    : [];
  cleanupErrors.push(
    ...await removeQueueJobs(
      expiryQueue,
      offers.map(({ id }) => `expire-${id}`),
    ),
  );

  await prisma.$transaction(async (tx) => {
    await tx.orderEvent.deleteMany({ where: { orderId: { in: orderIds } } });
    await tx.payment.deleteMany({ where: { orderId: { in: orderIds } } });
    await tx.orderItem.deleteMany({ where: { orderId: { in: orderIds } } });
    await tx.idempotencyKey.deleteMany({
      where: {
        OR: [
          { orderId: { in: orderIds } },
          { customerId: { in: customerIds } },
        ],
      },
    });
    await tx.riderOffer.deleteMany({ where: { orderId: { in: orderIds } } });
    await tx.assignment.deleteMany({ where: { orderId: { in: orderIds } } });
    await tx.order.deleteMany({ where: { id: { in: orderIds } } });
    await tx.rider.deleteMany({ where: { id: { in: riderIds } } });
    await tx.restaurant.deleteMany({ where: { id: { in: restaurantIds } } });
    await tx.customer.deleteMany({ where: { id: { in: customerIds } } });
    await tx.user.deleteMany({ where: { id: { in: userIds } } });
  });

  console.log(
    `CLEANUP: removed ${orderIds.length} orders, ${riderIds.length} riders, and ${userIds.length} users`,
  );

  if (cleanupErrors.length > 0) {
    throw new AggregateError(cleanupErrors, 'Some Redis or queue cleanup operations failed');
  }
}

async function main() {
  const app = await NestFactory.createApplicationContext(DispatchModule, {
    logger: false,
  });
  const dispatchQueue = new Queue(DISPATCH_QUEUE, { connection });
  const expiryQueue = new Queue(OFFER_EXPIRY_QUEUE, { connection });
  prisma = app.get(PrismaService);
  redis = app.get(RedisService).client;

  try {
    const health = await fetch(`${API_URL}/health`).catch(() => null);
    assert(health?.ok, `API is not available at ${API_URL}`);

    console.log('DISPATCH LOAD TEST');
    console.log(`Run ID: ${runId}`);
    console.log(`${RIDER_COUNT} riders, ${ORDER_COUNT} orders, capacity ${RIDER_CAPACITY}`);

    const fixtures = await createFixtures();
    await registerRiders(fixtures.riders);
    startHeartbeat(fixtures.riders, fixtures.orderIds);

    await enqueueDispatchJobs(dispatchQueue, fixtures.orderIds);
    console.log('Waiting for one pending offer per order...');
    const offers = await waitForOffers(fixtures.orderIds);

    const ridersById = new Map(
      fixtures.riders.map((rider) => [rider.id, rider]),
    );
    const capacityReservations = new Map<string, number>();

    for (const offer of offers) {
      capacityReservations.set(
        offer.riderId,
        (capacityReservations.get(offer.riderId) ?? 0) + 1,
      );
    }
    for (const [riderId, count] of capacityReservations) {
      assert(
        count <= RIDER_CAPACITY,
        `Rider ${riderId} has ${count} pending reservations (capacity ${RIDER_CAPACITY})`,
      );
    }

    await prisma.riderOffer.updateMany({
      where: { id: { in: offers.map(({ id }) => id) }, status: 'PENDING' },
      data: { expiresAt: new Date(Date.now() + OFFER_LIFETIME_MS) },
    });

    console.log(
      `Racing duplicate accept requests in batches of ${ACCEPTANCE_BATCH_SIZE} offers...`,
    );
    const responses: AcceptResult[] = [];
    for (let offset = 0; offset < offers.length; offset += ACCEPTANCE_BATCH_SIZE) {
      const batch = offers.slice(offset, offset + ACCEPTANCE_BATCH_SIZE);
      const requests = batch.flatMap((offer) => {
        const rider = ridersById.get(offer.riderId);
        assert(rider, `Offer ${offer.id} belongs to an unknown rider`);
        return [
          requestAccept(rider, offer.id),
          requestAccept(rider, offer.id),
        ];
      });
      responses.push(...await Promise.all(requests));
    }
    const succeeded = responses.filter(({ status }) => status === 200);
    const conflicted = responses.filter(({ status }) => status === 409);
    const unexpected = responses.filter(
      ({ status }) => status !== 200 && status !== 409,
    );

    assert.equal(
      succeeded.length,
      ORDER_COUNT,
      `Expected one successful acceptance per order; unexpected responses: ${JSON.stringify(unexpected.slice(0, 10))}`,
    );
    assert.equal(
      conflicted.length,
      ORDER_COUNT,
      'Each duplicate acceptance should return HTTP 409',
    );
    assert.equal(unexpected.length, 0, JSON.stringify(unexpected.slice(0, 10)));

    const assignments = await prisma.assignment.findMany({
      where: {
        orderId: { in: fixtures.orderIds },
        status: 'ACTIVE',
      },
      select: { orderId: true, riderId: true },
    });
    assert.equal(assignments.length, ORDER_COUNT);

    const assignmentsByOrder = new Map<string, number>();
    const assignmentsByRider = new Map<string, number>();
    for (const assignment of assignments) {
      assignmentsByOrder.set(
        assignment.orderId,
        (assignmentsByOrder.get(assignment.orderId) ?? 0) + 1,
      );
      assignmentsByRider.set(
        assignment.riderId,
        (assignmentsByRider.get(assignment.riderId) ?? 0) + 1,
      );
    }

    assert.equal(assignmentsByOrder.size, ORDER_COUNT);
    for (const orderId of fixtures.orderIds) {
      assert.equal(
        assignmentsByOrder.get(orderId),
        1,
        `Order ${orderId} does not have exactly one active assignment`,
      );
    }
    for (const rider of fixtures.riders) {
      const load = assignmentsByRider.get(rider.id) ?? 0;
      assert(
        load <= rider.capacity,
        `Rider ${rider.id} has ${load} active assignments (capacity ${rider.capacity})`,
      );
    }

    console.log(`PASS: ${ORDER_COUNT} orders each have exactly one active assignment`);
    console.log(`PASS: ${succeeded.length} accepts succeeded and ${conflicted.length} duplicates returned 409`);
    console.log(`PASS: No rider exceeds capacity ${RIDER_CAPACITY}`);
  } catch (error) {
    console.error('DISPATCH LOAD TEST FAILED');
    console.error(error);
    process.exitCode = 1;
  } finally {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    await heartbeatWork;

    try {
      await cleanupFixtures(dispatchQueue, expiryQueue);
    } catch (error) {
      console.error('LOAD TEST CLEANUP FAILED');
      console.error(error);
      process.exitCode = 1;
    }

    await Promise.allSettled([
      dispatchQueue.close(),
      expiryQueue.close(),
      app.close(),
    ]);
  }
}

await main();