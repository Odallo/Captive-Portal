# Fieldhouse Captive Portal

A branded guest sign-in portal and staff console with a Node.js API and
PostgreSQL database. The sample venue is named **Fieldhouse**.

Guest and admin credentials are checked against real accounts. Guests can
create their own guest accounts, and staff can also create, disable, and
re-enable guest accounts, view portal sign-ins, and revoke those sign-ins.
Passwords are stored as scrypt hashes; browser sessions use opaque, HttpOnly
cookies whose hashes are stored in the database.

## What this does — and does not do

The portal authenticates accounts and manages portal sessions. It does **not**
grant internet access, disconnect a device from Wi-Fi, or enforce bandwidth,
time, or data limits. Those actions require a compatible router, access point,
or network controller integration. A normal consumer router usually cannot
delegate those actions to this app.

The terms and privacy text in the guest page is sample copy, not legal advice.
Replace it with venue-approved notices before collecting real guest
information. The app stores usernames, password hashes, portal session records,
and the accepted terms version and timestamp. It temporarily uses the request
address in memory for failed-login throttling. Confirm the hosting provider's
own data and log retention in the venue's privacy notice.

Other current limits:

- Guest self-registration uses username and password without email/SMS
  verification. There is no password reset or payment flow.
- Sessions have an absolute expiry (8 hours by default); there is no idle
  timeout or device-level session control.
- Login throttling is in memory. Keep the demo to one app instance; limits are
  not shared across instances or restarts.
- Admin actions are audited in PostgreSQL, but there is no audit-log viewer or
  automated retention policy yet.
- Integration tests use `pg-mem`; verify deployments against real PostgreSQL
  before using this for a real venue.

## Local development

Prerequisites: Node.js `>=24.11.0 <25`, npm `11.6.2`, and a reachable
PostgreSQL database.

1. Install dependencies:

   ```bash
   npm ci
   ```

2. Create a local database, then copy `.env.example` to `.env`. Update
   `DATABASE_URL`, `BOOTSTRAP_ADMIN_USERNAME`, and
   `BOOTSTRAP_ADMIN_PASSWORD`. Use a unique bootstrap password of at least 16
   characters.

3. Start the server:

   ```bash
   node --env-file=.env server.mjs
   ```

4. Open [http://localhost:8080](http://localhost:8080) for guest sign-in or
   [http://localhost:8080/admin.html](http://localhost:8080/admin.html) for the
   staff console.

The initial admin is created the first time the app starts if there is no
active admin in the database. Once provisioned, the bootstrap variables are
not needed for normal restarts. Keep `.env` out of version control.

## Free demo hosting: Render + Neon

For a short demo, the app can run as a Render free web service with a Neon
free PostgreSQL project. Free tiers can sleep, have usage limits, and do not
provide production guarantees. Render's free service may take about a minute
to wake after inactivity; Neon free compute scales to zero. Do not use this
setup for real guest data.

1. Create a Neon free project and copy its pooled PostgreSQL connection string.
   Keep it private.
2. In Render, create a **Web Service** from this GitHub repository and the
   `main` branch. Choose the **Free** instance, build command `npm ci`, start
   command `npm start`, and one instance.
3. Set these environment variables in Render:
   - `NODE_ENV=production`
   - `DATABASE_URL` — the Neon pooled connection string, stored as a secret
   - `BOOTSTRAP_ADMIN_USERNAME` — a valid admin username
   - `BOOTSTRAP_ADMIN_PASSWORD` — a unique random password of 16–128
     characters, stored as a secret
   - `SESSION_TTL_HOURS=8`
   - `PORTAL_TERMS_VERSION=sample-2026-01` for this sample demo notice
4. Deploy and wait for the service to become live. Verify
   `https://<render-service>.onrender.com/api/health`.
5. Sign in at `/admin.html` with the bootstrap admin credentials. Guests can
   create their own accounts from the guest page and sign in immediately.
6. After confirming admin access, remove the two `BOOTSTRAP_ADMIN_*`
   variables and redeploy. Share the HTTPS URL with the colleague.

Use synthetic accounts and sample terms for the presentation. Render's free
web service may sleep after inactivity, so open the link early to allow it to
wake. Review both providers' current usage limits before deploying.

## DigitalOcean App Platform deployment

App Platform can host the web service and connect it to PostgreSQL. Deployment
requires access to the repository and a DigitalOcean account; no access token
or password should be shared in chat.

1. Push the project to the GitHub repository and create an App Platform app
   from that repository.
2. Configure a Node.js service using the repository's `package-lock.json`,
   `npm start` as the run command, port `8080`, and one instance. The one
   instance is important because login throttling is process-local.
3. Add a managed PostgreSQL database in the same region and connect the app
   using its private connection string. Set `DATABASE_URL` as a secret runtime
   environment variable.
4. Add these runtime variables in App Platform:
   - `NODE_ENV=production`
   - `BOOTSTRAP_ADMIN_USERNAME` — a valid admin username
   - `BOOTSTRAP_ADMIN_PASSWORD` — a unique random password of 16–128
     characters, stored as a secret
   - `SESSION_TTL_HOURS=8` (optional; allowed range is 1–24)
   - `PORTAL_TERMS_VERSION` — a version matching the venue-approved notice
5. Deploy and wait for the service health check to pass. Verify
   `https://<app-domain>/api/health`, then sign in to the staff console.
   Guests can self-register from the guest portal for the demonstration.
6. After confirming the admin account works, remove the two
   `BOOTSTRAP_ADMIN_*` variables from App Platform and redeploy. The existing
   admin remains in PostgreSQL; these variables are only for initial
   provisioning.
7. Give the colleague the HTTPS app URL. Share admin credentials through a
   secure channel, not in this repository or a public message. Test the
   demonstration flow from a separate device/network.

App Platform provides HTTPS for its app domain. A custom domain can be added
in the control panel if needed. Keep the app and database in the same region,
use the database's private connection, and review the service logs and database
backup settings before using real guest data.

## Tests and checks

Run the automated unit and HTTP integration tests:

```bash
npm test
```

The tests cover password hashing and validation, session cookies, role checks,
terms acceptance recording, admin account/session controls, origin checks,
and login throttling. `pg-mem` is an in-memory PostgreSQL-compatible test
database, not a substitute for testing on a managed PostgreSQL instance.

Before deploying, also run:

```bash
node --check server.mjs
node --check db.mjs
node --check auth.mjs
node --check api.mjs
node --check portal.mjs
node --check admin.mjs
git diff --check
npm audit
npm audit signatures
```
