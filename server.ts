import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { SqliteStore } from './server/db';
import { localizedError } from './server/locale';
import { buildOpenApiSpec } from './server/openapi';
import { AuthService } from './server/services/authService';
import { CatalogueService } from './server/services/catalogueService';
import { NotificationService } from './server/services/notificationService';
import { OrderService } from './server/services/orderService';
import { PaymentService } from './server/services/paymentService';
import { ReportService } from './server/services/reportService';

async function bootstrap() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  // Composition Root: initialize shared SQLite persistence & wire independent components
  const db = new SqliteStore();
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

  // Mount component routers behind clear API boundaries
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      components: [
        'auth-service',
        'catalogue-service',
        'order-service',
        'payment-service',
        'notification-service',
        'report-service',
      ],
    });
  });
  app.get('/api/openapi.json', (_req, res) => {
    res.json(buildOpenApiSpec());
  });

  app.use('/api/auth', authService.router);
  app.use('/api/catalogue', catalogueService.router);
  app.use('/api/payments', paymentService.router);
  app.use('/api/notifications', notificationService.router);
  app.use('/api/orders', orderService.router);
  app.use('/api/reports', reportService.router);

  app.use('/api', (req, res) => {
    res.status(404).json({ error: localizedError(req, 'API endpoint not found.', 'የኤፒአይ መንገዱ አልተገኘም።') });
  });

  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      console.error('Unhandled API error:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: localizedError(req, 'Internal server error.', 'የውስጥ አገልጋይ ስህተት ተፈጥሯል።') });
      }
    },
  );

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.use((req, res) => {
        if (req.method === 'GET') {
          res.sendFile(path.join(distDir, 'index.html'));
        } else {
          res.status(404).json({ error: 'Not found' });
        }
      });
    }
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`Mercato server listening on http://localhost:${port}`);
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start Mercato server:', err);
  process.exit(1);
});
