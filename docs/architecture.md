# Mercato E-Commerce Platform — Component Architecture

Course: **SWEG5107 — Software Component Design**
Project: **P2 — E-Commerce Platform**

This document is the initial architecture baseline. Each component owner should update the provided and required interfaces for their component in the same pull request that implements it.

## 1. Components

| Component | Responsibility | Owner |
| --- | --- | --- |
| Web App | Storefront, cart, checkout UI, inbox UI, admin console, Nginx gateway | Truket |
| Auth Service | Registration, login, JWT, customer/admin roles | Rediet |
| Catalogue Service | Products, search, filters, stock | Yadiel |
| Order Service | Cart, checkout orchestration, order lifecycle | Ruhama |
| Payment Adapter | Sandbox ETB payment providers | Truket |
| Notification Service | Per-user order email inbox | Salim |
| Report Service | Filtered sales reports with PDF and Excel export | Ruhama |

## 2. Composition and integration

- Hierarchical composition at the edge: the Web App / Nginx gateway fronts all backend APIs.
- Sequential orchestration in checkout: Catalogue → Order → Payment → Notification.
- Adapter composition in Payment: interchangeable sandbox providers behind one interface.
- Integration pattern: direct synchronous HTTP calls between containers, with `x-internal-service-key` on private routes.

## 3. UML component diagram

Add the team Visio / UML ball-and-socket diagram here as `docs/uml-component-diagram.svg` (or exported image) after the interface contracts are agreed.

## 4. Interface contract

The OpenAPI 3.1 baseline is stored at [`openapi-3.1.json`](./openapi-3.1.json). Each owner extends the paths for their component.

## 5. Reuse evaluation

Reuse evaluation must be written against the Chapter 5 criteria and added before submission. Candidate reused libraries already present in setup: Express, sql.js, React, Nginx, PDFKit, and ExcelJS.
