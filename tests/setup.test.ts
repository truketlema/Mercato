import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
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
});
