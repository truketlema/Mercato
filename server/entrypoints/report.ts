import 'dotenv/config';
import { HttpAuthClient, HttpOrderClient } from '../httpClients';
import { ReportService } from '../services/reportService';
import { createServiceApp, requireEnvUrl, startServiceApp } from './shared';

async function main() {
  const authClient = new HttpAuthClient(requireEnvUrl('AUTH_SERVICE_URL', 'http://auth:8001'));
  const orderClient = new HttpOrderClient(requireEnvUrl('ORDER_SERVICE_URL', 'http://order:8003'));

  const reportService = new ReportService(authClient, orderClient);

  const app = createServiceApp('report-service');
  app.use('/api/reports', reportService.router);

  startServiceApp(app, 'report-service', 8006);
}

main().catch((err) => {
  console.error('[report-service] failed to start:', err);
  process.exit(1);
});
