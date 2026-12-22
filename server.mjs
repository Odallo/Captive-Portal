import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import {
  hashPassword,
  hashSessionToken,
  isValidGuestPassword,
  normalizeUsername,
  verifyPassword,
} from "./auth.mjs";
import {
  createGuestAccount,
  ensureInitialAdmin,
  initializeDatabase,
  recordAuditEvent,
} from "./db.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SESSION_COOKIE = "portal_session";
const MAX_BODY_BYTES = 16 * 1024;
const DEFAULT_SESSION_HOURS = 8;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 8;
const MAX_IP_LOGIN_ATTEMPTS = 40;
const REGISTRATION_WINDOW_MS = 60 * 60 * 1000;
const MAX_REGISTRATIONS_PER_IP = 8;
const TERMS_VERSION = process.env.PORTAL_TERMS_VERSION || "sample-2026-01";
const DUMMY_PASSWORD_HASH = await hashPassword(
  randomBytes(24).toString("base64url"),
);
const STATIC_FILES = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/admin.html", ["admin.html", "text/html; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/admin.css", ["admin.css", "text/css; charset=utf-8"]],
  ["/portal.mjs", ["portal.mjs", "text/javascript; charset=utf-8"]],
  ["/admin.mjs", ["admin.mjs", "text/javascript; charset=utf-8"]],
  ["/api.mjs", ["api.mjs", "text/javascript; charset=utf-8"]],
]);

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function responseHeaders(cookieSecure) {
  const headers = {
    "Content-Security-Policy":
      "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; img-src 'self' data:; script-src 'self'; style-src 'self'",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cache-Control": "no-store",
  };
  if (cookieSecure) {
    headers["Strict-Transport-Security"] = "max-age=31536000";
  }
  return headers;
}

function sendJson(response, status, data, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    ...headers,
  });
  response.end(data === null ? "" : JSON.stringify(data));
}

function setSessionCookie(token, ttlSeconds, cookieSecure) {
  const secure = cookieSecure ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${ttlSeconds}${secure}`;
}

function clearSessionCookie(cookieSecure) {
  const secure = cookieSecure ? "; Secure" : "";
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`;
}

function readCookie(request, name) {
  const cookieHeader = request.headers.cookie;
  if (!cookieHeader) return null;

  for (const pair of cookieHeader.split(";")) {
    const separator = pair.indexOf("=");
    if (separator < 0 || pair.slice(0, separator).trim() !== name) continue;
    return pair.slice(separator + 1).trim();
  }
  return null;
}

function validateOrigin(request, cookieSecure) {
  const origin = request.headers.origin;
  if (!origin) return;

  const host = request.headers.host;
  const expectedOrigin = `${cookieSecure ? "https" : "http"}://${host}`;
  if (origin !== expectedOrigin) {
    throw new HttpError(403, "ORIGIN_REJECTED", "Request origin is not allowed.");
  }
}

async function readJson(request) {
  if (!request.headers["content-type"]?.startsWith("application/json")) {
    throw new HttpError(415, "UNSUPPORTED_MEDIA_TYPE", "Send the request as JSON.");
  }

  const contentLength = Number(request.headers["content-length"] || 0);
  if (contentLength > MAX_BODY_BYTES) {
    throw new HttpError(413, "BODY_TOO_LARGE", "Request is too large.");
  }

  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
      throw new HttpError(413, "BODY_TOO_LARGE", "Request is too large.");
    }
  }

  try {
    const parsed = JSON.parse(body);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Expected an object.");
    }
    return parsed;
  } catch {
    throw new HttpError(400, "INVALID_JSON", "Request body must be a JSON object.");
  }
}

function createAttemptLimiter(windowMs) {
  const attempts = new Map();

  return {
    isLimited(key, now, limit) {
      const state = attempts.get(key);
      if (!state || now - state.startedAt >= windowMs) {
        attempts.delete(key);
        return false;
      }
      return state.count >= limit;
    },
    recordAttempt(key, now) {
      const state = attempts.get(key);
      if (!state || now - state.startedAt >= windowMs) {
        attempts.set(key, { count: 1, startedAt: now });
      } else {
        state.count += 1;
      }
      if (attempts.size > 10_000) {
        for (const [entryKey, entry] of attempts) {
          if (now - entry.startedAt >= windowMs) attempts.delete(entryKey);
          if (attempts.size <= 10_000) return;
        }
        while (attempts.size > 10_000) {
          attempts.delete(attempts.keys().next().value);
        }
      }
    },
    clear(key) {
      attempts.delete(key);
    },
  };
}

