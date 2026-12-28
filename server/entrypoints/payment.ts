import 'dotenv/config';
import { SqliteStore } from '../db';
import { HttpAuthClient } from '../httpClients';
import { PaymentService } from '../services/paymentService';
import { createServiceApp, requireEnvUrl, startServiceApp } from './shared';

async function main() {
  const db = new SqliteStore();
  await db.init();

  const authClient = new HttpAuthClient(requireEnvUrl('AUTH_SERVICE_URL', 'http://auth:8001'));
  const paymentService = new PaymentService(db, authClient);

  const app = createServiceApp('payment-service');
  app.use('/api/payments', paymentService.router);

  startServiceApp(app, 'payment-service', 8004);
}

main().catch((err) => {
  console.error('[payment-service] failed to start:', err);
  process.exit(1);
});
