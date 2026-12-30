import crypto from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { localizedError } from './locale';

const FALLBACK_KEY = crypto.randomBytes(24).toString('hex');

export function getInternalServiceKey(): string {
  return process.env.INTERNAL_SERVICE_KEY?.trim() || FALLBACK_KEY;
}

export function requireInternalKey(req: Request, res: Response, next: NextFunction): void {
  const expected = getInternalServiceKey();
  const received = String(req.headers['x-internal-service-key'] ?? '');
  if (!received || received.length !== expected.length) {
    res.status(403).json({
      error: localizedError(req, 'Internal service authentication required.', 'የውስጥ አገልግሎት ማረጋገጫ ያስፈልጋል።'),
    });
    return;
  }
  const ok = crypto.timingSafeEqual(Buffer.from(received), Buffer.from(expected));
  if (!ok) {
    res.status(403).json({
      error: localizedError(req, 'Invalid internal service key.', 'የውስጥ አገልግሎት ቁልፉ ልክ አይደለም።'),
    });
    return;
  }
  next();
}
