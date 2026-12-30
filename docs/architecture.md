# Mercato E-Commerce Platform — Component Architecture

Course: **SWEG5107 — Software Component Design (Addis Ababa Science and Technology University, 5th Year Software Engineering)**
Project: **P2 — E-Commerce Platform**
Currency: **Ethiopian Birr (ETB)** with **15% VAT** (mock/sandbox payments only; no real money or real personal data)
Language: **Amharic by default**, with an English switch. Catalogue, checkout, inbox emails, and reports follow the shop locale.

## 1. UML Component Diagram

See [`uml-component-diagram.svg`](./uml-component-diagram.svg) for the ball-and-socket notation diagram covering all 7 components, HTTP service boundaries, Nginx gateway, and shared SQLite volume.

## 2. Components & Provided / Required Interfaces

| Component | Port | Container | Responsibility | Provided Interface (Ball) | Required Interface (Socket) | Composition Style |
| --- | --- | --- | --- | --- | --- | --- |
| **Web App (Nginx + React SPA)** | 3000 | `mercato-web` | Customer storefront, cart, sandbox checkout, order tracking, private per-user email inbox, admin panel, and reverse proxy to backend containers | Browser SPA routes, `/api/*` gateway routing | `IAuthService`, `ICatalogueService`, `IOrderService`, `IPaymentService`, `INotificationService`, `IReportService` | Hierarchical Shell & API Gateway |
| **Auth Service** | 8001 | `mercato-auth` | Registration, login, per-user salted `scrypt` password hashing, HS256 JWT tokens, one-time admin claim, RBAC guards | `IAuthService`, `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/setup-admin` | `SqliteStore` | Shared Cross-Cutting Component |
| **Catalogue Service** | 8002 | `mercato-catalogue` | Product search, category & ETB price filtering, atomic stock reservation/restoration (`WHERE stock >= ?` inside a SQLite transaction), admin CRUD (`includeInactive=true` restricted to admins) | `ICatalogueService`, `GET/POST/PATCH/DELETE /api/catalogue/products`, private `/internal/stock/*` | `IAuthService` (RBAC), `SqliteStore` | Independent Domain Component |
| **Order Service** | 8003 | `mercato-order` | Server-side cart, ETB checkout orchestration (free shipping at ETB 15,000; standard ETB 350; VAT 15%), globally unique order numbers, order lifecycle state machine, payment retry, graceful downstream error handling | `IOrderService`, `/api/orders/cart*`, `POST /api/orders/checkout`, `POST /api/orders/:id/retry-payment`, `PATCH /api/orders/:id/status`, private `/internal/all` | `IAuthService`, `ICatalogueService`, `IPaymentService`, `INotificationService` | Sequential Orchestrator (`Catalogue → Order → Payment → Notification`) |
| **Payment Adapter** | 8004 | `mercato-payment` | Sandbox/mock ETB payment gateway supporting `sandbox_card`, `chapa_sandbox`, `cbe_sandbox`, `telebirr_sandbox`, and `stripe_test` with deterministic `approve`, `decline`, and `timeout` outcomes | `IPaymentService`, `GET /api/payments/providers`, `GET /api/payments/ledger`, private `/internal/charge` | `IAuthService` (ledger), `SqliteStore` | Adapter Pattern (interchangeable mock gateways) |
| **Notification Service** | 8005 | `mercato-notification` | Order confirmation, payment failure, processing, shipping, delivery, and cancellation emails stored privately inside the app | `INotificationService`, `GET /api/notifications/messages` (caller-scoped), `PATCH /api/notifications/messages/:id/read`, `POST /api/notifications/messages/mark-all-read`, private `/internal/send` | `IAuthService`, `SqliteStore` | Synchronous Best-Effort Service (direct HTTP call; failures do not fail paid orders) |
| **Report Service** | 8006 | `mercato-report` | Filtered ETB sales analytics, KPI aggregation, binary PDF (`pdfkit`) and multi-sheet Excel (`exceljs`) exports | `IReportService`, `GET /api/reports/sales`, `GET /api/reports/export/pdf`, `GET /api/reports/export/xlsx` | `IAuthService` (Admin RBAC), `IOrderService` | Read-Only Analytical Consumer |

