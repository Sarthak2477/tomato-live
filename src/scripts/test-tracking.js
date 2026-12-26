
import 'dotenv/config';

import { createHmac, randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';

// Optional: JSON body for POST /api/orders/:id/status
// Example: {"status":"PICKED_UP"}
const STATUS_BODY = process.env.STATUS_BODY;

// Test configuration
const HEARTBEAT_TIMEOUT = 20000;
const LOCATION_TIMEOUT = 15000;
const STATUS_TIMEOUT = 10000;
const databaseUrl = process.env.DATABASE_URL;
const JWT_SECRET = process.env.JWT_SECRET;

if (!databaseUrl) {
  throw new Error('DATABASE_URL is required to create tracking test fixtures');
}
if (!JWT_SECRET) {
  throw new Error('JWT_SECRET is required to sign tracking test tokens');
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: databaseUrl }),
});
const redis = new Redis({
  host: process.env.REDIS_HOST || 'localhost',
  port: Number(process.env.REDIS_PORT || 6379),
  maxRetriesPerRequest: null,
});
const runId = randomUUID();
const center = { lat: 19.9975, lng: 73.7898 };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }

  console.log(`  PASS: ${message}`);
}

function createJwt(userId, role) {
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
  const signature = createHmac('sha256', JWT_SECRET)
    .update(unsigned)
    .digest('base64url');

  return `${unsigned}.${signature}`;
}

async function createTrackingFixtures() {
  const fixtures = {
    userIds: [],
    customerId: null,
    restaurantId: null,
    riderId: null,
    orderId: null,
    customerToken: null,
    riderToken: null,
  };

  try {
    const customerUser = await prisma.user.create({
      data: {
        email: `tracking-customer-${runId}@tomato.test`,
        passwordHash: `tracking-test-${runId}`,
        role: 'CUSTOMER',
        customer: { create: { name: `Tracking Test ${runId.slice(0, 8)}` } },
      },
      include: { customer: true },
    });
    fixtures.userIds.push(customerUser.id);
    fixtures.customerId = customerUser.customer.id;
    fixtures.customerToken = createJwt(customerUser.id, 'CUSTOMER');

    const riderUser = await prisma.user.create({
      data: {
        email: `tracking-rider-${runId}@tomato.test`,
        passwordHash: `tracking-test-${runId}`,
        role: 'RIDER',
        rider: { create: { capacity: 2, status: 'ONLINE' } },
      },
      include: { rider: true },
    });
    fixtures.userIds.push(riderUser.id);
    fixtures.riderId = riderUser.rider.id;
    fixtures.riderToken = createJwt(riderUser.id, 'RIDER');

    const restaurantUser = await prisma.user.create({
      data: {
        email: `tracking-restaurant-${runId}@tomato.test`,
        passwordHash: `tracking-test-${runId}`,
        role: 'RESTAURANT',
        restaurant: {
          create: {
            name: `Tracking Test ${runId.slice(0, 8)}`,
            address: 'Tracking E2E fixture',
            latitude: center.lat,
            longitude: center.lng,
          },
        },
      },
      include: { restaurant: true },
    });
    fixtures.userIds.push(restaurantUser.id);
    fixtures.restaurantId = restaurantUser.restaurant.id;

    await prisma.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          customerId: fixtures.customerId,
          restaurantId: fixtures.restaurantId,
          status: 'ACCEPTED',
          totalAmount: '100.00',
          deliveryLat: center.lat + 0.01,
          deliveryLng: center.lng + 0.01,
        },
      });
      fixtures.orderId = order.id;

      await tx.assignment.create({
        data: {
          orderId: order.id,
          riderId: fixtures.riderId,
          status: 'ACTIVE',
        },
      });

      await tx.orderEvent.create({
        data: {
          orderId: order.id,
          fromStatus: 'PLACED',
          toStatus: 'ACCEPTED',
          changedBy: customerUser.id,
        },
      });
    });

    console.log(`  Fixture order: ${fixtures.orderId}`);
    console.log(`  Fixture rider: ${fixtures.riderId}`);
    return fixtures;
  } catch (error) {
    await cleanupTrackingFixtures(fixtures);
    throw error;
  }
}

