import { NextFunction, Request, Response, Router } from 'express';
import { SqliteStore } from '../db';
import { UserRecord } from '../types';

export interface AuthenticatedRequest extends Request {
  user?: UserRecord;
}

export interface IAuthService {
  router: Router;
  verifyToken(token: string): UserRecord | null;
  requireAuth: (req: AuthenticatedRequest, res: Response, next: NextFunction) => void;
  requireAdmin: (req: AuthenticatedRequest, res: Response, next: NextFunction) => void;
}

export class AuthService implements IAuthService {
  readonly router: Router;

  constructor(_db: SqliteStore) {
    this.router = Router();
    this.router.use((_req, res) => {
      res.status(501).json({ error: 'Auth component is not implemented yet.' });
    });
  }

  verifyToken(_token: string): UserRecord | null {
    return null;
  }

  requireAuth = (_req: AuthenticatedRequest, res: Response, _next: NextFunction): void => {
    res.status(501).json({ error: 'Auth component is not implemented yet.' });
  };

  requireAdmin = (_req: AuthenticatedRequest, res: Response, _next: NextFunction): void => {
    res.status(501).json({ error: 'Auth component is not implemented yet.' });
  };
}
