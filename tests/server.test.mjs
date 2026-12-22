import test from "node:test";
import assert from "node:assert/strict";
import { newDb } from "pg-mem";
import { hashSessionToken } from "../auth.mjs";
import { ensureInitialAdmin, initializeDatabase } from "../db.mjs";
import { createPortalServer } from "../server.mjs";

async function createTestApp(t, options = {}) {
  const database = newDb({ autoCreateForeignKeyIndices: true });
  const { Pool } = database.adapters.createPg();
  const pool = new Pool();
  await initializeDatabase(pool);
  await ensureInitialAdmin(pool, "admin", "admin-password-long");

  const server = createPortalServer({
    pool,
    cookieSecure: options.cookieSecure ?? false,
    maxLoginAttempts: options.maxLoginAttempts ?? 8,
    maxIpLoginAttempts: options.maxIpLoginAttempts ?? 40,
    maxRegistrationsPerIp: options.maxRegistrationsPerIp ?? 8,
    rateLimitWindowMs: 60_000,
    logger: { error() {} },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;

  t.after(async () => {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await pool.end();
  });

  return { origin, pool };
}

async function postJson(origin, path, body, options = {}) {
  return fetch(`${origin}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.origin ? { origin: options.origin } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function signIn(origin, role, username, password, acceptedTerms = false) {
  const response = await postJson(origin, "/api/auth/login", {
    username,
    password,
    role,
    acceptedTerms,
  });
  return {
    response,
    cookie: response.headers.get("set-cookie")?.split(";")[0],
  };
}

test("health endpoint responds and security headers are present", async (t) => {
  const { origin } = await createTestApp(t, { cookieSecure: true });
  const response = await fetch(`${origin}/api/health`);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("content-security-policy")?.includes("frame-ancestors 'none'"), true);
  assert.equal(response.headers.get("strict-transport-security"), "max-age=31536000");

  const admin = await signIn(origin, "admin", "admin", "admin-password-long");
  assert.match(admin.response.headers.get("set-cookie"), /; Secure/);
});

test("guest terms, role separation, account creation, and admin revocation work", async (t) => {
  const { origin, pool } = await createTestApp(t);
  const admin = await signIn(origin, "admin", "admin", "admin-password-long");
  assert.equal(admin.response.status, 200);
  assert.match(admin.response.headers.get("set-cookie"), /HttpOnly/);
  assert.match(admin.response.headers.get("set-cookie"), /SameSite=Strict/);

  const createGuest = await postJson(
    origin,
    "/api/admin/guests",
    { username: " Guest.One ", password: "guest-password-123" },
    { cookie: admin.cookie, origin },
  );
  assert.equal(createGuest.status, 201);
  const createdBody = await createGuest.json();
  assert.equal(createdBody.guest.username, "guest.one");
  assert.equal("password" in createdBody.guest, false);

  const listResponse = await fetch(`${origin}/api/admin/guests`, {
    headers: { cookie: admin.cookie },
  });
  assert.deepEqual(
    (await listResponse.json()).guests.map((guest) => guest.username),
    ["guest.one"],
  );

  const noTerms = await signIn(
    origin,
    "guest",
    "guest.one",
    "guest-password-123",
    false,
  );
  assert.equal(noTerms.response.status, 400);
  assert.equal(noTerms.response.headers.get("set-cookie"), null);

  const guest = await signIn(
    origin,
    "guest",
    "guest.one",
    "guest-password-123",
    true,
  );
  assert.equal(guest.response.status, 200);
  assert.equal((await guest.response.json()).user.role, "guest");
  const storedToken = await pool.query(
    "SELECT token_hash FROM auth_sessions WHERE user_id = (SELECT id FROM users WHERE username = $1)",
    ["guest.one"],
  );
  assert.equal(storedToken.rows[0].token_hash, hashSessionToken(guest.cookie.split("=")[1]));
  const consentAudit = await pool.query(
    "SELECT terms_version FROM audit_events WHERE action = 'guest_terms_accepted'",
  );
  assert.equal(consentAudit.rows[0].terms_version, "sample-2026-01");

  const forbidden = await fetch(`${origin}/api/admin/overview`, {
    headers: { cookie: guest.cookie },
  });
  assert.equal(forbidden.status, 403);

  const overview = await fetch(`${origin}/api/admin/overview`, {
    headers: { cookie: admin.cookie },
  });
  const overviewBody = await overview.json();
  assert.equal(overviewBody.guestAccountCount, 1);
  assert.equal(overviewBody.activeSessions.length, 1);

  const revoke = await postJson(
    origin,
    `/api/admin/sessions/${overviewBody.activeSessions[0].id}/revoke`,
    {},
    { cookie: admin.cookie, origin },
  );
  assert.equal(revoke.status, 200);

  const revokedSession = await fetch(`${origin}/api/auth/me`, {
    headers: { cookie: guest.cookie },
  });
  assert.equal(revokedSession.status, 401);
});

test("guests can register, accept terms, and receive a guest session", async (t) => {
  const { origin, pool } = await createTestApp(t);
  const response = await postJson(origin, "/api/auth/register", {
    username: " New.Guest ",
    password: "new-guest-password-123",
    acceptedTerms: true,
    role: "admin",
  });

  assert.equal(response.status, 201);
  assert.deepEqual((await response.json()).user, {
    username: "new.guest",
    role: "guest",
  });
  assert.match(response.headers.get("set-cookie"), /HttpOnly/);
  assert.match(response.headers.get("set-cookie"), /SameSite=Strict/);

  const cookie = response.headers.get("set-cookie").split(";")[0];
  const currentUser = await fetch(`${origin}/api/auth/me`, {
    headers: { cookie },
  });
  assert.deepEqual((await currentUser.json()).user, {
    username: "new.guest",
    role: "guest",
  });

  const account = await pool.query(
    "SELECT role, password_hash FROM users WHERE username = $1",
    ["new.guest"],
  );
  assert.equal(account.rows[0].role, "guest");
  assert.notEqual(account.rows[0].password_hash, "new-guest-password-123");

  const acceptance = await pool.query(
    "SELECT terms_version FROM audit_events WHERE action = 'guest_account_registered'",
  );
  assert.equal(acceptance.rows[0].terms_version, "sample-2026-01");

  const duplicate = await postJson(origin, "/api/auth/register", {
    username: "new.guest",
    password: "another-guest-password",
    acceptedTerms: true,
  });
  assert.equal(duplicate.status, 409);

  const missingConsent = await postJson(origin, "/api/auth/register", {
    username: "consent.missing",
    password: "new-guest-password-123",
    acceptedTerms: false,
  });
  assert.equal(missingConsent.status, 400);
});

test("limits the number of self-registrations from one address", async (t) => {
  const { origin } = await createTestApp(t, { maxRegistrationsPerIp: 1 });
  const register = (username) =>
    postJson(origin, "/api/auth/register", {
      username,
      password: "new-guest-password-123",
      acceptedTerms: true,
    });

  assert.equal((await register("first.guest")).status, 201);
  assert.equal((await register("second.guest")).status, 429);
});

test("rejects cross-origin account changes", async (t) => {
  const { origin } = await createTestApp(t);
  const admin = await signIn(origin, "admin", "admin", "admin-password-long");

  const response = await postJson(
    origin,
    "/api/admin/guests",
    { username: "guest.one", password: "guest-password-123" },
    { cookie: admin.cookie, origin: "https://untrusted.example" },
  );

  assert.equal(response.status, 403);
});

test("disabling a guest account revokes its active logins and can be reversed", async (t) => {
  const { origin } = await createTestApp(t);
  const admin = await signIn(origin, "admin", "admin", "admin-password-long");
  const created = await postJson(
    origin,
    "/api/admin/guests",
    { username: "guest.one", password: "guest-password-123" },
    { cookie: admin.cookie, origin },
  );
  const guestId = (await created.json()).guest.id;
  const guest = await signIn(
    origin,
    "guest",
    "guest.one",
    "guest-password-123",
    true,
  );

  const disable = await postJson(
    origin,
    `/api/admin/guests/${guestId}/status`,
    { active: false },
    { cookie: admin.cookie, origin },
  );
  assert.equal(disable.status, 200);

  const deniedSession = await fetch(`${origin}/api/auth/me`, {
    headers: { cookie: guest.cookie },
  });
  assert.equal(deniedSession.status, 401);

  const enable = await postJson(
    origin,
    `/api/admin/guests/${guestId}/status`,
    { active: true },
    { cookie: admin.cookie, origin },
  );
  assert.equal(enable.status, 200);

  const signedInAgain = await signIn(
    origin,
    "guest",
    "guest.one",
    "guest-password-123",
    true,
  );
  assert.equal(signedInAgain.response.status, 200);
});

test("rate limits repeated failed sign-in attempts", async (t) => {
  const { origin } = await createTestApp(t, { maxLoginAttempts: 2 });
  const attempt = () =>
    signIn(origin, "guest", "not-a-user", "incorrect-password", true);

  assert.equal((await attempt()).response.status, 401);
  assert.equal((await attempt()).response.status, 401);
  assert.equal((await attempt()).response.status, 429);
});

test("rate limits failed sign-ins across different usernames from one address", async (t) => {
  const { origin } = await createTestApp(t, { maxIpLoginAttempts: 2 });

  assert.equal((await signIn(origin, "guest", "missing.one", "incorrect-password", true)).response.status, 401);
  assert.equal((await signIn(origin, "guest", "missing.two", "incorrect-password", true)).response.status, 401);
  assert.equal((await signIn(origin, "guest", "missing.three", "incorrect-password", true)).response.status, 429);
});
