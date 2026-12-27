# Tomato Live

Tomato Live is a NestJS backend for a food delivery platform. It provides authentication, role-based access, order lifecycle management, payments, rider dispatch, tracking, evaluation, and an audit trail.

## Tech stack

- NestJS 12 and TypeScript
- PostgreSQL 17 with Prisma 7
- Redis 7 and BullMQ-ready infrastructure
- JWT authentication and Passport
- Vitest for unit and end-to-end tests
- Swagger at `/docs`
- Docker Compose for local PostgreSQL and Redis
- NestJS Observe for optional application telemetry

## Requirements

- Node.js 24 or newer
- pnpm (the repository is a pnpm workspace)
- Docker Desktop or another Docker Compose implementation

## Local setup

### 1. Start PostgreSQL and Redis

```powershell
docker compose up -d
```

This starts:

| Service | Connection | Docker container |
| --- | --- | --- |
| PostgreSQL | `localhost:5432` | `tomato-postgres` |
| Redis | `localhost:6380` (host) / `6379` (container) | `tomato-redis` |

PostgreSQL credentials from `docker-compose.yml`:

- Database: `tomato_live`
- User: `tomato`
- Password: `tomato_dev`

To stop the services:

```powershell
docker compose down
```

Add `-v` to remove the PostgreSQL and Redis volumes as well:

```powershell
docker compose down -v
```

### 2. Configure environment variables

Create `.env` in the project root:

```dotenv
DATABASE_URL="postgresql://tomato:tomato_dev@localhost:5432/tomato_live?schema=public"
REDIS_HOST="127.0.0.1"
REDIS_PORT=6380
JWT_SECRET="replace-with-a-long-random-secret"
PORT=3000

# Optional: used by prisma/seed.ts
ADMIN_EMAIL="admin@example.com"
ADMIN_PASSWORD="change-this-admin-password"

# Optional: NestJS Observe telemetry
OBSERVE_APP_KEY=""
OBSERVE_APP_SECRET=""
```

`DATABASE_URL` and `JWT_SECRET` are required for normal application startup. `ADMIN_EMAIL` and `ADMIN_PASSWORD` are only required when seeding the initial administrator.

Generate a JWT secret with one of the following, or use another secure secret generator:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### 3. Install dependencies

```powershell
corepack enable
pnpm install
```

If your environment does not provide Corepack, install pnpm globally or through your preferred package manager, then run `pnpm install`.

### 4. Apply database migrations

For a local development database:

```powershell
pnpm exec prisma migrate dev
```

To regenerate the Prisma client after a schema change:

```powershell
pnpm exec prisma generate
```

For an existing migrated database in another environment:

```powershell
pnpm exec prisma migrate deploy
```

### 5. Seed the admin account

```powershell
pnpm exec tsx prisma/seed.ts
```

The seed creates or updates the user identified by `ADMIN_EMAIL` with the `ADMIN` role and password from `ADMIN_PASSWORD`.

## Run the application

Development with file watching:

```powershell
pnpm start:dev
```

Normal development start:

```powershell
pnpm start
```

Production build and run:

```powershell
pnpm build
pnpm start:prod
```

Once running:

- API root: `http://localhost:3000/api`
- Swagger UI: `http://localhost:3000/docs`
- Health check: `http://localhost:3000/api/health`

Change `PORT` in `.env` to use another port.

## API overview

The application exposes prefixed routes under `/api`.

| Area | Routes | Purpose |
| --- | --- | --- |
| Health | `GET /api/health` | Basic service health response |
| Authentication | `/api/auth` | Registration, login, and admin account creation |
| Orders | `/api/orders` | Create orders, inspect orders, and update order status |

Most order and account operations require a bearer token:

```http
Authorization: Bearer <jwt-token>
```

The login endpoint returns the JWT used for protected routes. Swagger documents the available DTOs and can authorize requests with the bearer token.

## Development workflow

### Format and lint

```powershell
pnpm format
pnpm lint
```

Formatting writes changes into `src/**/*.ts` and `test/**/*.ts`. Linting checks source and test TypeScript without modifying it.

### Build

```powershell
pnpm build
```

The compiled application is written to `dist/`.

### Tests

Run unit tests:

```powershell
pnpm test
```

Watch unit tests:

```powershell
pnpm test:watch
```

Run end-to-end tests:

```powershell
pnpm test:e2e
```

Run coverage:

```powershell
pnpm test:cov
```

### Test the phase 2 flow

```powershell
pnpm test:phase2
```

This script requires `DATABASE_URL` and is intended as a focused integration check for the current phase of the order flow.

## Project structure

