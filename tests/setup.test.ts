import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import express from 'express';
import { AuthService } from '../server/services/authService';
import { CatalogueService } from '../server/services/catalogueService';
import { NotificationService } from '../server/services/notificationService';
import { OrderService } from '../server/services/orderService';
import { PaymentService } from '../server/services/paymentService';
import { ReportService } from '../server/services/reportService';
import { SqliteStore } from '../server/db';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuthenticatedRequest, IAuthService } from '../server/services/authService';
import { UserRecord } from '../server/types';

describe('Mercato initial project setup', () => {
  it('wires all six backend component stubs', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mercato-setup-'));
    const db = new SqliteStore(path.join(tmpDir, 'setup.sqlite'));
    await db.init();

    const auth = new AuthService(db);
    const catalogue = new CatalogueService(db, auth);
    const payment = new PaymentService(db, auth);
    const notification = new NotificationService(db, auth);
    const order = new OrderService(db, auth, catalogue, payment, notification);
    const report = new ReportService(auth, order);

    assert.equal(typeof auth.router, 'function');
    assert.equal(typeof catalogue.router, 'function');
    assert.equal(typeof payment.router, 'function');
    assert.equal(typeof notification.router, 'function');
    assert.equal(typeof order.router, 'function');
    assert.equal(typeof report.router, 'function');
  });

  it('stores order emails in a private inbox and supports read actions', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mercato-notifications-'));
    const previousKey = process.env.INTERNAL_SERVICE_KEY;
    process.env.INTERNAL_SERVICE_KEY = 'test-notification-key';
    const db = new SqliteStore(path.join(tmpDir, 'notifications.sqlite'));
    await db.init();

    const auth: Pick<IAuthService, 'requireAuth' | 'requireAdmin'> = {
      requireAuth: (req: AuthenticatedRequest, res, next) => {
        const email = req.header('x-test-user');
        if (!email) {
          res.status(401).json({ error: 'Authentication required.' });
          return;
        }
        req.user = {
          id: email,
          email,
          fullName: email,
          role: 'customer',
          createdAt: new Date().toISOString(),
        } satisfies UserRecord;
        next();
      },
      requireAdmin: (_req, res) => res.status(403).json({ error: 'Admin access required.' }),
    };
    const service = new NotificationService(db, auth);
    const firstEmail = service.sendOrderEmail({
      orderId: 'order-1',
      orderNumber: 'MKT-1001',
      recipientEmail: 'Alice@example.com',
      recipientName: 'Alice',
      eventType: 'ORDER_CONFIRMED',
      subject: 'Order MKT-1001 confirmed',
      bodyText: 'Your order is confirmed.',
    });
    service.sendOrderEmail({
      orderId: 'order-2',
      orderNumber: 'MKT-1002',
      recipientEmail: 'bob@example.com',
      recipientName: 'Bob',
      eventType: 'ORDER_SHIPPED',
      subject: 'Order MKT-1002 shipped',
      bodyText: 'Your order shipped.',
    });

    const app = express();
    app.use(express.json());
    app.use('/api/notifications', service.router);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const baseUrl = `http://127.0.0.1:${address.port}/api/notifications`;

    try {
      const unauthenticated = await fetch(`${baseUrl}/messages`);
      assert.equal(unauthenticated.status, 401);

      const inboxResponse = await fetch(`${baseUrl}/messages`, {
        headers: { 'x-test-user': 'alice@example.com' },
      });
      assert.equal(inboxResponse.status, 200);
      const inbox = (await inboxResponse.json()) as {
        messages: Array<{ id: string; recipientEmail: string }>;
        unreadCount: number;
      };
      assert.equal(inbox.messages.length, 1);
      assert.equal(inbox.messages[0].recipientEmail, 'alice@example.com');
      assert.equal(inbox.unreadCount, 1);

      const forbiddenRead = await fetch(`${baseUrl}/messages/${firstEmail.id}/read`, {
        method: 'PATCH',
        headers: { 'x-test-user': 'bob@example.com' },
      });
      assert.equal(forbiddenRead.status, 403);

      const markRead = await fetch(`${baseUrl}/messages/${firstEmail.id}/read`, {
        method: 'PATCH',
        headers: { 'x-test-user': 'alice@example.com' },
      });
      assert.equal(markRead.status, 200);

      const markAllRead = await fetch(`${baseUrl}/messages/mark-all-read`, {
        method: 'POST',
        headers: { 'x-test-user': 'bob@example.com' },
      });
      assert.equal(markAllRead.status, 200);

      const internalDenied = await fetch(`${baseUrl}/internal/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: 'order-3' }),
      });
      assert.equal(internalDenied.status, 403);

      const internalSend = await fetch(`${baseUrl}/internal/send`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-service-key': 'test-notification-key',
        },
        body: JSON.stringify({
          orderId: 'order-3',
          orderNumber: 'MKT-1003',
          recipientEmail: 'alice@example.com',
          subject: 'Order MKT-1003 confirmed',
          bodyText: 'Your order is confirmed.',
        }),
      });
      assert.equal(internalSend.status, 201);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      if (previousKey === undefined) delete process.env.INTERNAL_SERVICE_KEY;
      else process.env.INTERNAL_SERVICE_KEY = previousKey;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