## 3. Composition Style, Integration Pattern & Deployment Modes

- **Composition style:**
  - **Hierarchical** at the edge (`mercato-web` Nginx + React SPA composes all backend APIs behind one entry point).
  - **Sequential orchestration** inside `OrderService` (`Catalogue → Order → Payment → Notification` during checkout).
  - **Adapter / additive** inside `PaymentService` (four interchangeable mock ETB payment providers behind one interface).
- **Integration pattern:** **Direct synchronous request/response calls** (not an event bus, message queue, or pub/sub broker such as RabbitMQ or Kafka).
  - In single-process mode (`tsx server.ts`), components call each other directly through TypeScript interface references wired in `server.ts`.
  - In Docker Compose mode (`docker compose up --build`), each component runs in its own container behind Nginx (`mercato-web` on port `3000`) and calls peer services directly over the internal Docker bridge network using `fetch` HTTP clients (`server/httpClients.ts`) with a 5-second timeout and `x-internal-service-key`. Private `/internal/*` routes are blocked from external access by Nginx.
  - Because calls are direct, every async route catches downstream failures and returns `503 Service Unavailable` instead of crashing. Email delivery (`NotificationService`) is called directly as a best-effort step: if it fails after payment succeeds, the error is logged and the order still completes with an `emailWarning` field.

## 4. Shared SQLite Volume Limitation (Important for Viva / Presentation)

In Docker Compose mode, the backend containers share a single mounted SQLite volume (`/data/mercato.sqlite`) using `sql.js` (WebAssembly SQLite). To prevent `"database is locked"` errors and lost writes across containers:

1. Every write acquires an advisory lockfile (`mercato.sqlite.lock`) with bounded backoff and stale-lock recovery.
2. Each read/write checks file `mtimeMs`/`size` and reloads the database if another container updated it.
3. Writes are persisted atomically via temporary file + `renameSync`.
4. Stock reservation uses an explicit SQLite transaction (`UPDATE products SET stock = stock - ? WHERE id = ? AND is_active = 1 AND stock >= ?`) and verifies `rowsModified === 1` so two buyers cannot buy the last item.

**Known limitation:** File-locked SQLite across multiple containers works well for a low-concurrency academic demo, **not** for high-concurrency production traffic or multi-host clusters. In production, each service should own its own database or connect to a networked RDBMS such as PostgreSQL.

## 5. Email Inbox Privacy & Access Control

- No separate public SMTP/Mailpit web UI is exposed.
- Every endpoint in `/api/notifications/messages*` requires a valid JWT (`401 Unauthorized` when signed out).
- The server filters strictly by `LOWER(recipient_email) = LOWER(req.user.email)` so **every signed-in user — including admins — sees only emails sent to their own address**.
- Attempting to mark another user's message as read returns `403 Forbidden`.
- Listing inactive products (`GET /api/catalogue/products?includeInactive=true`) requires an admin JWT (`401` if signed out, `403` if customer).

## 6. Reuse Evaluation

| Library / Component | Why Reused | Alternative Considered |
| --- | --- | --- |
| `express` | Lightweight, mature REST framework for both monolith and per-service entrypoints | Fastify, NestJS |
| `sql.js` | Zero-native-compilation SQLite engine runnable anywhere Node runs, with parameterized queries | `better-sqlite3`, PostgreSQL |
| `pdfkit` | Programmatic binary PDF generation without headless Chromium overhead | Puppeteer, ReportLab |
| `exceljs` | Multi-sheet `.xlsx` generation with column formatting and styled headers | SheetJS (`xlsx`), `openpyxl` |
| `nginx:alpine` | Battle-tested reverse proxy routing SPA + per-service `/api/*` and blocking `/internal/*` | Traefik, Caddy |
| `react` + `tailwindcss` | Fast, component-based storefront UI with cohesive tokens and accessible focus states | Jinja2 + Bootstrap |

## 7. Interface Contract

The machine-readable OpenAPI 3.1 contract is stored at [`openapi-3.1.json`](./openapi-3.1.json) and served dynamically at `GET /api/openapi.json`.
