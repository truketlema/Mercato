import crypto from 'crypto';
import { NextFunction, Request, Response } from 'express';

const FALLBACK_KEY = crypto.randomBytes(24).toString('hex');

export function getInternalServiceKey(): string {
  return process.env.INTERNAL_SERVICE_KEY?.trim() || FALLBACK_KEY;
}

export function requireInternalKey(req: Request, res: Response, next: NextFunction): void {
  const expected = getInternalServiceKey();
  const received = String(req.headers['x-internal-service-key'] ?? '');
  if (!received || received.length !== expected.length) {
    res.status(403).json({ error: 'Internal service authentication required.' });
    return;
  }
  const ok = crypto.timingSafeEqual(Buffer.from(received), Buffer.from(expected));
  if (!ok) {
    res.status(403).json({ error: 'Invalid internal service key.' });
    return;
  }
  next();
}
