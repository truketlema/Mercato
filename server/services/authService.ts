import { NextFunction, Request, Response, Router } from 'express';
import { SqliteStore } from '../db';
import { localizedError } from '../locale';
import { UserRecord, UserRole } from '../types';

export interface AuthenticatedRequest extends Request {
  user?: UserRecord;
}

export interface UserRow {
  id: string;
  email: string;
  full_name: string;
  password_hash: string;
  role: UserRole;
  created_at: string;
}

export interface AuthTokenPayload {
  sub: string;
  email: string;
  fullName: string;
  role: UserRole;
  iat: number;
  exp: number;
}

export interface RegisterUserInput {
  fullName: string;
  email: string;
  password: string;
}

export interface AuthCredentialsInput {
  email: string;
  password: string;
}

export interface AuthBootstrapStatus {
  adminClaimed: boolean;
  envPasscodeConfigured: boolean;
  requiresAdminSetup: boolean;
}

export interface AuthSessionResponse {
  user: UserRecord;
  token: string;
}

export interface IAuthService {
  router: Router;
  verifyToken(token: string): UserRecord | null;
  requireAuth: (req: AuthenticatedRequest, res: Response, next: NextFunction) => void;
  requireAdmin: (req: AuthenticatedRequest, res: Response, next: NextFunction) => void;
}

export const PASSWORD_MIN_LENGTH = 6;
export const ADMIN_PASSWORD_MIN_LENGTH = 8;
export const TOKEN_TTL_SECONDS = 60 * 60 * 24;
export const DEFAULT_ADMIN_EMAIL = 'admin@mercato.local';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return EMAIL_PATTERN.test(normalizeEmail(email));
}

export function toUserRecord(row: Pick<UserRow, 'id' | 'email' | 'full_name' | 'role' | 'created_at'>): UserRecord {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    role: row.role,
    createdAt: row.created_at,
  };
}

export class AuthService implements IAuthService {
  readonly router: Router;

  constructor(protected readonly db: SqliteStore) {
    this.router = Router();
    this.registerRoutes();
  }

  private registerRoutes(): void {
    const notImplemented = (req: Request, res: Response): void => {
      res.status(501).json({
        error: localizedError(
          req,
          'Auth component is not implemented yet.',
          'የማረጋገጫ አገልግሎቱ ገና አልተተገበረም።',
        ),
      });
    };

    this.router.get('/bootstrap-status', notImplemented);
    this.router.post('/setup-admin', notImplemented);
    this.router.post('/register', notImplemented);
    this.router.post('/login', notImplemented);
    this.router.get('/me', this.requireAuth, notImplemented);
  }

  verifyToken(_token: string): UserRecord | null {
    return null;
  }

  requireAuth = (req: AuthenticatedRequest, res: Response, _next: NextFunction): void => {
    res.status(501).json({
      error: localizedError(
        req,
        'Auth component is not implemented yet.',
        'የማረጋገጫ አገልግሎቱ ገና አልተተገበረም።',
      ),
    });
  };

  requireAdmin = (req: AuthenticatedRequest, res: Response, _next: NextFunction): void => {
    res.status(501).json({
      error: localizedError(
        req,
        'Auth component is not implemented yet.',
        'የማረጋገጫ አገልግሎቱ ገና አልተተገበረም።',
      ),
    });
  };
}
