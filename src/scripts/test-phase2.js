import { config } from 'dotenv';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../.env') });

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL must be set in the project root .env file');
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString }),
});

const BASE_URL = 'http://localhost:3000/api';

const CUSTOMER_TOKEN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJhYjA3ZWRmMS0xYTQwLTQxMDctYjA3Ny0zNDk4ZDhkN2Y1NjIiLCJyb2xlIjoiQ1VTVE9NRVIiLCJpYXQiOjE3OTc5Mjc3MzgsImV4cCI6MTc5ODAxNDEzOH0.A2-q_dRXnlb_OxC5hWDO0sRV46MgJaOQUGZcPYb7zpI';
const RESTAURANT_TOKEN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJmOTFhNTlkZS1lNDNkLTRmYWMtYTI5OS04ZmM5MzgzNzE5MjUiLCJyb2xlIjoiUkVTVEFVUkFOVCIsImlhdCI6MTc5NzkzMzQ0NiwiZXhwIjoxNzk4MDE5ODQ2fQ.rVs9vegb_g72ehKXmqk_AqtZGJ5z1mvqTQuGqgPS2JE';

const RESTAURANT_ID = '3b6dd8f7-49b2-48f6-9ad2-48905ca2987b';
const PRODUCT_ID = '21c8823a-7497-4337-8218-7df01f32e78d';

const TEST_RUN = `phase2-${Date.now()}`;

const payload = {
  restaurantId: RESTAURANT_ID,
  items: [
    {
      productId: PRODUCT_ID,
      quantity: 2,
    },
  ],
};

let orderId;
let passed = 0;
let failed = 0;

function check(name, condition, details = '') {
  if (condition) {
    passed++;
    console.log(`\n[PASS] ${name}`);
  } else {
    failed++;
    console.log(`\n[FAIL] ${name}`);
  }

  if (details) console.log(`       ${details}`);
}

async function api(path, token, options = {}) {
  return fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: {
      ...(options.headers || {}),
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  });
}

async function createOrder(key) {
  return api('/orders', CUSTOMER_TOKEN, {
    method: 'POST',
    headers: {
      'Idempotency-Key': key,
    },
    body: JSON.stringify(payload),
  });
}

// --------------------------------------------------
// TEST 1: 20 PARALLEL REQUESTS WITH SAME KEY
// --------------------------------------------------

async function testParallelIdempotency() {
  console.log('\n================================');
  console.log('TEST 1: PARALLEL IDEMPOTENCY');
  console.log('================================');

  const key = `${TEST_RUN}-parallel`;

  const responses = await Promise.all(
    Array.from({ length: 20 }, () => createOrder(key)),
  );

  const results = await Promise.all(
    responses.map(async (response) => ({
      status: response.status,
      body: await response.json(),
    })),
  );

  const allSuccessful = results.every(
    (r) => r.status >= 200 && r.status < 300,
  );

  const ids = results
    .filter((r) => r.body.id)
    .map((r) => r.body.id);

  const uniqueIds = [...new Set(ids)];

  check(
    'All 20 requests succeeded',
    allSuccessful,
    `Successful responses: ${results.filter(r => r.status >= 200 && r.status < 300).length}/20`,
  );

  check(
    'All requests returned the same order ID',
    ids.length === 20 && uniqueIds.length === 1,
    `Unique order IDs: ${uniqueIds.length}`,
  );

  const keyRecord = await prisma.idempotencyKey.findUnique({
    where: {
      customerId_key: {
        customerId: results[0].body.customerId,
        key,
      },
    },
  });

  check(
    'Only one idempotency record exists',
    !!keyRecord,
  );

  orderId = uniqueIds[0];

  if (orderId) {
    const orderCount = await prisma.order.count({
      where: {
        id: orderId,
      },
    });

    check(
      'Only one order was created',
      orderCount === 1,
    );
  }

  if (!orderId) {
    throw new Error('Parallel test failed to create an order');
  }

  console.log(`\nCreated order: ${orderId}`);
}

// --------------------------------------------------
// TEST 2: ORDER EVENT HISTORY
// --------------------------------------------------

async function testEventHistory() {
  console.log('\n================================');
  console.log('TEST 2: ORDER EVENT HISTORY');
  console.log('================================');

  // Reproduce the currently demonstrated
  // PENDING_PAYMENT -> PLACED transition.
  const placedResponse = await api(
    `/orders/${orderId}/status`,
    CUSTOMER_TOKEN,
    {
      method: 'POST',
      body: JSON.stringify({
        status: 'PLACED',
      }),
    },
  );

  check(
    'Order transitioned to PLACED',
    placedResponse.ok,
    `HTTP ${placedResponse.status}`,
  );

  // Customer must NOT be allowed to accept
  // their own order.
  const unauthorizedResponse = await api(
    `/orders/${orderId}/status`,
    CUSTOMER_TOKEN,
    {
      method: 'POST',
      body: JSON.stringify({
        status: 'ACCEPTED',
      }),
    },
  );

  check(
    'Customer cannot accept an order',
    unauthorizedResponse.status === 403,
    `Expected 403, received ${unauthorizedResponse.status}`,
  );

  // Restaurant should be able to accept.
  const acceptedResponse = await api(
    `/orders/${orderId}/status`,
    RESTAURANT_TOKEN,
    {
      method: 'POST',
      body: JSON.stringify({
        status: 'ACCEPTED',
      }),
    },
  );

  check(
    'Restaurant can accept the order',
    acceptedResponse.ok,
    `HTTP ${acceptedResponse.status}`,
  );

  // Retrieve order and its events.
  const getResponse = await api(
    `/orders/${orderId}`,
    CUSTOMER_TOKEN,
  );

  const order = await getResponse.json();

  const events = order.events || [];

  const hasInitialEvent = events.some(
    (e) =>
      e.fromStatus === null &&
      e.toStatus === 'PENDING_PAYMENT',
  );

  const hasPlacedEvent = events.some(
    (e) =>
      e.fromStatus === 'PENDING_PAYMENT' &&
      e.toStatus === 'PLACED',
  );

  const hasAcceptedEvent = events.some(
    (e) =>
      e.fromStatus === 'PLACED' &&
      e.toStatus === 'ACCEPTED',
  );

  check('Initial event recorded', hasInitialEvent);
  check('PLACED event recorded', hasPlacedEvent);
  check('ACCEPTED event recorded', hasAcceptedEvent);

  console.log('\nEvent history:');

  events.forEach((event) => {
    console.log(
      `${event.fromStatus || 'NEW'} -> ${event.toStatus}`,
    );
  });
}

