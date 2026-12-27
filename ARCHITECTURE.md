# Tomato Live — Architecture

## 1. High-Level Overview

Tomato Live is a modular NestJS backend backed by **PostgreSQL (Prisma 7)**, **Redis**, and **BullMQ**.

```
HTTP / SSE Clients
  │
  ├──► AuthModule (JWT + Role Guards: CUSTOMER, RESTAURANT, RIDER, ADMIN)
  ├──► OrdersModule (Idempotent creation, CAS state machine, OrderEvent audit)
  ├──► PaymentsModule (HMAC-SHA256 webhook verification + idempotent WebhookEvent)
  ├──► RidersModule (5s GPS pings -> Redis GEO + Hash + ZSET)
  ├──► DispatchModule + BullMQ Workers (Async dispatch, 30s offer expiry, batching, surge)
  ├──► TrackingModule (Shared Redis PSUBSCRIBE + SSE stream + Haversine ETA)
  └──► SupportModule (Deterministic delay classifier + backend tools + Groq explanation)
```

---

## 2. Source-of-Truth Boundaries

- **PostgreSQL** owns all durable business state: users, orders, line items, `OrderEvent` audit history, `Payment` & `WebhookEvent`, `RiderOffer`, and `Assignment`.
- **Redis** owns ephemeral high-frequency data and pub/sub:
  - `riders:locations` (Geo set for `GEOSEARCH` nearest-rider queries)
  - `riders:last_seen` (Sorted set of Unix timestamps; riders silent > 60s are treated as offline)
  - `rider:<id>:state` (Hash with `lat`, `lng`, `load`, `capacity`, TTL 120s)
  - `tracking:<orderId>` (Pub/Sub channels for live order & location updates)
  - BullMQ queues (`dispatch`, `offer-expiry`, `rider-cleanup`)

---

## 3. Concurrency & Double-Assignment Prevention

1. **Order State Machine (`OrdersService.updateStatus`)**:
   - Uses a PostgreSQL transaction with compare-and-swap (`updateMany` with `where: { id, status: currentStatus }`) and records an `OrderEvent` atomically.
   - Enqueues a `dispatch` job to BullMQ only after the transaction commits (`READY`).

2. **Offer Creation & Acceptance (`DispatchService.createOffer` / `acceptOffer`)**:
   - Acquires row-level `SELECT ... FOR UPDATE` locks on `orders`, `riders`, and `rider_offers` inside a single PostgreSQL transaction.
   - Verifies the order is still `READY` with no `ACTIVE` assignment, the offer is `PENDING` and unexpired (`expiresAt > now`), and `activeAssignments + pendingOffers <= rider.capacity`.
   - Updates the offer (`status = 'ACCEPTED'`), creates the `Assignment` (`status = 'ACTIVE'`), and moves the order to `ACCEPTED` atomically.
   - If a rider accepts after the 30-second timeout, the `OfferExpiryWorker` or `expiresAt` check rejects it with `409 Conflict` (`Offer has expired` / `Offer is no longer pending`).

---

## 4. High-Frequency Rider Location Writes

- `POST /api/riders/:id/location` executes a single **Redis pipeline** (`GEOADD`, `ZADD`, `HSET`, `EXPIRE`) without writing GPS pings to PostgreSQL.
- `RiderCleanupWorker` periodically removes stale riders (`last_seen < now - 60s`) atomically using a Redis Lua script.
- After updating Redis, `TrackingLocationService` queries only active assignments (`ACCEPTED`, `PICKED_UP`) for that rider, recalculates ETA, and publishes `location_update` to `tracking:<orderId>`.

---

## 5. Real-Time Tracking & ETA (`TrackingModule`)

- **Shared Redis Subscriber (`TrackingGateway`)**: Maintains **one** `ioredis` `PSUBSCRIBE tracking:*` connection per API process and multiplexes events to per-order RxJS `Subject`s.
- **SSE Endpoint (`GET /api/orders/:id/track`)**: Supports both `Authorization: Bearer <JWT>` and `?access_token=<JWT>` (for browser `EventSource`). Verifies customer ownership before subscribing, sends `snapshot` first, flushes buffered live events, and emits `heartbeat` every 15 seconds.
- **ETA (`EtaService`)**: Uses Haversine distance × `1.3` road multiplier at `20 km/h`:
  - Before pickup: `max(remainingPrepMinutes, riderToRestaurant) + restaurantToCustomer`
  - After pickup: `riderToCustomer`

---

## 6. Grounded AI Support (`SupportModule`)

- `POST /api/support/ask` (and `POST /api/support/chat`) authenticates the customer via JWT (`req.user.sub`), executes ownership-checked backend tools (`listMyOrders`, `getOrderTimeline`, `getDispatchAttempts`, `getEta`, plus Redis `riderLastSeen`), and classifies delays deterministically (`PAYMENT_PENDING`, `RESTAURANT_SLOW`, `NO_RIDER`, `OFFER_TIMEOUTS`, `RIDER_OFFLINE`, `RIDER_EN_ROUTE`, `NOT_LATE`).
- Groq (`openai/gpt-oss-20b`) only formats the verified `facts` into a concise customer response, falling back to deterministic templates if the LLM is unavailable.

---

## 7. Bonus Features (Phase 8)

- **Rate Limiting**: Global `@nestjs/throttler` guard (`2000 req / 60s`, safe for the 300-order load test), `60 req / 60s` on AI support, and `@SkipThrottle()` on health and SSE tracking.
- **Order Batching & Stop Ordering (`BatchingService`)**: Favours riders with 1 active order whose pickup (`<= 2 km`) and drop (`<= 3 km`) are close, and orders stops (`PICKUP` before `DROP`) via nearest unlocked stop (`GET /api/riders/:id/route`).
- **Surge-Aware Assignment (`SurgeService`)**: Computes local demand/supply ratio within `5 km` (`GET /api/dispatch/surge`), widens search radii (`[2, 5, 10, 20, 30]` km), and scales batching priority during surge.
