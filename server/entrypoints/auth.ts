import 'dotenv/config';
import { SqliteStore } from '../db';
import { buildOpenApiSpec } from '../openapi';
import { AuthService } from '../services/authService';
import { createServiceApp, startServiceApp } from './shared';

async function main() {
  const db = new SqliteStore();
  await db.init();

  const authService = new AuthService(db);
  const app = createServiceApp('auth-service');
  app.get('/api/openapi.json', (_req, res) => {
    res.json(buildOpenApiSpec());
  });
  app.use('/api/auth', authService.router);

  startServiceApp(app, 'auth-service', 8001);
}

main().catch((err) => {
  console.error('[auth-service] failed to start:', err);
  process.exit(1);
});
