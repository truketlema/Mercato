import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import express from 'express';
import { SqliteStore } from '../server/db';
import { HttpAuthClient } from '../server/httpClients';
import {
  AuthService,
  AuthenticatedRequest,
  DEFAULT_ADMIN_EMAIL,
  hashPassword,
  verifyPassword,
} from '../server/services/authService';
import { UserRecord } from '../server/types';

async function startAuthServer(auth: AuthService) {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', auth.router);
  app.get('/api/protected', auth.requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });
  app.get('/api/admin-only', auth.requireAdmin, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

describe('AuthService', () => {
  const previousJwtSecret = process.env.JWT_SECRET;
  const previousAdminPasscode = process.env.ADMIN_PASSCODE;

  afterEach(() => {
    if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousJwtSecret;

    if (previousAdminPasscode === undefined) delete process.env.ADMIN_PASSCODE;
    else process.env.ADMIN_PASSCODE = previousAdminPasscode;
  });

  async function setup() {
    process.env.JWT_SECRET = 'mercato-auth-test-secret';
    delete process.env.ADMIN_PASSCODE;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mercato-auth-'));
    const db = new SqliteStore(path.join(tmpDir, 'auth.sqlite'));
    await db.init();
    const service = new AuthService(db);
    return {
      db,
      service,
      cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
    };
  }

  it('hashes and verifies passwords safely', () => {
    const first = hashPassword('secure-pass-123');
    const second = hashPassword('secure-pass-123');

    assert.notEqual(first, second);
    assert.equal(verifyPassword('secure-pass-123', first), true);
    assert.equal(verifyPassword('wrong-pass', first), false);
    assert.equal(verifyPassword('secure-pass-123', 'malformed'), false);
    assert.equal(verifyPassword('secure-pass-123', 'salt:nothex'), false);
  });

  it('registers customers, rejects duplicates, and validates input with localized errors', async () => {
    const { db, service, cleanup } = await setup();
    const { server, baseUrl } = await startAuthServer(service);
    try {
      const missingNameAm = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'accept-language': 'am',
        },
        body: JSON.stringify({ fullName: '  ', email: 'abebe@example.com', password: 'password123' }),
      });
      assert.equal(missingNameAm.status, 400);
      assert.equal((await missingNameAm.json()).error, 'ሙሉ ስም ያስፈልጋል።');

      const badEmailEn = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'accept-language': 'en',
        },
        body: JSON.stringify({ fullName: 'Abebe', email: 'not-an-email', password: 'password123' }),
      });
      assert.equal(badEmailEn.status, 400);
      assert.equal((await badEmailEn.json()).error, 'Please enter a valid email address.');

      const shortPassword = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'accept-language': 'en' },
        body: JSON.stringify({ fullName: 'Abebe', email: 'abebe@example.com', password: '123' }),
      });
      assert.equal(shortPassword.status, 400);

      const registered = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Abebe Bikila',
          email: '  ABEBE@Example.com ',
          password: 'password123',
          role: 'admin',
        }),
      });
      assert.equal(registered.status, 201);
      const data = (await registered.json()) as { user: UserRecord & { password_hash?: string }; token: string };
      assert.equal(data.user.email, 'abebe@example.com');
      assert.equal(data.user.role, 'customer');
      assert.equal(data.user.password_hash, undefined);
      assert.equal(typeof data.token, 'string');
      assert.equal(data.token.split('.').length, 3);

      const stored = db.get<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', [
        data.user.id,
      ]);
      assert.ok(stored);
      assert.notEqual(stored.password_hash, 'password123');

      const duplicate = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'accept-language': 'en' },
        body: JSON.stringify({
          fullName: 'Duplicate',
          email: 'abebe@example.com',
          password: 'password123',
        }),
      });
      assert.equal(duplicate.status, 409);
      assert.equal((await duplicate.json()).error, 'An account with this email already exists.');
    } finally {
      server.close();
      cleanup();
    }
  });

  it('handles bootstrap status and one-time admin setup', async () => {
    const { service, cleanup } = await setup();
    const { server, baseUrl } = await startAuthServer(service);
    try {
      const before = await (await fetch(`${baseUrl}/api/auth/bootstrap-status`)).json();
      assert.deepEqual(before, {
        adminClaimed: false,
        envPasscodeConfigured: false,
        requiresAdminSetup: true,
      });

      const weakAdmin = await fetch(`${baseUrl}/api/auth/setup-admin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Admin',
          email: DEFAULT_ADMIN_EMAIL,
          password: 'short',
        }),
      });
      assert.equal(weakAdmin.status, 400);

      const claimed = await fetch(`${baseUrl}/api/auth/setup-admin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Mercato Admin',
          email: DEFAULT_ADMIN_EMAIL,
          password: 'strong-admin-password',
        }),
      });
      assert.equal(claimed.status, 201);
      const claimedData = (await claimed.json()) as { user: UserRecord; token: string };
      assert.equal(claimedData.user.role, 'admin');
      assert.equal(typeof claimedData.token, 'string');

      const after = await (await fetch(`${baseUrl}/api/auth/bootstrap-status`)).json();
      assert.deepEqual(after, {
        adminClaimed: true,
        envPasscodeConfigured: false,
        requiresAdminSetup: false,
      });

      const secondClaim = await fetch(`${baseUrl}/api/auth/setup-admin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'accept-language': 'en' },
        body: JSON.stringify({
          fullName: 'Second Admin',
          email: 'second@mercato.local',
          password: 'another-strong-password',
        }),
      });
      assert.equal(secondClaim.status, 409);
    } finally {
      server.close();
      cleanup();
    }
  });

  it('supports login verification and ADMIN_PASSCODE bootstrap sign-in', async () => {
    const { service, cleanup } = await setup();
    const { server, baseUrl } = await startAuthServer(service);
    try {
      await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Sara',
          email: 'sara@example.com',
          password: 'sara-password',
        }),
      });

      const okLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'SARA@example.com', password: 'sara-password' }),
      });
      assert.equal(okLogin.status, 200);
      const okData = (await okLogin.json()) as { user: UserRecord; token: string };
      assert.equal(okData.user.email, 'sara@example.com');
      assert.equal(typeof okData.token, 'string');

      const wrongPassAm = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'accept-language': 'am' },
        body: JSON.stringify({ email: 'sara@example.com', password: 'incorrect' }),
      });
      assert.equal(wrongPassAm.status, 401);
      assert.equal((await wrongPassAm.json()).error, 'ኢሜይል ወይም የይለፍ ቃል ልክ አይደለም።');

      const unknownEmailEn = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'accept-language': 'en' },
        body: JSON.stringify({ email: 'missing@example.com', password: 'incorrect' }),
      });
      assert.equal(unknownEmailEn.status, 401);
      assert.equal((await unknownEmailEn.json()).error, 'Invalid email or password.');

      process.env.ADMIN_PASSCODE = 'mercato-env-passcode';
      const statusWithPasscode = await (await fetch(`${baseUrl}/api/auth/bootstrap-status`)).json();
      assert.deepEqual(statusWithPasscode, {
        adminClaimed: false,
        envPasscodeConfigured: true,
        requiresAdminSetup: false,
      });

      const blockedSetup = await fetch(`${baseUrl}/api/auth/setup-admin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Admin',
          email: 'other@mercato.local',
          password: 'strong-admin-password',
        }),
      });
      assert.equal(blockedSetup.status, 403);

      const envAdminLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: DEFAULT_ADMIN_EMAIL, password: 'mercato-env-passcode' }),
      });
      assert.equal(envAdminLogin.status, 200);
      const envAdminData = (await envAdminLogin.json()) as { user: UserRecord; token: string };
      assert.equal(envAdminData.user.role, 'admin');
      assert.equal(envAdminData.user.email, DEFAULT_ADMIN_EMAIL);
    } finally {
      server.close();
      cleanup();
    }
  });

  it('verifies JWT tokens and rejects tampered, expired, alg-none, or deleted-user tokens', async () => {
    const { db, service, cleanup } = await setup();
    const { server, baseUrl } = await startAuthServer(service);
    try {
      const reg = (await (
        await fetch(`${baseUrl}/api/auth/register`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            fullName: 'Dawit',
            email: 'dawit@example.com',
            password: 'password123',
          }),
        })
      ).json()) as { user: UserRecord; token: string };

      assert.equal(service.verifyToken(reg.token)?.id, reg.user.id);
      assert.equal(service.verifyToken(''), null);
      assert.equal(service.verifyToken('not-a-jwt'), null);

      const parts = reg.token.split('.');
      assert.equal(service.verifyToken(`${parts[0]}.${parts[1]}.invalid-sig`), null);

      const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
      assert.equal(service.verifyToken(`${noneHeader}.${parts[1]}.${parts[2]}`), null);

      const expired = service.signToken(reg.user, -1);
      assert.equal(service.verifyToken(expired), null);

      process.env.JWT_SECRET = 'different-secret';
      assert.equal(service.verifyToken(reg.token), null);

      process.env.JWT_SECRET = 'mercato-auth-test-secret';
      db.run('DELETE FROM users WHERE id = ?', [reg.user.id]);
      assert.equal(service.verifyToken(reg.token), null);
    } finally {
      server.close();
      cleanup();
    }
  });

  it('protects /me and enforces customer/admin middleware including HttpAuthClient compatibility', async () => {
    const { service, cleanup } = await setup();
    const { server, baseUrl } = await startAuthServer(service);
    try {
      const unauthEn = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { 'accept-language': 'en' },
      });
      assert.equal(unauthEn.status, 401);
      assert.equal((await unauthEn.json()).error, 'Authentication required. Please sign in.');

      const badTokenAm = await fetch(`${baseUrl}/api/auth/me`, {
        headers: {
          authorization: 'Bearer invalid.token.value',
          'accept-language': 'am',
        },
      });
      assert.equal(badTokenAm.status, 401);
      assert.equal((await badTokenAm.json()).error, 'የመግቢያ ቶከኑ ልክ አይደለም ወይም ጊዜው አልፏል። እባክዎ እንደገና ይግቡ።');

      const customer = (await (
        await fetch(`${baseUrl}/api/auth/register`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            fullName: 'Customer',
            email: 'customer@example.com',
            password: 'password123',
          }),
        })
      ).json()) as { user: UserRecord; token: string };

      const meRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { authorization: `Bearer ${customer.token}` },
      });
      assert.equal(meRes.status, 200);
      assert.equal(((await meRes.json()) as { user: UserRecord }).user.email, 'customer@example.com');

      const customerAdminDenied = await fetch(`${baseUrl}/api/admin-only`, {
        headers: { authorization: `Bearer ${customer.token}`, 'accept-language': 'en' },
      });
      assert.equal(customerAdminDenied.status, 403);
      assert.equal((await customerAdminDenied.json()).error, 'Administrator access required.');

      const admin = (await (
        await fetch(`${baseUrl}/api/auth/setup-admin`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            fullName: 'Admin User',
            email: DEFAULT_ADMIN_EMAIL,
            password: 'strong-admin-password',
          }),
        })
      ).json()) as { user: UserRecord; token: string };

      const adminAllowed = await fetch(`${baseUrl}/api/admin-only`, {
        headers: { authorization: `Bearer ${admin.token}` },
      });
      assert.equal(adminAllowed.status, 200);

      // Verify HttpAuthClient integration against /api/auth/me
      const client = new HttpAuthClient(baseUrl);
      const proxyApp = express();
      proxyApp.get('/proxy-admin', client.requireAdmin, (req: AuthenticatedRequest, res) => {
        res.json({ user: req.user });
      });
      const proxyServer = await new Promise<ReturnType<typeof proxyApp.listen>>((resolve) => {
        const s = proxyApp.listen(0, '127.0.0.1', () => resolve(s));
      });
      const proxyPort = (proxyServer.address() as { port: number }).port;
      try {
        const proxyDenied = await fetch(`http://127.0.0.1:${proxyPort}/proxy-admin`, {
          headers: { authorization: `Bearer ${customer.token}` },
        });
        assert.equal(proxyDenied.status, 403);

        const proxyAllowed = await fetch(`http://127.0.0.1:${proxyPort}/proxy-admin`, {
          headers: { authorization: `Bearer ${admin.token}` },
        });
        assert.equal(proxyAllowed.status, 200);
        assert.equal(((await proxyAllowed.json()) as { user: UserRecord }).user.role, 'admin');
      } finally {
        proxyServer.close();
      }
    } finally {
      server.close();
      cleanup();
    }
  });
});