function getSessionTtlHours(value) {
  if (value === undefined) return DEFAULT_SESSION_HOURS;
  const hours = Number(value);
  if (!Number.isInteger(hours) || hours < 1 || hours > 24) {
    throw new Error("SESSION_TTL_HOURS must be an integer from 1 to 24.");
  }
  return hours;
}

export function createPortalServer({
  pool,
  cookieSecure = process.env.NODE_ENV === "production",
  sessionTtlHours = getSessionTtlHours(process.env.SESSION_TTL_HOURS),
  maxLoginAttempts = MAX_LOGIN_ATTEMPTS,
  maxIpLoginAttempts = MAX_IP_LOGIN_ATTEMPTS,
  rateLimitWindowMs = RATE_LIMIT_WINDOW_MS,
  maxRegistrationsPerIp = MAX_REGISTRATIONS_PER_IP,
  registrationWindowMs = REGISTRATION_WINDOW_MS,
  termsVersion = TERMS_VERSION,
  logger = console,
}) {
  if (!pool) throw new TypeError("A PostgreSQL pool is required.");
  if (!Number.isInteger(sessionTtlHours) || sessionTtlHours < 1 || sessionTtlHours > 24) {
    throw new TypeError("Session lifetime must be an integer from 1 to 24 hours.");
  }

  const commonHeaders = responseHeaders(cookieSecure);
  const loginLimiter = createAttemptLimiter(rateLimitWindowMs);
  const registrationLimiter = createAttemptLimiter(registrationWindowMs);

  async function getAuthenticatedSession(request) {
    const token = readCookie(request, SESSION_COOKIE);
    if (!token || !/^[A-Za-z0-9_-]{40,64}$/.test(token)) return null;

    const result = await pool.query(
      `SELECT s.id AS "sessionId", u.id AS "userId", u.username, u.role
       FROM auth_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1
         AND s.revoked_at IS NULL
         AND s.expires_at > $2
         AND u.active = TRUE`,
      [hashSessionToken(token), new Date()],
    );
    return result.rows[0] || null;
  }

  async function requireUser(request, expectedRole) {
    const user = await getAuthenticatedSession(request);
    if (!user) {
      throw new HttpError(401, "UNAUTHENTICATED", "Sign in to continue.");
    }
    if (expectedRole && user.role !== expectedRole) {
      throw new HttpError(403, "FORBIDDEN", "You do not have permission to do that.");
    }
    return user;
  }

  async function handleApi(request, response, url) {
    const { method } = request;

    if (method === "GET" && url.pathname === "/api/health") {
      await pool.query("SELECT 1");
      sendJson(response, 200, { status: "ok" });
      return;
    }

    if (method === "POST") validateOrigin(request, cookieSecure);

    if (method === "GET" && url.pathname === "/api/auth/me") {
      const user = await requireUser(request);
      sendJson(response, 200, {
        user: { username: user.username, role: user.role },
        expiresInHours: sessionTtlHours,
      });
      return;
    }

    if (method === "POST" && url.pathname === "/api/auth/register") {
      const remoteAddress = request.socket.remoteAddress || "unknown";
      const now = Date.now();
      if (registrationLimiter.isLimited(remoteAddress, now, maxRegistrationsPerIp)) {
        throw new HttpError(
          429,
          "REGISTRATION_RATE_LIMITED",
          "Too many account creation attempts. Try again later.",
        );
      }
      registrationLimiter.recordAttempt(remoteAddress, now);

      const body = await readJson(request);
      const username = normalizeUsername(body.username);
      if (!username) {
        throw new HttpError(
          400,
          "INVALID_USERNAME",
          "Use 3–32 letters, numbers, dots, underscores, or hyphens for the username.",
        );
      }
      if (!isValidGuestPassword(body.password)) {
        throw new HttpError(
          400,
          "INVALID_PASSWORD",
          "Guest passwords must contain 12–128 characters.",
        );
      }
      if (body.acceptedTerms !== true) {
        throw new HttpError(400, "TERMS_REQUIRED", "Accept the network terms to create an account.");
      }

      const token = randomBytes(32).toString("base64url");
      const tokenHash = hashSessionToken(token);
      const sessionId = randomUUID();
      const createdAt = new Date();
      const expiresAt = new Date(createdAt.getTime() + sessionTtlHours * 60 * 60 * 1000);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const account = await createGuestAccount(client, username, body.password);
        const user = account.rows[0];
        await client.query(
          `INSERT INTO auth_sessions
             (id, token_hash, user_id, created_at, expires_at, terms_version, terms_accepted_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [sessionId, tokenHash, user.id, createdAt, expiresAt, termsVersion, createdAt],
        );
        await recordAuditEvent(client, {
          actorUserId: user.id,
          action: "guest_account_registered",
          targetUserId: user.id,
          termsVersion,
        });
        await client.query("COMMIT");
        sendJson(
          response,
          201,
          { user: { username: user.username, role: "guest" } },
          {
            "Set-Cookie": setSessionCookie(
              token,
              sessionTtlHours * 60 * 60,
              cookieSecure,
            ),
          },
        );
      } catch (error) {
        await client.query("ROLLBACK");
        if (error.code === "23505") {
          throw new HttpError(409, "USERNAME_TAKEN", "That username is unavailable.");
        }
        throw error;
      } finally {
        client.release();
      }
      return;
    }

    if (method === "POST" && url.pathname === "/api/auth/login") {
      const body = await readJson(request);
      const username = normalizeUsername(body.username);
      const role = body.role;
      if (!username || !["admin", "guest"].includes(role)) {
        throw new HttpError(400, "INVALID_INPUT", "Enter a valid username and account type.");
      }
      if (
        typeof body.password !== "string" ||
        body.password.length < 1 ||
        body.password.length > 128
      ) {
        throw new HttpError(400, "INVALID_INPUT", "Enter a valid password.");
      }
      if (role === "guest" && body.acceptedTerms !== true) {
        throw new HttpError(400, "TERMS_REQUIRED", "Accept the network terms to sign in.");
      }

      const remoteAddress = request.socket.remoteAddress || "unknown";
      const limiterKey = `${remoteAddress}:${username}`;
      const now = Date.now();
      if (
        loginLimiter.isLimited(limiterKey, now, maxLoginAttempts) ||
        loginLimiter.isLimited(remoteAddress, now, maxIpLoginAttempts)
      ) {
        throw new HttpError(
          429,
          "LOGIN_RATE_LIMITED",
          "Too many sign-in attempts. Try again in 15 minutes.",
        );
      }

      const result = await pool.query(
        `SELECT id, username, password_hash, role, active
         FROM users WHERE username = $1`,
        [username],
      );
      const user = result.rows[0];
      const matches = await verifyPassword(
        body.password,
        user?.password_hash || DUMMY_PASSWORD_HASH,
      );
      if (!user || !matches || !user.active || user.role !== role) {
        loginLimiter.recordAttempt(limiterKey, now);
        loginLimiter.recordAttempt(remoteAddress, now);
        throw new HttpError(401, "INVALID_CREDENTIALS", "Username or password is incorrect.");
      }
      loginLimiter.clear(limiterKey);

      const token = randomBytes(32).toString("base64url");
      const tokenHash = hashSessionToken(token);
      const sessionId = randomUUID();
      const createdAt = new Date();
      const expiresAt = new Date(createdAt.getTime() + sessionTtlHours * 60 * 60 * 1000);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `INSERT INTO auth_sessions
             (id, token_hash, user_id, created_at, expires_at, terms_version, terms_accepted_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            sessionId,
            tokenHash,
            user.id,
            createdAt,
            expiresAt,
            role === "guest" ? termsVersion : null,
            role === "guest" ? createdAt : null,
          ],
        );
        await recordAuditEvent(client, {
          actorUserId: user.id,
          action: role === "guest" ? "guest_terms_accepted" : "admin_signed_in",
          targetUserId: role === "guest" ? user.id : null,
          termsVersion: role === "guest" ? termsVersion : null,
        });
        await client.query(
          `DELETE FROM auth_sessions
           WHERE expires_at < $1 OR revoked_at IS NOT NULL`,
          [createdAt],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }

      sendJson(
        response,
        200,
        { user: { username: user.username, role: user.role } },
        {
          "Set-Cookie": setSessionCookie(
            token,
            sessionTtlHours * 60 * 60,
            cookieSecure,
          ),
        },
      );
      return;
    }

    if (method === "POST" && url.pathname === "/api/auth/logout") {
      const user = await getAuthenticatedSession(request);
      if (user) {
        await pool.query(
          "UPDATE auth_sessions SET revoked_at = $1 WHERE id = $2 AND revoked_at IS NULL",
          [new Date(), user.sessionId],
        );
      }
      sendJson(response, 204, null, {
        "Set-Cookie": clearSessionCookie(cookieSecure),
      });
      return;
    }

    if (method === "GET" && url.pathname === "/api/admin/overview") {
      await requireUser(request, "admin");
      const now = new Date();
      const [accounts, sessions] = await Promise.all([
        pool.query("SELECT COUNT(*)::INTEGER AS count FROM users WHERE role = 'guest' AND active = TRUE"),
        pool.query(
          `SELECT s.id, u.username, s.created_at AS "createdAt", s.expires_at AS "expiresAt"
           FROM auth_sessions s
           JOIN users u ON u.id = s.user_id
           WHERE u.role = 'guest'
             AND u.active = TRUE
             AND s.revoked_at IS NULL
             AND s.expires_at > $1
           ORDER BY s.created_at DESC`,
          [now],
        ),
      ]);
      sendJson(response, 200, {
        guestAccountCount: Number(accounts.rows[0].count),
        activeSessions: sessions.rows,
      });
      return;
    }

    if (method === "GET" && url.pathname === "/api/admin/guests") {
      await requireUser(request, "admin");
      const result = await pool.query(
        `SELECT id, username, active, created_at AS "createdAt"
         FROM users WHERE role = 'guest'
         ORDER BY created_at DESC`,
      );
      sendJson(response, 200, { guests: result.rows });
      return;
    }

    if (method === "POST" && url.pathname === "/api/admin/guests") {
      const admin = await requireUser(request, "admin");
      const body = await readJson(request);
      const username = normalizeUsername(body.username);
      if (!username) {
        throw new HttpError(
          400,
          "INVALID_USERNAME",
          "Use 3–32 letters, numbers, dots, underscores, or hyphens for the username.",
        );
      }
      if (!isValidGuestPassword(body.password)) {
        throw new HttpError(
          400,
          "INVALID_PASSWORD",
          "Guest passwords must contain 12–128 characters.",
        );
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const account = await createGuestAccount(client, username, body.password);
        await recordAuditEvent(client, {
          actorUserId: admin.userId,
          action: "guest_account_created",
          targetUserId: account.rows[0].id,
        });
        await client.query("COMMIT");
        sendJson(response, 201, { guest: account.rows[0] });
      } catch (error) {
        await client.query("ROLLBACK");
        if (error.code === "23505") {
          throw new HttpError(409, "USERNAME_TAKEN", "That username is already in use.");
        }
        throw error;
      } finally {
        client.release();
      }
      return;
    }

    const accountStatusMatch = url.pathname.match(
      /^\/api\/admin\/guests\/([0-9a-f-]{36})\/status$/,
    );
    if (method === "POST" && accountStatusMatch) {
      const admin = await requireUser(request, "admin");
      const body = await readJson(request);
      if (typeof body.active !== "boolean") {
        throw new HttpError(400, "INVALID_STATUS", "Choose whether the account is active.");
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const account = await client.query(
          `UPDATE users SET active = $1
           WHERE id = $2 AND role = 'guest'
           RETURNING id, username, active`,
          [body.active, accountStatusMatch[1]],
        );
        if (account.rowCount === 0) {
          await client.query("ROLLBACK");
          throw new HttpError(404, "GUEST_NOT_FOUND", "That guest account was not found.");
        }

        if (!body.active) {
          await client.query(
            `UPDATE auth_sessions SET revoked_at = $1
             WHERE user_id = $2 AND revoked_at IS NULL`,
            [new Date(), account.rows[0].id],
          );
        }
        await recordAuditEvent(client, {
          actorUserId: admin.userId,
          action: body.active ? "guest_account_enabled" : "guest_account_disabled",
          targetUserId: account.rows[0].id,
        });
        await client.query("COMMIT");
        sendJson(response, 200, { guest: account.rows[0] });
      } catch (error) {
        if (error instanceof HttpError) throw error;
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return;
    }

    const revokeMatch = url.pathname.match(
      /^\/api\/admin\/sessions\/([0-9a-f-]{36})\/revoke$/,
    );
    if (method === "POST" && revokeMatch) {
      const admin = await requireUser(request, "admin");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await client.query(
          `UPDATE auth_sessions
           SET revoked_at = $1
           WHERE id = $2
             AND revoked_at IS NULL
             AND user_id IN (SELECT id FROM users WHERE role = 'guest')
           RETURNING user_id AS "userId"`,
          [new Date(), revokeMatch[1]],
        );
        if (result.rowCount === 0) {
          await client.query("ROLLBACK");
          throw new HttpError(404, "SESSION_NOT_FOUND", "That active guest session was not found.");
        }
        await recordAuditEvent(client, {
          actorUserId: admin.userId,
          action: "guest_session_revoked",
          targetUserId: result.rows[0].userId,
          targetSessionId: revokeMatch[1],
        });
        await client.query("COMMIT");
        sendJson(response, 200, { ended: true });
      } catch (error) {
        if (error instanceof HttpError) throw error;
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return;
    }

    throw new HttpError(404, "NOT_FOUND", "That API endpoint was not found.");
  }

  async function handleRequest(request, response) {
    for (const [name, value] of Object.entries(commonHeaders)) {
      response.setHeader(name, value);
    }

    try {
      const url = new URL(request.url, "http://localhost");
      if (url.pathname.startsWith("/api/")) {
        await handleApi(request, response, url);
        return;
      }

      if (request.method !== "GET" && request.method !== "HEAD") {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET for this page.");
      }
      const file = STATIC_FILES.get(url.pathname);
      if (!file) throw new HttpError(404, "NOT_FOUND", "That page was not found.");

      const content = await readFile(path.join(ROOT, file[0]));
      response.writeHead(200, {
        "Content-Type": file[1],
        "Content-Length": content.length,
      });
      response.end(request.method === "HEAD" ? undefined : content);
    } catch (error) {
      if (response.headersSent) {
        response.destroy();
        return;
      }

      if (error instanceof HttpError) {
        sendJson(response, error.status, {
          error: { code: error.code, message: error.message },
        });
        return;
      }

      const requestId = randomUUID();
      logger.error?.({ requestId, error: error.message }, "Portal request failed");
      sendJson(response, 500, {
        error: {
          code: "INTERNAL_ERROR",
          message: "The request could not be completed. Try again.",
        },
      });
    }
  }

  return createServer((request, response) => {
    void handleRequest(request, response);
  });
}

async function start() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL must be configured.");

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 5,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  });

  try {
    await initializeDatabase(pool);
    const created = await ensureInitialAdmin(
      pool,
      process.env.BOOTSTRAP_ADMIN_USERNAME,
      process.env.BOOTSTRAP_ADMIN_PASSWORD,
    );
    delete process.env.BOOTSTRAP_ADMIN_USERNAME;
    delete process.env.BOOTSTRAP_ADMIN_PASSWORD;
    if (created) console.info("Initial admin account created.");
  } catch (error) {
    await pool.end();
    throw error;
  }

  const server = createPortalServer({ pool });
  const port = Number(process.env.PORT || 8080);
  server.listen(port, "0.0.0.0", () => {
    console.info(`Portal service listening on port ${port}.`);
  });

  const shutdown = () => {
    server.close(() => {
      void pool.end();
    });
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  start().catch((error) => {
    console.error(`Portal startup failed: ${error.message}`);
    process.exitCode = 1;
  });
}
