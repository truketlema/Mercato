# Mercato — Component-Based E-Commerce Platform (SWEG5107 · P2)

Merkato (መርካቶ) is a component-based Addis Ababa market shop built for **Addis Ababa Science and Technology University (AASTU)** — **Software Component Design (SWEG5107), Project P2: E-Commerce Platform**.

The storefront defaults to **Amharic**, with an English switch. The catalogue uses Ethiopian goods and bilingual product fields. All prices, orders, reports (JSON, PDF, Excel), and email notifications use **Ethiopian Birr (ETB)** and **15% VAT**, with **sandbox/mock payment providers only** (no real money or real personal data).

## Live

- Storefront (Vercel): [https://mercato1.vercel.app/](https://mercato1.vercel.app/)
- Full shop and API (Render): [https://mercato-92yj.onrender.com/](https://mercato-92yj.onrender.com/)

## Architecture & Documentation

The architecture overview, UML component diagram, and OpenAPI 3.1 contract live in `/docs/` (not inside the storefront website):

- [`docs/architecture.md`](docs/architecture.md) — 7 components, provided & required interfaces, composition, reuse evaluation, inbox privacy, and SQLite shared-volume limitation
- [`docs/uml-component-diagram.svg`](docs/uml-component-diagram.svg) — UML ball-and-socket component diagram
- [`docs/openapi-3.1.json`](docs/openapi-3.1.json) — OpenAPI 3.1 REST contract (also served live at `GET /api/openapi.json`)

## Components & Containers

| Service | Container Image | Port (internal) | Responsibility |
| --- | --- | --- | --- |
| `web` | `mercato-web` (`docker/Dockerfile.web`) | `3000` (published) | Nginx serving the React SPA and proxying `/api/*` while blocking `/api/*/internal` |
| `auth` | `mercato-auth` (`docker/Dockerfile.auth`) | `8001` | Registration, sign-in, JWT verification, customer/admin roles, OpenAPI spec |
| `catalogue` | `mercato-catalogue` (`docker/Dockerfile.catalogue`) | `8002` | Product catalogue, search/filters, stock reservation, admin CRUD |
| `order` | `mercato-order` (`docker/Dockerfile.order`) | `8003` | Shopping cart, checkout orchestration, order lifecycle & status tracking |
| `payment` | `mercato-payment` (`docker/Dockerfile.payment`) | `8004` | Sandbox ETB payment adapter (`sandbox_card`, `chapa_sandbox`, `cbe_sandbox`, `telebirr_sandbox`, `stripe_test`) |
| `notification` | `mercato-notification` (`docker/Dockerfile.notification`) | `8005` | Authenticated per-user order email inbox (every signed-in user sees only their own emails) |
| `report` | `mercato-report` (`docker/Dockerfile.report`) | `8006` | Filtered sales report with PDF and Excel (`.xlsx`) exports (stateless HTTP client) |

In Docker Compose, services communicate over the internal Docker bridge network (`mercato_net`) using HTTP and a shared `x-internal-service-key` header. Only the `web` Nginx gateway exposes port `3000` to the host.

## Option 1: Run with Docker Compose (Recommended)

### Prerequisites
- Docker Engine / Docker Desktop with Compose v2 (`docker compose`)

### Setup & Start

1. Copy `.env.example` to `.env` (optional for local demo; required for custom secrets):
   ```bash
   cp .env.example .env
   ```
   Optionally uncomment and set `JWT_SECRET`, `INTERNAL_SERVICE_KEY`, and `ADMIN_PASSCODE`.
   Leave `ADMIN_PASSCODE` empty to use the one-time **Claim Admin Account** form in the Sign In modal on first launch.

2. Build and start all 7 containers:
   ```bash
   docker compose up --build
   ```

3. Open the app in your browser:
   - Storefront: `http://localhost:3000`
   - Gateway health check: `http://localhost:3000/api/health`
   - OpenAPI spec: `http://localhost:3000/api/openapi.json`

4. Stop the system:
   ```bash
   docker compose down
   ```
   (Add `-v` only if you want to wipe the `mercato_data` SQLite volume.)

### What You Should See When Starting with Docker
- Docker builds 7 images (`mercato-auth`, `mercato-catalogue`, `mercato-payment`, `mercato-notification`, `mercato-order`, `mercato-report`, `mercato-web`).
- Services start in dependency order: `auth` becomes healthy first, then `catalogue`/`payment`/`notification`, then `order`, then `report`, then `web`.
- Each service logs `[<service-name>] listening on port <port>`.
- `GET http://localhost:3000/api/health` returns `{"status":"ok","gateway":"nginx",...}`.
- `GET http://localhost:3000/api/notifications/messages` without a Bearer token returns `401`.
- `GET http://localhost:3000/api/catalogue/internal/stock/check` returns `403` (blocked by Nginx).

## Option 2: Run Locally Without Docker

Requires Node.js 20+.

```bash
npm install
npm run dev
```

This runs `tsx server.ts`, mounting all 6 component routers in-process alongside the Vite dev server on `http://localhost:3000`.

For a production single-process build:
```bash
npm run build
npm start
```

## Option 3: Host the full shop on Render

Vercel can publish the storefront only. Render runs the Node server, so both the pages and `/api/*` work on one public URL.

This uses the single-process app (`npm start`), not Docker Compose. The 7 Compose services stay the local/component deploy.

1. Push this repository to GitHub (`main` includes `render.yaml`).
2. In the [Render Dashboard](https://dashboard.render.com/), click **New > Blueprint**.
3. Connect `truketlema/Mercato` and deploy the Blueprint.
4. Open the live Render shop: [https://mercato-92yj.onrender.com/](https://mercato-92yj.onrender.com/).

The Blueprint builds with `npm ci --include=dev && npm run build` and starts with `npm start`. It sets `NODE_ENV=production` and generates `JWT_SECRET` and `INTERNAL_SERVICE_KEY`.

On the free plan the service sleeps after 15 minutes idle, and SQLite data is lost when the service restarts. That is enough for a class demo. Attach a paid persistent disk and set `SQLITE_PATH` to a file on that disk if accounts and orders must survive restarts.

## Option 4: Publish the storefront on Vercel

Vercel serves the React `dist` files only. `vercel.json` rewrites `/api/*` to the live Render shop at `https://mercato-92yj.onrender.com`, so the storefront can keep calling same-origin `/api/...`.

1. Deploy the Render service first (Option 3) and confirm `https://mercato-92yj.onrender.com/api/health` returns `ok`.
2. In the [Vercel Dashboard](https://vercel.com/new), import `truketlema/Mercato`.
3. Leave the project defaults from `vercel.json` (Vite, `npm install`, `npx vite build`, output `dist`) and deploy.
4. Open the live Vercel storefront: [https://mercato1.vercel.app/](https://mercato1.vercel.app/).

No environment variables are required on Vercel. The Render service must stay awake during the demo; a sleeping free instance makes the first API call slow or fail until it wakes.

## Automated Tests

Run unit & integration tests (uses a temporary SQLite database):
```bash
npm test
```

## Email Inbox Privacy

- Signed-out visitors cannot open the inbox or access any `/api/notifications/*` endpoint (`401 Unauthorized`).
- Every signed-in user (**customer or admin**) can open the in-app **Email Inbox**.
- The server strictly filters emails by the signed-in user's own email address (`LOWER(recipient_email) = LOWER(?)`). Even admins cannot view another user's emails.

## Sandbox Payment Providers (ETB)

All payments run in mock/sandbox mode in **Ethiopian Birr (ETB)** — no real money is ever charged:
- `sandbox_card` — Merkato Card (Sandbox ETB)
- `chapa_sandbox` — Chapa (Sandbox ETB)
- `cbe_sandbox` — CBE Birr (Sandbox ETB)
- `telebirr_sandbox` — Telebirr (Sandbox ETB)
- `stripe_test` — Stripe Test Mode (Sandbox ETB)

## Shared SQLite Volume Limitation (Important for Viva)

In Docker Compose, the 5 data-bearing services share a single `mercato.sqlite` file on the named volume `mercato_data`. Because `sql.js` runs in memory and persists snapshots to disk, `server/db.ts` uses an advisory lockfile (`mercato.sqlite.lock`), file-change reloads (`mtimeMs`/`size`), and atomic temp-file renames to avoid `"database is locked"` / lost-write collisions during low-concurrency demos.

**Limitation:** This approach is suitable for academic demonstrations, **not** high-concurrency production workloads. In production, replace the shared SQLite file with PostgreSQL (or a separate database per microservice with event-driven synchronization).
