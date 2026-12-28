import 'dotenv/config';
import { SqliteStore } from '../db';
import {
  HttpAuthClient,
  HttpCatalogueClient,
  HttpNotificationClient,
  HttpPaymentClient,
} from '../httpClients';
import { OrderService } from '../services/orderService';
import { createServiceApp, requireEnvUrl, startServiceApp } from './shared';

async function main() {
  const db = new SqliteStore();
  await db.init();

  const authClient = new HttpAuthClient(requireEnvUrl('AUTH_SERVICE_URL', 'http://auth:8001'));
  const catalogueClient = new HttpCatalogueClient(
    requireEnvUrl('CATALOGUE_SERVICE_URL', 'http://catalogue:8002'),
  );
  const paymentClient = new HttpPaymentClient(
    requireEnvUrl('PAYMENT_SERVICE_URL', 'http://payment:8004'),
  );
  const notificationClient = new HttpNotificationClient(
    requireEnvUrl('NOTIFICATION_SERVICE_URL', 'http://notification:8005'),
  );

  const orderService = new OrderService(
    db,
    authClient,
    catalogueClient,
    paymentClient,
    notificationClient,
  );

  const app = createServiceApp('order-service');
  app.use('/api/orders', orderService.router);

  startServiceApp(app, 'order-service', 8003);
}

main().catch((err) => {
  console.error('[order-service] failed to start:', err);
  process.exit(1);
});