async function cleanupTrackingFixtures(fixtures) {
  if (fixtures.riderId) {
    await Promise.all([
      redis.zrem('riders:last_seen', fixtures.riderId),
      redis.zrem('riders:locations', fixtures.riderId),
      redis.del(`rider:${fixtures.riderId}:state`),
    ]);
  }

  if (fixtures.orderId || fixtures.userIds.length) {
    await prisma.$transaction(async (tx) => {
      if (fixtures.orderId) {
        await tx.orderEvent.deleteMany({ where: { orderId: fixtures.orderId } });
        await tx.payment.deleteMany({ where: { orderId: fixtures.orderId } });
        await tx.orderItem.deleteMany({ where: { orderId: fixtures.orderId } });
        await tx.idempotencyKey.deleteMany({ where: { orderId: fixtures.orderId } });
        await tx.riderOffer.deleteMany({ where: { orderId: fixtures.orderId } });
        await tx.assignment.deleteMany({ where: { orderId: fixtures.orderId } });
        await tx.order.deleteMany({ where: { id: fixtures.orderId } });
      }

      if (fixtures.riderId) {
        await tx.rider.deleteMany({ where: { id: fixtures.riderId } });
      }
      if (fixtures.customerId) {
        await tx.customer.deleteMany({ where: { id: fixtures.customerId } });
      }
      if (fixtures.restaurantId) {
        await tx.restaurant.deleteMany({ where: { id: fixtures.restaurantId } });
      }
      await tx.user.deleteMany({ where: { id: { in: fixtures.userIds } } });
    });
  }
}

async function apiRequest(path, options = {}) {
  const response = await fetch(`${BASE_URL}${path}`, options);
  const text = await response.text();

  let data;

  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = text;
  }

  if (!response.ok) {
    throw new Error(
      `${options.method || 'GET'} ${path} failed: ` +
      `${response.status} ${response.statusText}\n` +
      `${typeof data === 'string' ? data : JSON.stringify(data)}`,
    );
  }

  return data;
}

function createEventReader(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();

  let buffer = '';

  async function nextEvent(timeoutMs) {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const remaining = deadline - Date.now();

      const result = await Promise.race([
        reader.read().then((value) => ({
          type: 'data',
          value,
        })),
        sleep(remaining).then(() => ({
          type: 'timeout',
        })),
      ]);

      if (result.type === 'timeout') {
        return null;
      }

      if (result.value.done) {
        throw new Error('SSE connection closed unexpectedly');
      }

      buffer += decoder.decode(result.value.value, {
        stream: true,
      });

      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() || '';

      for (const block of blocks) {
        const lines = block.split(/\r?\n/);

        let event = 'message';
        const dataLines = [];

        for (const line of lines) {
          if (line.startsWith('event:')) {
            event = line.slice(6).trim();
          }

          if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trim());
          }
        }

        if (dataLines.length) {
          const rawData = dataLines.join('\n');

          let data = rawData;

          try {
            data = JSON.parse(rawData);
          } catch {
            // Keep the original text if it isn't JSON.
          }

          return { event, data };
        }
      }
    }

    return null;
  }

  return {
    nextEvent,
    close: () => reader.cancel(),
  };
}

async function waitForEvent(eventReader, eventName, timeoutMs) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const event = await eventReader.nextEvent(
      deadline - Date.now(),
    );

    if (!event) {
      break;
    }

    console.log(`  SSE event received: ${event.event}`);

    if (event.event === eventName) {
      return event;
    }
  }

  throw new Error(
    `Did not receive "${eventName}" within ${timeoutMs}ms`,
  );
}

