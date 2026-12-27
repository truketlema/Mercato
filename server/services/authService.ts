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
const FALLBACK_JWT_SECRET = crypto.randomBytes(32).toString('hex');

export function getJwtSecret(): string {
  return process.env.JWT_SECRET?.trim() || FALLBACK_JWT_SECRET;
}

function base64UrlEncode(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

function base64UrlDecode(value: string): string {
  return Buffer.from(value, 'base64url').toString('utf8');
}

function signHmacSha256(data: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(data).digest('base64url');
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEY_LENGTH).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    if (expectedBuf.length !== SCRYPT_KEY_LENGTH) return false;
    const derivedBuf = crypto.scryptSync(password, salt, SCRYPT_KEY_LENGTH);
    if (derivedBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(derivedBuf, expectedBuf);
  } catch {
    return false;
  }
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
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

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token || null;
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

    res.status(201).json({
      user: outcome.user,
      token: this.signToken(outcome.user),
    } satisfies AuthSessionResponse);
  }

  private handleLogin(req: Request, res: Response): void {
    const body = (req.body ?? {}) as Partial<AuthCredentialsInput>;
    const email = normalizeEmail(readStringField(body.email));
    const password = readStringField(body.password);

    if (!email || !password) {
      res.status(400).json({
        error: localizedError(
          req,
          'Email and password are required.',
          'ኢሜይል እና የይለፍ ቃል ያስፈልጋሉ።',
        ),
      });
      return;
    }

    const row = this.db.get<UserRow>(
      'SELECT id, email, full_name, password_hash, role, created_at FROM users WHERE email = ? LIMIT 1',
      [email],
    );

    if (row) {
      if (!verifyPassword(password, row.password_hash)) {
        res.status(401).json({
          error: localizedError(
            req,
            'Invalid email or password.',
            'ኢሜይል ወይም የይለፍ ቃል ልክ አይደለም።',
          ),
        });
        return;
      }

      res.json({
        user: toUserRecord(row),
        token: this.signToken(toUserRecord(row)),
      } satisfies AuthSessionResponse);
      return;
    }

    const configuredPasscode = getConfiguredAdminPasscode();
    if (
      configuredPasscode &&
      email === DEFAULT_ADMIN_EMAIL &&
      timingSafeStringEqual(password, configuredPasscode)
    ) {
      const passwordHash = hashPassword(password);
      const userId = `user-${crypto.randomUUID()}`;
      const createdAt = new Date().toISOString();

      const adminUser = this.db.runTransaction<UserRecord | null>((tx) => {
        const existingAdmin = tx.queryOne<{ id: string }>(
          "SELECT id FROM users WHERE role = 'admin' LIMIT 1",
        );
        if (existingAdmin) {
          return { commit: false, result: null };
        }
        tx.exec(
          `INSERT INTO users (id, email, full_name, password_hash, role, created_at)
           VALUES (?, ?, ?, ?, 'admin', ?)`,
          [userId, DEFAULT_ADMIN_EMAIL, 'Administrator', passwordHash, createdAt],
        );
        return {
          commit: true,
          result: {
            id: userId,
            email: DEFAULT_ADMIN_EMAIL,
            fullName: 'Administrator',
            role: 'admin',
            createdAt,
          },
        };
      });

      if (adminUser) {
        res.json({
          user: adminUser,
          token: this.signToken(adminUser),
        } satisfies AuthSessionResponse);
        return;
      }
    }

    res.status(401).json({
      error: localizedError(
        req,
        'Invalid email or password.',
        'ኢሜይል ወይም የይለፍ ቃል ልክ አይደለም።',
      ),
    });
  }

  private registerRoutes(): void {
    this.router.get('/bootstrap-status', (_req: Request, res: Response) => {
      res.json(this.getBootstrapStatus());
    });
    this.router.post('/setup-admin', (req: Request, res: Response) => {
      this.handleRegistration(req, res, true);
    });
    this.router.post('/register', (req: Request, res: Response) => {
      this.handleRegistration(req, res, false);
    });
    this.router.post('/login', (req: Request, res: Response) => {
      this.handleLogin(req, res);
    });
    this.router.get('/me', this.requireAuth, (req: AuthenticatedRequest, res: Response) => {
      res.json({ user: req.user });
    });
  }

  signToken(user: UserRecord, ttlSeconds = TOKEN_TTL_SECONDS): string {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload: AuthTokenPayload = {
      sub: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      iat: nowSeconds,
      exp: nowSeconds + ttlSeconds,
    };
    const encodedPayload = base64UrlEncode(JSON.stringify(payload));
    const signingInput = `${header}.${encodedPayload}`;
    const signature = signHmacSha256(signingInput, getJwtSecret());
    return `${signingInput}.${signature}`;
  }

  verifyToken(token: string): UserRecord | null {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [encodedHeader, encodedPayload, signature] = parts;
    if (!encodedHeader || !encodedPayload || !signature) return null;

    let header: { alg?: unknown; typ?: unknown };
    let payload: Partial<AuthTokenPayload>;
    try {
      header = JSON.parse(base64UrlDecode(encodedHeader)) as { alg?: unknown; typ?: unknown };
      payload = JSON.parse(base64UrlDecode(encodedPayload)) as Partial<AuthTokenPayload>;
    } catch {
      return null;
    }

    if (header.alg !== 'HS256' || header.typ !== 'JWT') return null;

    const expectedSignature = signHmacSha256(`${encodedHeader}.${encodedPayload}`, getJwtSecret());
    if (!timingSafeStringEqual(signature, expectedSignature)) return null;

    if (
      typeof payload.sub !== 'string' ||
      !payload.sub ||
      typeof payload.exp !== 'number' ||
      typeof payload.iat !== 'number' ||
      (payload.role !== 'customer' && payload.role !== 'admin')
    ) {
      return null;
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    if (payload.exp <= nowSeconds) return null;

    const row = this.db.get<Pick<UserRow, 'id' | 'email' | 'full_name' | 'role' | 'created_at'>>(
      'SELECT id, email, full_name, role, created_at FROM users WHERE id = ? LIMIT 1',
      [payload.sub],
    );
    return row ? toUserRecord(row) : null;
  }

  requireAuth = (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({
        error: localizedError(
          req,
          'Authentication required. Please sign in.',
          'መግባት ያስፈልጋል። እባክዎ ይግቡ።',
        ),
      });
      return;
    }

    const user = this.verifyToken(token);
    if (!user) {
      res.status(401).json({
        error: localizedError(
          req,
          'Invalid or expired session token. Please sign in again.',
          'የመግቢያ ቶከኑ ልክ አይደለም ወይም ጊዜው አልፏል። እባክዎ እንደገና ይግቡ።',
        ),
      });
      return;
    }

    req.user = user;
    next();
  };

  requireAdmin = (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    this.requireAuth(req, res, () => {
      if (!req.user || req.user.role !== 'admin') {
        res.status(403).json({
          error: localizedError(
            req,
            'Administrator access required.',
            'የአስተዳዳሪ ፈቃድ ያስፈልጋል።',
          ),
        });
        return;
      }
      next();
    });
  };
}
