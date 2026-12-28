# Mercato — Component-Based E-Commerce Platform (SWEG5107 · P2)

Mercato is a component-based online shop for **Addis Ababa Science and Technology University (AASTU)** — **Software Component Design (SWEG5107), Project P2: E-Commerce Platform**.

This repository currently contains the **initial project setup**: shared tooling, Docker packaging, CI, and component stubs. Each member implements their owned component on a feature branch and merges through a reviewed pull request.

All prices and sandbox payments use **Ethiopian Birr (ETB)**. No real money or real personal data is used.

## Team and component ownership

| Member | Owned component(s) |
| --- | --- |
| Rediet | Auth Service |
| Yadiel | Catalogue Service |
| Salim | Notification Service |
| Truket | Web App and Payment Adapter |
| Ruhama | Order Service and Report Service |

Each member owns at least one component, contributes code from their own GitHub account, and documents that component's provided and required interfaces.

## Components

| Service | Container | Port | Owner |
| --- | --- | --- | --- |
| `web` | `mercato-web` | `3000` (published) | Truket |
| `auth` | `mercato-auth` | `8001` | Rediet |
| `catalogue` | `mercato-catalogue` | `8002` | Yadiel |
| `order` | `mercato-order` | `8003` | Ruhama |
| `payment` | `mercato-payment` | `8004` | Truket |
| `notification` | `mercato-notification` | `8005` | Salim |
| `report` | `mercato-report` | `8006` | Ruhama |

## Clone and local setup

```bash
git clone https://github.com/truketlema/Mercato.git
cd Mercato
cp .env.example .env
npm install
```

Run the composition root in development:

```bash
npm run dev
```

If port `3000` is already in use:

```bash
PORT=3002 npm run dev
```

Run tests and type checks:

```bash
npm test
npm run lint
```

## Docker Compose

```bash
cp .env.example .env
docker compose up --build
```

Only the `web` gateway should publish a host port. Private `/api/*/internal` routes are blocked by Nginx.

## Git workflow

1. Keep `main` as the shared baseline.
2. Create one feature branch per component, for example `feature/auth-service`.
3. Commit from the member who owns that component.
4. Open a pull request and request review from another member.
5. Merge only after review. GitHub Actions runs lint, tests, build, and Docker image builds.

## Current setup status

The files under `server/services/` and `src/` are **stubs**. Replace a stub only in the pull request for the member who owns that component.

Architecture notes and the OpenAPI contract live in [`docs/`](docs/).
