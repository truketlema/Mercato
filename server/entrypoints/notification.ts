import 'dotenv/config';
import { SqliteStore } from '../db';
import { HttpAuthClient } from '../httpClients';
import { NotificationService } from '../services/notificationService';
import { createServiceApp, requireEnvUrl, startServiceApp } from './shared';

async function main() {
  const db = new SqliteStore();
  await db.init();

  const authClient = new HttpAuthClient(requireEnvUrl('AUTH_SERVICE_URL', 'http://auth:8001'));
  const notificationService = new NotificationService(db, authClient);

  const app = createServiceApp('notification-service');
  app.use('/api/notifications', notificationService.router);

  startServiceApp(app, 'notification-service', 8005);
}

main().catch((err) => {
  console.error('[notification-service] failed to start:', err);
  process.exit(1);
});
