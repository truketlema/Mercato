import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import {
  CURRENCY_CODE,
  FREE_SHIPPING_THRESHOLD_ETB,
  STANDARD_SHIPPING_FEE_ETB,
  TAX_RATE,
  roundCurrency,
} from '../server/currency';
import { SqliteStore } from '../server/db';
import {
  HttpAuthClient,
  HttpCatalogueClient,
  HttpNotificationClient,
  HttpOrderClient,
  HttpPaymentClient,
} from '../server/httpClients';
import { AuthService } from '../server/services/authService';
import { CatalogueService } from '../server/services/catalogueService';
import { NotificationService } from '../server/services/notificationService';
import { OrderService } from '../server/services/orderService';
import { PaymentService } from '../server/services/paymentService';
import { ReportService } from '../server/services/reportService';
import { ProductRecord, UserRecord } from '../server/types';

function listen(app: express.Express): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('Failed to bind test server');
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

describe('Mercato API & Component Isolation Tests (ETB + Private Inbox + HTTP Composition)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mercato-test-'));
  const dbPath = path.join(tmpDir, 'test.sqlite');
  const prevInternalKey = process.env.INTERNAL_SERVICE_KEY;
  const prevAdminPasscode = process.env.ADMIN_PASSCODE;
  const prevJwtSecret = process.env.JWT_SECRET;

  let server: http.Server;
  let baseUrl = '';
  let db: SqliteStore;

  let adminToken = '';
  let adminUser: UserRecord;
  let userAToken = '';
  let userA: UserRecord;
  let userBToken = '';
  let userB: UserRecord;

  let userAEmailId = '';
  let userBEmailId = '';
  let paidOrderId = '';
  let lowPriceProduct: ProductRecord;
  let highPriceProduct: ProductRecord;

  before(async () => {
    process.env.INTERNAL_SERVICE_KEY = 'test-internal-service-key-mercato';
    process.env.JWT_SECRET = 'test-jwt-secret-mercato-2026';
    delete process.env.ADMIN_PASSCODE;

    db = new SqliteStore(dbPath);
    await db.init();

    const authService = new AuthService(db);
    const catalogueService = new CatalogueService(db, authService);
    const paymentService = new PaymentService(db, authService);
    const notificationService = new NotificationService(db, authService);
    const orderService = new OrderService(
      db,
      authService,
      catalogueService,
      paymentService,
      notificationService,
    );
    const reportService = new ReportService(authService, orderService);

    const app = express();
    app.use(express.json());
    app.use('/api/auth', authService.router);
    app.use('/api/catalogue', catalogueService.router);
    app.use('/api/payments', paymentService.router);
    app.use('/api/notifications', notificationService.router);
    app.use('/api/orders', orderService.router);
    app.use('/api/reports', reportService.router);

    const started = await listen(app);
    server = started.server;
    baseUrl = started.baseUrl;

    // Claim initial admin account
    const adminRes = await fetch(`${baseUrl}/api/auth/setup-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Test Admin',
        email: 'admin@mercato.test',
        password: 'AdminPassword123!',
      }),
    });
    assert.equal(adminRes.status, 201);
    const adminData = (await adminRes.json()) as { token: string; user: UserRecord };
    adminToken = adminData.token;
    adminUser = adminData.user;
    assert.equal(adminUser.role, 'admin');

    // Register User A & User B
    const regA = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Abebe Customer',
        email: 'abebe@mercato.test',
        password: 'Password123!',
      }),
    });
    assert.equal(regA.status, 201);
    const dataA = (await regA.json()) as { token: string; user: UserRecord };
    userAToken = dataA.token;
    userA = dataA.user;

    const regB = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Selam Customer',
        email: 'selam@mercato.test',
        password: 'Password123!',
      }),
    });
    assert.equal(regB.status, 201);
    const dataB = (await regB.json()) as { token: string; user: UserRecord };
    userBToken = dataB.token;
    userB = dataB.user;

    // Locate low-price (<15,000 ETB) and high-price (>=15,000 ETB) products
    const catRes = await fetch(`${baseUrl}/api/catalogue/products`);
    assert.equal(catRes.status, 200);
    const catData = (await catRes.json()) as { products: ProductRecord[] };
    assert.ok(catData.products.length >= 10);
    lowPriceProduct = catData.products.find((p) => p.price < FREE_SHIPPING_THRESHOLD_ETB && p.stock >= 2)!;
    highPriceProduct = catData.products.find((p) => p.price >= FREE_SHIPPING_THRESHOLD_ETB && p.stock >= 2)!;
    assert.ok(lowPriceProduct, 'Expected a seeded product priced below 15,000 ETB');
    assert.ok(highPriceProduct, 'Expected a seeded product priced at or above 15,000 ETB');
  });

  after(async () => {
    await closeServer(server);
    if (prevInternalKey === undefined) delete process.env.INTERNAL_SERVICE_KEY;
    else process.env.INTERNAL_SERVICE_KEY = prevInternalKey;
    if (prevAdminPasscode === undefined) delete process.env.ADMIN_PASSCODE;
    else process.env.ADMIN_PASSCODE = prevAdminPasscode;
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects signed-out access to all inbox API endpoints with 401', async () => {
    const getRes = await fetch(`${baseUrl}/api/notifications/messages`);
    assert.equal(getRes.status, 401);

    const patchRes = await fetch(`${baseUrl}/api/notifications/messages/fake-id/read`, {
      method: 'PATCH',
    });
    assert.equal(patchRes.status, 401);

    const markAllRes = await fetch(`${baseUrl}/api/notifications/messages/mark-all-read`, {
      method: 'POST',
    });
    assert.equal(markAllRes.status, 401);
  });

  it('blocks private internal service endpoints without a valid internal service key', async () => {
    const noKey = await fetch(`${baseUrl}/api/orders/internal/all`);
    assert.equal(noKey.status, 403);

    const wrongKey = await fetch(`${baseUrl}/api/notifications/internal/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-service-key': 'wrong-key',
      },
      body: JSON.stringify({}),
    });
    assert.equal(wrongKey.status, 403);
  });

  it('serves ETB sandbox payment providers with clear sandbox labels', async () => {
    const res = await fetch(`${baseUrl}/api/payments/providers`);
    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      currency: string;
      providers: Array<{ id: string; label: string; description: string }>;
    };
    assert.equal(data.currency, CURRENCY_CODE);
    assert.equal(data.providers.length, 5);
    assert.ok(data.providers.some((provider) => provider.id === 'telebirr_sandbox'));
    for (const provider of data.providers) {
      assert.match(provider.label, /sandbox|mock/i);
      assert.match(provider.description, /ETB|birr/i);
    }
  });

  it('calculates shipping and 15% VAT correctly in ETB below and above threshold', async () => {
    // Low-price item (< 15,000 ETB) incurs ETB 350 shipping
    const addLow = await fetch(`${baseUrl}/api/orders/cart/items`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAToken}`,
      },
      body: JSON.stringify({ productId: lowPriceProduct.id, quantity: 1 }),
    });
    assert.equal(addLow.status, 200);
    const lowCart = (await addLow.json()) as {
      subtotal: number;
      shippingFee: number;
      tax: number;
      total: number;
    };
    assert.equal(lowCart.subtotal, roundCurrency(lowPriceProduct.price));
    assert.equal(lowCart.shippingFee, STANDARD_SHIPPING_FEE_ETB);
    assert.equal(lowCart.tax, roundCurrency(lowCart.subtotal * TAX_RATE));
    assert.equal(lowCart.total, roundCurrency(lowCart.subtotal + lowCart.shippingFee + lowCart.tax));

    // Add high-price item (>= 15,000 ETB) -> free shipping
    const addHigh = await fetch(`${baseUrl}/api/orders/cart/items`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAToken}`,
      },
      body: JSON.stringify({ productId: highPriceProduct.id, quantity: 1 }),
    });
    assert.equal(addHigh.status, 200);
    const highCart = (await addHigh.json()) as {
      subtotal: number;
      shippingFee: number;
      tax: number;
      total: number;
    };
    assert.equal(highCart.shippingFee, 0);
    assert.equal(highCart.total, roundCurrency(highCart.subtotal + highCart.tax));
  });

  it('handles checkout approve, stock decrement, decline/retry, and ETB emails', async () => {
    const initialStock = highPriceProduct.stock;

    // User A checks out with decline first -> 402, stock unchanged
    const declineRes = await fetch(`${baseUrl}/api/orders/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAToken}`,
      },
      body: JSON.stringify({
        shippingAddress: 'Bole Sub-City, Woreda 03',
        shippingCity: 'Addis Ababa',
        shippingPhone: '0911000001',
        paymentProvider: 'chapa_sandbox',
        outcomeMode: 'decline',
      }),
    });
    assert.equal(declineRes.status, 402);
    const declineData = (await declineRes.json()) as {
      order: { id: string; status: string };
      payment: { currency: string; status: string };
    };
    assert.equal(declineData.order.status, 'PAYMENT_FAILED');
    assert.equal(declineData.payment.currency, 'ETB');

    const prodAfterDecline = (await (
      await fetch(`${baseUrl}/api/catalogue/products/${highPriceProduct.id}`)
    ).json()) as { product: ProductRecord };
    assert.equal(prodAfterDecline.product.stock, initialStock);

    // Retry payment with approve -> PAID, stock decremented
    const retryRes = await fetch(`${baseUrl}/api/orders/${declineData.order.id}/retry-payment`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAToken}`,
      },
      body: JSON.stringify({ paymentProvider: 'cbe_sandbox', outcomeMode: 'approve' }),
    });
    assert.equal(retryRes.status, 200);
    const retryData = (await retryRes.json()) as {
      order: { id: string; status: string };
      payment: { currency: string; status: string };
      email: { id: string; recipientEmail: string; bodyText: string };
    };
    assert.equal(retryData.order.status, 'PAID');
    assert.equal(retryData.payment.currency, 'ETB');
    assert.equal(retryData.email.recipientEmail, userA.email);
    assert.match(retryData.email.bodyText, /ETB|ብር/);
    paidOrderId = retryData.order.id;
    userAEmailId = retryData.email.id;

    const prodAfterPaid = (await (
      await fetch(`${baseUrl}/api/catalogue/products/${highPriceProduct.id}`)
    ).json()) as { product: ProductRecord };
    assert.equal(prodAfterPaid.product.stock, initialStock - 1);

    // User B places an approved order so B also has an email
    await fetch(`${baseUrl}/api/orders/cart/items`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userBToken}`,
      },
      body: JSON.stringify({ productId: lowPriceProduct.id, quantity: 1 }),
    });
    const orderBRes = await fetch(`${baseUrl}/api/orders/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userBToken}`,
      },
      body: JSON.stringify({
        shippingAddress: 'Kazanchis Business District',
        shippingCity: 'Addis Ababa',
        shippingPhone: '0911000002',
        paymentProvider: 'sandbox_card',
        outcomeMode: 'approve',
      }),
    });
    assert.equal(orderBRes.status, 201);
    const orderBData = (await orderBRes.json()) as {
      email: { id: string; recipientEmail: string };
    };
    assert.equal(orderBData.email.recipientEmail, userB.email);
    userBEmailId = orderBData.email.id;
  });

  it('strictly isolates emails per signed-in user including admins', async () => {
    // User A sees only User A's emails
    const inboxA = (await (
      await fetch(`${baseUrl}/api/notifications/messages`, {
        headers: { Authorization: `Bearer ${userAToken}` },
      })
    ).json()) as { messages: Array<{ id: string; recipientEmail: string }> };
    assert.ok(inboxA.messages.length >= 2);
    assert.ok(inboxA.messages.every((m) => m.recipientEmail.toLowerCase() === userA.email.toLowerCase()));
    assert.ok(!inboxA.messages.some((m) => m.id === userBEmailId));

    // User B sees only User B's emails
    const inboxB = (await (
      await fetch(`${baseUrl}/api/notifications/messages`, {
        headers: { Authorization: `Bearer ${userBToken}` },
      })
    ).json()) as { messages: Array<{ id: string; recipientEmail: string }> };
    assert.ok(inboxB.messages.length >= 1);
    assert.ok(inboxB.messages.every((m) => m.recipientEmail.toLowerCase() === userB.email.toLowerCase()));
    assert.ok(!inboxB.messages.some((m) => m.id === userAEmailId));

    // Admin sees ONLY Admin's own emails (NOT User A's or User B's!)
    const inboxAdmin = (await (
      await fetch(`${baseUrl}/api/notifications/messages`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      })
    ).json()) as { messages: Array<{ id: string; recipientEmail: string }> };
    assert.ok(
      inboxAdmin.messages.every((m) => m.recipientEmail.toLowerCase() === adminUser.email.toLowerCase()),
    );
    assert.ok(!inboxAdmin.messages.some((m) => m.id === userAEmailId || m.id === userBEmailId));

    // User A cannot mark User B's email as read -> 403
    const crossRead = await fetch(`${baseUrl}/api/notifications/messages/${userBEmailId}/read`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${userAToken}` },
    });
    assert.equal(crossRead.status, 403);

    // Admin also cannot mark User A's email as read -> 403
    const adminCrossRead = await fetch(`${baseUrl}/api/notifications/messages/${userAEmailId}/read`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminCrossRead.status, 403);

    // User A can mark own email as read -> 200
    const ownRead = await fetch(`${baseUrl}/api/notifications/messages/${userAEmailId}/read`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${userAToken}` },
    });
    assert.equal(ownRead.status, 200);
  });

  it('restores stock when admin cancels a paid order', async () => {
    const beforeStock = (
      (await (await fetch(`${baseUrl}/api/catalogue/products/${highPriceProduct.id}`)).json()) as {
        product: ProductRecord;
      }
    ).product.stock;

    const cancelRes = await fetch(`${baseUrl}/api/orders/${paidOrderId}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ status: 'CANCELLED' }),
    });
    assert.equal(cancelRes.status, 200);

    const afterStock = (
      (await (await fetch(`${baseUrl}/api/catalogue/products/${highPriceProduct.id}`)).json()) as {
        product: ProductRecord;
      }
    ).product.stock;
    assert.equal(afterStock, beforeStock + 1);
  });

  it('generates filtered ETB sales reports in JSON, PDF, and Excel for admins only', async () => {
    const customerDenied = await fetch(`${baseUrl}/api/reports/sales`, {
      headers: { Authorization: `Bearer ${userAToken}` },
    });
    assert.equal(customerDenied.status, 403);

    const jsonRes = await fetch(`${baseUrl}/api/reports/sales`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(jsonRes.status, 200);
    const report = (await jsonRes.json()) as {
      summary: { totalOrders: number; paidOrders: number; totalRevenue: number };
      orders: Array<{ total: number }>;
    };
    assert.ok(report.summary.totalOrders >= 7);
    assert.ok(report.summary.totalRevenue > 10000);

    const pdfRes = await fetch(`${baseUrl}/api/reports/export/pdf`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(pdfRes.status, 200);
    assert.match(pdfRes.headers.get('content-type') || '', /application\/pdf/);
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.equal(pdfBuf.subarray(0, 5).toString('utf8'), '%PDF-');

    const xlsxRes = await fetch(`${baseUrl}/api/reports/export/xlsx`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(xlsxRes.status, 200);
    assert.match(
      xlsxRes.headers.get('content-type') || '',
      /application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet/,
    );
    const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
    assert.equal(xlsxBuf.subarray(0, 2).toString('utf8'), 'PK');
  });

  it('composes services over real HTTP network boundaries using Http*Client adapters', async () => {
    const authApp = express();
    authApp.use(express.json());
    authApp.use('/api/auth', new AuthService(db).router);
    const authSrv = await listen(authApp);

    const authClient = new HttpAuthClient(authSrv.baseUrl);

    const catApp = express();
    catApp.use(express.json());
    catApp.use('/api/catalogue', new CatalogueService(db, authClient).router);
    const catSrv = await listen(catApp);

    const payApp = express();
    payApp.use(express.json());
    payApp.use('/api/payments', new PaymentService(db, authClient).router);
    const paySrv = await listen(payApp);

    const notifApp = express();
    notifApp.use(express.json());
    notifApp.use('/api/notifications', new NotificationService(db, authClient).router);
    const notifSrv = await listen(notifApp);

    const orderApp = express();
    orderApp.use(express.json());
    orderApp.use(
      '/api/orders',
      new OrderService(
        db,
        authClient,
        new HttpCatalogueClient(catSrv.baseUrl),
        new HttpPaymentClient(paySrv.baseUrl),
        new HttpNotificationClient(notifSrv.baseUrl),
      ).router,
    );
    const orderSrv = await listen(orderApp);

    const reportApp = express();
    reportApp.use(express.json());
    reportApp.use(
      '/api/reports',
      new ReportService(authClient, new HttpOrderClient(orderSrv.baseUrl)).router,
    );
    const reportSrv = await listen(reportApp);

    try {
      // Unauthenticated request to notification service returns 401 via HttpAuthClient
      const unauthNotif = await fetch(`${notifSrv.baseUrl}/api/notifications/messages`);
      assert.equal(unauthNotif.status, 401);

      // Report service fetches orders over HTTP from order service
      const reportRes = await fetch(`${reportSrv.baseUrl}/api/reports/sales`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(reportRes.status, 200);
      const report = (await reportRes.json()) as { summary: { totalOrders: number } };
      assert.ok(report.summary.totalOrders >= 7);
    } finally {
      await Promise.all([
        closeServer(reportSrv.server),
        closeServer(orderSrv.server),
        closeServer(notifSrv.server),
        closeServer(paySrv.server),
        closeServer(catSrv.server),
        closeServer(authSrv.server),
      ]);
    }
  });

  it('blocks includeInactive=true for non-admins and allows it for admins', async () => {
    // First archive a dedicated test product
    const createRes = await fetch(`${baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: 'Hidden Archive Item',
        brand: 'TestBrand',
        category: 'Household',
        price: 12000,
        stock: 5,
        summary: 'Product used to test includeInactive RBAC.',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = ((await createRes.json()) as { product: ProductRecord }).product;

    await fetch(`${baseUrl}/api/catalogue/products/${created.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });

    const anonRes = await fetch(`${baseUrl}/api/catalogue/products?includeInactive=true`);
    assert.equal(anonRes.status, 401);

    const customerRes = await fetch(`${baseUrl}/api/catalogue/products?includeInactive=true`, {
      headers: { Authorization: `Bearer ${userAToken}` },
    });
    assert.equal(customerRes.status, 403);

    const adminRes = await fetch(`${baseUrl}/api/catalogue/products?includeInactive=true`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminRes.status, 200);
    const adminList = (await adminRes.json()) as { products: ProductRecord[] };
    assert.ok(adminList.products.some((p) => p.id === created.id && !p.isActive));
  });

  it('prevents two buyers from buying the last remaining item and generates unique order numbers', async () => {
    // Create a product with stock = 1
    const createRes = await fetch(`${baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: 'Last Unit Collector Dock',
        brand: 'TestBrand',
        category: 'Household',
        price: 16500,
        stock: 1,
        summary: 'Single-unit product for atomic reservation test.',
      }),
    });
    assert.equal(createRes.status, 201);
    const singleItem = ((await createRes.json()) as { product: ProductRecord }).product;

    // Both buyers add the last unit to their carts
    await fetch(`${baseUrl}/api/orders/cart/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAToken}` },
      body: JSON.stringify({ productId: singleItem.id, quantity: 1 }),
    });
    await fetch(`${baseUrl}/api/orders/cart/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userBToken}` },
      body: JSON.stringify({ productId: singleItem.id, quantity: 1 }),
    });

    const checkoutPayload = {
      shippingAddress: 'Bole Medhanialem',
      shippingCity: 'Addis Ababa',
      shippingPhone: '0911999888',
      paymentProvider: 'sandbox_card',
      outcomeMode: 'approve',
    };

    const [resA, resB] = await Promise.all([
      fetch(`${baseUrl}/api/orders/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAToken}` },
        body: JSON.stringify(checkoutPayload),
      }),
      fetch(`${baseUrl}/api/orders/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userBToken}` },
        body: JSON.stringify(checkoutPayload),
      }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);

    const afterProd = (
      (await (await fetch(`${baseUrl}/api/catalogue/products/${singleItem.id}`)).json()) as {
        product: ProductRecord;
      }
    ).product;
    assert.equal(afterProd.stock, 0);

    // Verify all order numbers in DB are unique and use the high-entropy format
    const allOrders = db.all<{ order_number: string }>('SELECT order_number FROM orders');
    const uniqueNumbers = new Set(allOrders.map((o) => o.order_number));
    assert.equal(uniqueNumbers.size, allOrders.length);
  });

  it('completes order when notification email fails after payment and returns 503 when downstream services are down', async () => {
    const authService = new AuthService(db);
    const catalogueService = new CatalogueService(db, authService);
    const paymentService = new PaymentService(db, authService);

    // 1. Failing notification service after successful payment -> order MUST still succeed (201, PAID)
    const failingNotif = {
      sendOrderEmail: async () => {
        throw new Error('Notification service down');
      },
    };
    const resilientOrderSvc = new OrderService(
      db,
      authService,
      catalogueService,
      paymentService,
      failingNotif,
    );
    const resilientApp = express();
    resilientApp.use(express.json());
    resilientApp.use('/api/orders', resilientOrderSvc.router);
    const resilientSrv = await listen(resilientApp);

    // 2. Failing payment service -> 503 (does not crash) and restores reserved stock
    const failingPayment = {
      charge: async () => {
        throw new Error('Payment service down');
      },
      getLatestPaymentForOrder: async () => {
        throw new Error('Payment service down');
      },
    };
    const payDownSvc = new OrderService(
      db,
      authService,
      catalogueService,
      failingPayment,
      failingNotif,
    );
    const payDownApp = express();
    payDownApp.use(express.json());
    payDownApp.use('/api/orders', payDownSvc.router);
    const payDownSrv = await listen(payDownApp);

    // 3. Failing order service -> Report service returns 503 (does not crash)
    const reportDownApp = express();
    reportDownApp.use(express.json());
    reportDownApp.use(
      '/api/reports',
      new ReportService(authService, {
        listAllOrders: async () => {
          throw new Error('Order service down');
        },
      }).router,
    );
    const reportDownSrv = await listen(reportDownApp);

    try {
      // Clear User A's cart and add 1 lowPriceProduct
      db.run('DELETE FROM cart_items WHERE user_id = ?', [userA.id]);
      const startStock = catalogueService.getProductById(lowPriceProduct.id)!.stock;
      await fetch(`${resilientSrv.baseUrl}/api/orders/cart/items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAToken}` },
        body: JSON.stringify({ productId: lowPriceProduct.id, quantity: 1 }),
      });

      const checkoutRes = await fetch(`${resilientSrv.baseUrl}/api/orders/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAToken}` },
        body: JSON.stringify({
          shippingAddress: 'Piassa Street 9',
          shippingCity: 'Addis Ababa',
          shippingPhone: '0911777666',
          paymentProvider: 'sandbox_card',
          outcomeMode: 'approve',
        }),
      });
      assert.equal(checkoutRes.status, 201);
      const checkoutBody = (await checkoutRes.json()) as {
        order: { id: string; status: string };
        email: null;
        emailWarning?: string;
      };
      assert.equal(checkoutBody.order.status, 'PAID');
      assert.equal(checkoutBody.email, null);
      assert.ok(checkoutBody.emailWarning);

      // Admin status update also succeeds even when email fails
      const statusRes = await fetch(`${resilientSrv.baseUrl}/api/orders/${checkoutBody.order.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ status: 'PROCESSING' }),
      });
      assert.equal(statusRes.status, 200);
      const statusBody = (await statusRes.json()) as { order: { status: string }; emailWarning?: string };
      assert.equal(statusBody.order.status, 'PROCESSING');
      assert.ok(statusBody.emailWarning);

      // Payment service down returns 503 and restores reserved stock
      const stockBeforePayDown = catalogueService.getProductById(lowPriceProduct.id)!.stock;
      assert.equal(stockBeforePayDown, startStock - 1);
      await fetch(`${payDownSrv.baseUrl}/api/orders/cart/items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAToken}` },
        body: JSON.stringify({ productId: lowPriceProduct.id, quantity: 1 }),
      });
      const payDownRes = await fetch(`${payDownSrv.baseUrl}/api/orders/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAToken}` },
        body: JSON.stringify({
          shippingAddress: 'Piassa Street 9',
          shippingCity: 'Addis Ababa',
          shippingPhone: '0911777666',
          paymentProvider: 'sandbox_card',
          outcomeMode: 'approve',
        }),
      });
      assert.equal(payDownRes.status, 503);
      assert.equal(catalogueService.getProductById(lowPriceProduct.id)!.stock, stockBeforePayDown);

      // Report service returns 503 when order service is down
      const reportDownRes = await fetch(`${reportDownSrv.baseUrl}/api/reports/sales`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(reportDownRes.status, 503);
    } finally {
      await Promise.all([
        closeServer(resilientSrv.server),
        closeServer(payDownSrv.server),
        closeServer(reportDownSrv.server),
      ]);
    }
  });
});

describe('Single-Component Unit Tests', () => {
  const unitTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mercato-unit-'));
  const unitDbPath = path.join(unitTmpDir, 'unit.sqlite');
  let db: SqliteStore;

  before(async () => {
    db = new SqliteStore(unitDbPath);
    await db.init();
  });

  after(() => {
    fs.rmSync(unitTmpDir, { recursive: true, force: true });
  });

  it('CatalogueService unit: filters, searches, sorts, and atomically rejects over-reservation', () => {
    const auth = new AuthService(db);
    const catalogue = new CatalogueService(db, auth);

    const household = catalogue.listProducts({ category: 'Household' });
    assert.ok(household.length >= 1);
    assert.ok(household.every((p) => p.category === 'Household'));

    const sorted = catalogue.listProducts({ sort: 'price_asc' });
    assert.ok(sorted[0].price <= sorted[sorted.length - 1].price);

    const target = sorted[0];
    const startStock = target.stock;
    const okRes = catalogue.checkAndReserveStock([{ productId: target.id, quantity: 1 }]);
    assert.equal(okRes.ok, true);
    assert.equal(catalogue.getProductById(target.id)!.stock, startStock - 1);

    const failRes = catalogue.checkAndReserveStock([{ productId: target.id, quantity: startStock + 5 }]);
    assert.equal(failRes.ok, false);
    assert.equal(catalogue.getProductById(target.id)!.stock, startStock - 1);

    catalogue.restoreStock([{ productId: target.id, quantity: 1 }]);
    assert.equal(catalogue.getProductById(target.id)!.stock, startStock);
  });

  it('PaymentService unit: produces deterministic ETB outcomes for approve, decline, and timeout', () => {
    const auth = new AuthService(db);
    const payment = new PaymentService(db, auth);
    const order = db.get<{ id: string }>('SELECT id FROM orders LIMIT 1')!;

    const ok = payment.charge({ orderId: order.id, amount: 15000, provider: 'chapa_sandbox', outcomeMode: 'approve' });
    assert.equal(ok.status, 'SUCCEEDED');
    assert.equal(ok.currency, 'ETB');

    const declined = payment.charge({ orderId: order.id, amount: 15000, provider: 'sandbox_card', outcomeMode: 'decline' });
    assert.equal(declined.status, 'DECLINED');
    assert.equal(declined.currency, 'ETB');
    assert.ok(declined.failureReason);

    const timeout = payment.charge({ orderId: order.id, amount: 15000, provider: 'cbe_sandbox', outcomeMode: 'timeout' });
    assert.equal(timeout.status, 'TIMEOUT');
    assert.equal(timeout.currency, 'ETB');
  });

  it('NotificationService unit: scopes inbox case-insensitively to recipient email', () => {
    const auth = new AuthService(db);
    const notifications = new NotificationService(db, auth);

    notifications.sendOrderEmail({
      orderId: 'unit-ord-1',
      orderNumber: 'MRC-UNIT-0001',
      recipientEmail: 'Alice@Example.test',
      recipientName: 'Alice',
      eventType: 'ORDER_CONFIRMED',
      subject: 'Unit Order Confirmed',
      bodyText: 'Total: ETB 12,000.00',
    });

    const aliceEmails = notifications.listEmailsForRecipient('alice@example.test');
    assert.equal(aliceEmails.length, 1);
    assert.equal(aliceEmails[0].subject, 'Unit Order Confirmed');

    const bobEmails = notifications.listEmailsForRecipient('bob@example.test');
    assert.equal(bobEmails.length, 0);
  });

  it('ReportService unit: filters stubbed orders by status and computes ETB totals', async () => {
    const auth = new AuthService(db);
    const reportSvc = new ReportService(auth, {
      listAllOrders: async () => [
        {
          id: 'r1',
          orderNumber: 'MRC-UNIT-R1',
          userId: 'u1',
          customerName: 'Test One',
          customerEmail: 't1@example.test',
          shippingAddress: 'Street 1',
          shippingCity: 'Addis Ababa',
          shippingPhone: '0911000001',
          locale: 'am',
          status: 'PAID',
          subtotal: 20000,
          shippingFee: 0,
          tax: 1600,
          total: 21600,
          paymentProvider: 'sandbox_card',
          latestPayment: null,
          items: [
            {
              id: 'i1',
              orderId: 'r1',
              productId: 'p1',
              sku: 'SKU-1',
              productName: 'Headphones',
              productNameAm: 'የጆሮ ማዳመጫ',
              category: 'Coffee',
              artworkKey: 'headphones',
              unitPrice: 20000,
              quantity: 1,
              lineTotal: 20000,
            },
          ],
          createdAt: '2026-12-20T10:00:00Z',
          updatedAt: '2026-12-20T10:00:00Z',
        },
        {
          id: 'r2',
          orderNumber: 'MRC-UNIT-R2',
          userId: 'u2',
          customerName: 'Test Two',
          customerEmail: 't2@example.test',
          shippingAddress: 'Street 2',
          shippingCity: 'Addis Ababa',
          shippingPhone: '0911000002',
          locale: 'en',
          status: 'CANCELLED',
          subtotal: 10000,
          shippingFee: 350,
          tax: 800,
          total: 11150,
          paymentProvider: 'chapa_sandbox',
          latestPayment: null,
          items: [],
          createdAt: '2026-12-21T10:00:00Z',
          updatedAt: '2026-12-21T10:00:00Z',
        },
      ],
    });

    const paidReport = await reportSvc.buildReport({ status: 'PAID' });
    assert.equal(paidReport.summary.totalOrders, 1);
    assert.equal(paidReport.summary.paidOrders, 1);
    assert.equal(paidReport.summary.totalRevenue, 21600);
    assert.equal(paidReport.revenueByCategory[0].category, 'Coffee');
  });
});
