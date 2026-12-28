import 'dotenv/config';
import { SqliteStore } from '../db';
import { HttpAuthClient } from '../httpClients';
import { CatalogueService } from '../services/catalogueService';
import { createServiceApp, requireEnvUrl, startServiceApp } from './shared';

async function main() {
  const db = new SqliteStore();
  await db.init();

  const authClient = new HttpAuthClient(requireEnvUrl('AUTH_SERVICE_URL', 'http://auth:8001'));
  const catalogueService = new CatalogueService(db, authClient);

  const app = createServiceApp('catalogue-service');
  app.use('/api/catalogue', catalogueService.router);

  startServiceApp(app, 'catalogue-service', 8002);
}

main().catch((err) => {
  console.error('[catalogue-service] failed to start:', err);
  process.exit(1);
});
