import express, { Express } from 'express';

export function createServiceApp(serviceName: string): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: serviceName });
  });

  return app;
}

export function requireEnvUrl(name: string, fallback: string): string {
  const value = process.env[name]?.trim();
  return (value || fallback).replace(/\/+$/, '');
}

export function startServiceApp(app: Express, serviceName: string, defaultPort: number): void {
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: `${serviceName}: API endpoint not found.` });
  });

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      console.error(`[${serviceName}] unhandled route error:`, err);
      if (!res.headersSent) {
        res.status(500).json({ error: `${serviceName}: Internal server error.` });
      }
    },
  );

  const port = Number(process.env.PORT || defaultPort);
  app.listen(port, '0.0.0.0', () => {
    console.log(`[${serviceName}] listening on port ${port}`);
  });
}