async function testTracking(fixtures) {
  let eventReader;

  console.log('\n======================================');
  console.log(' TOMATO LIVE - TRACKING E2E TEST');
  console.log('======================================\n');

  try {
    const { orderId, riderId, customerToken, riderToken } = fixtures;

    // ----------------------------------
    // TEST 1: Fetch order
    // ----------------------------------

    console.log('TEST 1: Fetch order');

    const order = await apiRequest(
      `/api/orders/${orderId}`,
      {
        headers: {
          Authorization: `Bearer ${customerToken}`,
        },
      },
    );

    assert(
      order.id === orderId,
      'Customer can retrieve their order',
    );

    console.log('  Order status:', order.status);

    // ----------------------------------
    // TEST 2: Connect to SSE
    // ----------------------------------

    console.log('\nTEST 2: Connect to SSE tracking');

    const trackingResponse = await fetch(
      `${BASE_URL}/api/orders/${orderId}/track`,
      {
        headers: {
          Authorization: `Bearer ${customerToken}`,
          Accept: 'text/event-stream',
        },
        signal: AbortSignal.timeout(120000),
      },
    );

    assert(
      trackingResponse.ok,
      'Tracking endpoint returned HTTP 200',
    );

    assert(
      trackingResponse.headers
        .get('content-type')
        ?.includes('text/event-stream'),
      'Response content type is text/event-stream',
    );

    eventReader = createEventReader(trackingResponse);

    // ----------------------------------
    // TEST 3: Initial snapshot
    // ----------------------------------

    console.log('\nTEST 3: Initial tracking snapshot');

    const snapshot = await waitForEvent(
      eventReader,
      'snapshot',
      10000,
    );

    assert(
      snapshot.data.orderId === orderId,
      'Snapshot belongs to the requested order',
    );

    console.log(
      '  Snapshot data:',
      JSON.stringify(snapshot.data, null, 2),
    );

    // ----------------------------------
    // TEST 4: Rider location update
    // ----------------------------------

    console.log('\nTEST 4: Rider location update');

    const locationEventPromise = waitForEvent(
      eventReader,
      'location_update',
      LOCATION_TIMEOUT,
    );

    // Give the SSE subscriber time to register.
    await sleep(500);

    const locationBody = {
      lat: 19.9980,
      lng: 73.7900,
    };

    await apiRequest(
      `/api/riders/${riderId}/location`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${riderToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(locationBody),
      },
    );

    console.log('  Rider location submitted:', locationBody);

    const locationEvent = await locationEventPromise;

    assert(
      locationEvent.data.orderId === orderId,
      'Location event belongs to the requested order',
    );

    console.log(
      '  Location event data:',
      JSON.stringify(locationEvent.data, null, 2),
    );

    // ----------------------------------
    // TEST 5: Order status update
    // ----------------------------------

    if (STATUS_BODY) {
      console.log('\nTEST 5: Order status update');

      const statusEventPromise = waitForEvent(
        eventReader,
        'order_update',
        STATUS_TIMEOUT,
      );

      await apiRequest(
        `/api/orders/${orderId}/status`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${customerToken}`,
            'Content-Type': 'application/json',
          },
          body: STATUS_BODY,
        },
      );

      const statusEvent = await statusEventPromise;

      assert(
        statusEvent.data.orderId === orderId,
        'Status event belongs to the requested order',
      );

      console.log(
        '  Status event data:',
        JSON.stringify(statusEvent.data, null, 2),
      );
    } else {
      console.log(
        '\nTEST 5: SKIPPED - STATUS_BODY was not supplied',
      );
    }

    // ----------------------------------
    // TEST 6: Heartbeat
    // ----------------------------------

    console.log('\nTEST 6: SSE heartbeat');

    const heartbeat = await waitForEvent(
      eventReader,
      'heartbeat',
      HEARTBEAT_TIMEOUT,
    );

    assert(
      heartbeat.event === 'heartbeat',
      'Server sends heartbeat to connected customer',
    );

    // ----------------------------------
    // TEST 7: Disconnect
    // ----------------------------------

    console.log('\nTEST 7: Disconnect SSE');

    await eventReader.close();
    eventReader = null;

    console.log('  PASS: SSE reader disconnected');

    console.log('\n======================================');
    console.log(' ALL TRACKING TESTS PASSED');
    console.log('======================================\n');
  } finally {
    if (eventReader) {
      await eventReader.close().catch(() => {});
    }
  }
}

async function main() {
  let fixtures;

  try {
    fixtures = await createTrackingFixtures();
    await testTracking(fixtures);
  } finally {
    if (fixtures) {
      await cleanupTrackingFixtures(fixtures);
      console.log('  Test fixtures and rider Redis state removed');
    }

    await Promise.allSettled([
      prisma.$disconnect(),
      redis.quit(),
    ]);
  }
}

main().catch((error) => {
  console.error('\n======================================');
  console.error(' TRACKING TEST FAILED');
  console.error('======================================');
  console.error(error.message);
  process.exitCode = 1;
});