```text
src/
  auth/                 Registration, login, JWT strategy, and roles
  common/               Guards, decorators, filters, and shared DTOs
  dispatch/             Dispatch implementation
  eval/                 Evaluation and actor setup
  health/               Health endpoint
  infrastructure/
    database/           Prisma service and module
    queues/             Queue infrastructure
    redis/              Redis infrastructure
  jobs/                 Dispatch and offer timeout workers
  orders/               Order service, controller, DTOs, and state machine
  payments/             Payment domain
  restaurants/          Restaurant domain
  riders/               Rider domain
  support/              Shared support code
  tracking/             Location tracking domain
  users/                User domain
  main.ts               Application bootstrap
  app.module.ts         Root module and service wiring

prisma/
  schema.prisma         Database models and enums
  migrations/           Versioned database migrations
  seed.ts               Initial admin seed

test/                   End-to-end tests
```

TypeScript imports in source use `.js` extensions because this project uses ES modules. Keep relative imports in the existing NestJS style, for example `import { AppService } from './app.service.js'`.

## Database changes

1. Edit `prisma/schema.prisma`.
2. Create a migration:

   ```powershell
   pnpm exec prisma migrate dev --name describe_the_change
   ```

3. Inspect `prisma/migrations/` and confirm the generated SQL.
4. Run tests against the migrated local database.
5. In deployment, apply migrations with `pnpm exec prisma migrate deploy`.

Do not edit a migration file after it has been applied to shared environments unless the team has a deliberate migration repair process.

## Troubleshooting

### Port 5432 or 6380 is already in use

Stop the conflicting local service or change the host port mapping in `docker-compose.yml`. Update `DATABASE_URL` if PostgreSQL's host port changes, or `REDIS_PORT` if Redis's host port changes.

### `DATABASE_URL must be set`

Verify that `.env` exists in the project root and that `DATABASE_URL` is set. Restart the application after changing `.env`.

### Prisma cannot connect

Confirm the containers are running:

```powershell
docker compose ps
```

Then verify that the migration and application use the same database URL:

```powershell
pnpm exec prisma migrate status
```

### JWT authentication fails

Set a non-empty `JWT_SECRET` and restart the server. Tokens signed by one secret will not validate after the secret is changed.

### Reset local infrastructure

```powershell
docker compose down -v
docker compose up -d
pnpm exec prisma migrate dev
pnpm exec tsx prisma/seed.ts
```

This deletes all local PostgreSQL and Redis data.

## Observability

This project includes NestJS Observe integration. It is disabled until `OBSERVE_APP_KEY` and `OBSERVE_APP_SECRET` are set.

Link the project interactively:

```powershell
npx @nestjs/observe link
```

Approve the code printed by the command in the NestJS Observe browser flow. In production, set the key pair through the deployment environment instead of committing secrets.

## Bonus Features (Phase 8)

### 1. Rate Limiting

Global rate limiting is configured with `@nestjs/throttler` (`ThrottlerModule` + `ThrottlerGuard`):

- **Default global limit**: `2000` requests per `60` seconds (configurable via `THROTTLE_TTL_MS` and `THROTTLE_LIMIT`), high enough to pass the 300-order dispatch load test (`pnpm run test:dispatch:load`).
- **AI Support chat (`POST /api/support/chat`)**: tighter limit of `60` requests per `60` seconds.
- **Exempted routes**: `GET /api/health` and SSE `GET /api/orders/:id/track` use `@SkipThrottle()`.

To verify rate limiting, send rapid requests to `POST /api/support/chat` (over 60/min) or set `THROTTLE_LIMIT=5` in `.env` and observe `429 Too Many Requests` with `X-RateLimit-*` headers.

### 2. Order Batching & Stop Ordering

When dispatching a `READY` order, `BatchingService` scores nearby candidate riders:

- Riders with **1 active order** whose restaurant pickup is within `2.0 km` (`BATCH_MAX_PICKUP_KM`) and customer drop is within `3.0 km` (`BATCH_MAX_DROP_KM`) receive a priority bonus so they are favoured for batching.
- Multi-order stops are ordered greedily by nearest unlocked stop (enforcing `PICKUP` before `DROP`).

To see the ordered stops for a rider:

```powershell
curl.exe -H "Authorization: Bearer <RIDER_JWT>" "http://localhost:3000/api/riders/<RIDER_ID>/route"
```

### 3. Surge-Aware Assignment

`SurgeService` computes the local demand-to-supply ratio within `5 km` of the restaurant (`unassigned active orders / available riders`):

- `NORMAL` (`1.0x`), `MODERATE` (`1.25x` at ratio ≥ 1.0), `HIGH` (`1.5x` at ratio ≥ 2.0), `EXTREME` (`2.0x` at ratio ≥ 3.0).
- During surge (`multiplier > 1.0`), `DispatchWorker` widens its initial search radii (`[2, 5, 10, 20, 30]` km), scales the batching bonus by the surge multiplier, and favours riders with higher remaining capacity.

To inspect live surge status around coordinates:

```powershell
curl.exe "http://localhost:3000/api/dispatch/surge?lat=19.9975&lng=73.7898"
```
