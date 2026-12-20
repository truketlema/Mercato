import crypto from 'crypto';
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

const SCRYPT_KEY_LENGTH = 64;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEY_LENGTH).toString('hex');
  return `${salt}:${derived}`;
}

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

function getConfiguredAdminPasscode(): string {
  return process.env.ADMIN_PASSCODE?.trim() || '';
}

function readStringField(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export class AuthService implements IAuthService {
  readonly router: Router;

  constructor(protected readonly db: SqliteStore) {
    this.router = Router();
    this.registerRoutes();
  }

  getBootstrapStatus(): AuthBootstrapStatus {
    const adminClaimed = this.hasAdminAccount();
    const envPasscodeConfigured = Boolean(getConfiguredAdminPasscode());
    return {
      adminClaimed,
      envPasscodeConfigured,
      requiresAdminSetup: !adminClaimed && !envPasscodeConfigured,
    };
  }

  private hasAdminAccount(): boolean {
    return Boolean(this.db.get<{ id: string }>("SELECT id FROM users WHERE role = 'admin' LIMIT 1"));
  }

  private handleRegistration(req: Request, res: Response, isAdminSetup: boolean): void {
    const body = (req.body ?? {}) as Partial<RegisterUserInput>;
    const fullName = readStringField(body.fullName).trim();
    const email = normalizeEmail(readStringField(body.email));
    const password = readStringField(body.password);
    const minPasswordLength = isAdminSetup ? ADMIN_PASSWORD_MIN_LENGTH : PASSWORD_MIN_LENGTH;

    if (!fullName) {
      res.status(400).json({
        error: localizedError(req, 'Full name is required.', 'ሙሉ ስም ያስፈልጋል።'),
      });
      return;
    }

    if (!email || !isValidEmail(email)) {
      res.status(400).json({
        error: localizedError(
          req,
          'Please enter a valid email address.',
          'እባክዎ ትክክለኛ የኢሜይል አድራሻ ያስገቡ።',
        ),
      });
      return;
    }

    if (password.length < minPasswordLength) {
      res.status(400).json({
        error: localizedError(
          req,
          `Password must be at least ${minPasswordLength} characters long.`,
          `የይለፍ ቃል ቢያንስ ${minPasswordLength} ቁምፊዎች መሆን አለበት።`,
        ),
      });
      return;
    }

    if (isAdminSetup && getConfiguredAdminPasscode()) {
      res.status(403).json({
        error: localizedError(
          req,
          'Admin setup is disabled because an admin passcode is configured.',
          'የአስተዳዳሪ ማስተካከያ ተሰናክሏል ምክንያቱም የአስተዳዳሪ ሚስጥር ቃል ተዘጋጅቷል።',
        ),
      });
      return;
    }

    const passwordHash = hashPassword(password);
    const userId = `user-${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();
    const role: UserRole = isAdminSetup ? 'admin' : 'customer';

    const outcome = this.db.runTransaction<
      { ok: true; user: UserRecord } | { ok: false; status: number; error: string }
    >((tx) => {
      if (isAdminSetup) {
        const existingAdmin = tx.queryOne<{ id: string }>(
          "SELECT id FROM users WHERE role = 'admin' LIMIT 1",
        );
        if (existingAdmin) {
          return {
            commit: false,
            result: {
              ok: false,
              status: 409,
              error: localizedError(
                req,
                'An administrator account has already been claimed.',
                'የአስተዳዳሪ መለያ ቀድሞ ተይዟል።',
              ),
            },
          };
        }
      }

      const existingUser = tx.queryOne<{ id: string }>(
        'SELECT id FROM users WHERE email = ? LIMIT 1',
        [email],
      );
      if (existingUser) {
        return {
          commit: false,
          result: {
            ok: false,
            status: 409,
            error: localizedError(
              req,
              'An account with this email already exists.',
              'በዚህ ኢሜይል የተመዘገበ መለያ አስቀድሞ አለ።',
            ),
          },
        };
      }

      tx.exec(
        `INSERT INTO users (id, email, full_name, password_hash, role, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [userId, email, fullName, passwordHash, role, createdAt],
      );

      return {
        commit: true,
        result: {
          ok: true,
          user: {
            id: userId,
            email,
            fullName,
            role,
            createdAt,
          },
        },
      };
    });

    if (!outcome.ok) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }

    res.status(201).json({ user: outcome.user });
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

    this.router.get('/bootstrap-status', (_req: Request, res: Response) => {
      res.json(this.getBootstrapStatus());
    });
    this.router.post('/setup-admin', (req: Request, res: Response) => {
      this.handleRegistration(req, res, true);
    });
    this.router.post('/register', (req: Request, res: Response) => {
      this.handleRegistration(req, res, false);
    });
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