// --------------------------------------------------
// TEST 3: TRANSACTION ROLLBACK
// --------------------------------------------------

async function testTransactionRollback() {
  console.log('\n================================');
  console.log('TEST 3: TRANSACTION ROLLBACK');
  console.log('================================');

  // This test installs a temporary PostgreSQL trigger.
  // Use only on a disposable local test database.

  let triggerInstalled = false;

  try {
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION test_fail_ready_event()
      RETURNS TRIGGER AS $$
      BEGIN
        IF NEW."toStatus" = 'READY' THEN
          RAISE EXCEPTION 'Intentional test failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);

    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER test_fail_ready_event_trigger
      BEFORE INSERT ON order_events
      FOR EACH ROW
      EXECUTE FUNCTION test_fail_ready_event();
    `);

    triggerInstalled = true;

    const before = await prisma.order.findUnique({
      where: { id: orderId },
    });

    const eventsBefore = await prisma.orderEvent.count({
      where: { orderId },
    });

    console.log('Current status:', before.status);

    // Restaurant attempts ACCEPTED -> READY.
    // Order update should roll back if event insertion fails.
    const response = await api(
      `/orders/${orderId}/status`,
      RESTAURANT_TOKEN,
      {
        method: 'POST',
        body: JSON.stringify({
          status: 'READY',
        }),
      },
    );

    const after = await prisma.order.findUnique({
      where: { id: orderId },
    });

    const eventsAfter = await prisma.orderEvent.count({
      where: { orderId },
    });

    check(
      'API reports the forced database failure',
      response.status >= 400,
      `HTTP ${response.status}`,
    );

    check(
      'Order status rolled back',
      after.status === before.status,
      `${before.status} -> ${after.status}`,
    );

    check(
      'No partial event was inserted',
      eventsAfter === eventsBefore,
      `Events before: ${eventsBefore}, after: ${eventsAfter}`,
    );

  } finally {
    if (triggerInstalled) {
      await prisma.$executeRawUnsafe(`
        DROP TRIGGER IF EXISTS test_fail_ready_event_trigger
        ON order_events;
      `);
    }

    await prisma.$executeRawUnsafe(`
      DROP FUNCTION IF EXISTS test_fail_ready_event();
    `);

    console.log('\nTemporary database trigger removed.');
  }
}

// --------------------------------------------------
// TEST 4: ROLE-BASED AUTHORIZATION
// --------------------------------------------------

async function testRoleAuthorization() {
  console.log('\n================================');
  console.log('TEST 4: ROLE AUTHORIZATION');
  console.log('================================');

  // Customer attempts to accept an order.
  // This should be forbidden even if the
  // state transition itself is valid.

  const response = await api(
    `/orders/${orderId}/status`,
    CUSTOMER_TOKEN,
    {
      method: 'POST',
      body: JSON.stringify({
        status: 'ACCEPTED',
      }),
    },
  );

  check(
    'Customer cannot perform restaurant actions',
    response.status === 403,
    `Expected 403, received ${response.status}`,
  );

  // Restaurant attempts to mark order READY.
  const restaurantResponse = await api(
    `/orders/${orderId}/status`,
    RESTAURANT_TOKEN,
    {
      method: 'POST',
      body: JSON.stringify({
        status: 'READY',
      }),
    },
  );

  check(
    'Restaurant can perform restaurant actions',
    restaurantResponse.ok,
    `HTTP ${restaurantResponse.status}`,
  );
}

// --------------------------------------------------
// MAIN
// --------------------------------------------------

async function main() {
  console.log('\n================================');
  console.log('TOMATO PHASE 2 TEST SUITE');
  console.log('================================');

  if (
    !CUSTOMER_TOKEN ||
    !RESTAURANT_TOKEN ||
    !RESTAURANT_ID ||
    !PRODUCT_ID
  ) {
    throw new Error(
      'Set CUSTOMER_JWT, RESTAURANT_JWT, RESTAURANT_ID, and PRODUCT_ID in the project root .env file.',
    );
  }

  try {
    await testParallelIdempotency();
    await testEventHistory();
    await testTransactionRollback();
    await testRoleAuthorization();

  } catch (error) {
    failed++;
    console.error('\nTEST EXECUTION ERROR:', error.message);

  } finally {
    console.log('\n================================');
    console.log('FINAL TEST REPORT');
    console.log('================================');

    console.log(`PASSED: ${passed}`);
    console.log(`FAILED: ${failed}`);

    console.log(
      failed === 0
        ? '\nALL TESTS PASSED'
        : '\nSOME TESTS FAILED - CHECK LOGS',
    );

    await prisma.$disconnect();

    process.exitCode = failed === 0 ? 0 : 1;
  }
}

main();
