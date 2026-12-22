# Civic Renewal campaign captive portal

A standalone campaign Wi-Fi portal in the root `Captive` folder.

## Flow

1. Users land on a manifesto page for fictional candidate **Hon. David Kariuki**, Civic Renewal Movement, Mavuno Ward.
2. They review four priorities: jobs and enterprise, water and sanitation, schools and health, and safe connected streets.
3. They answer **Yes, I support** or **No, not now**.
4. Supporters receive a free 24-hour Wi-Fi session. A “No” response records an anonymous decline and does not create a session.

No M-Pesa, card, voucher or customer-name fields are used in this flow.

## Run

```bash
./run.sh
```

With custom staff PIN:

```bash
PORT=8080 ADMIN_PIN=2468 ./run.sh
```

- Campaign portal: `http://localhost:8080/`
- Staff sign-in: `http://localhost:8080/admin`
- Default staff PIN: `2468`
- Gated sample page: `http://localhost:8080/browse`

## Staff dashboard

The dashboard is PIN protected and shows:

- Supporters currently online
- Sessions today
- Free Wi-Fi passes granted
- Anonymous “not supporting” responses
- Live session list and end-session controls
- Reset data control

A staff cookie lasts 12 hours. Eight failed PIN attempts in one minute trigger a short sign-in limit.

## Files

- `server.py` — portal state, support/decline API, captive probes and staff authentication
- `public/index.html` — manifesto and support flow
- `public/app.js` — portal state machine
- `public/styles.css` — campaign visual system
- `public/admin.html` — campaign operations dashboard
- `public/admin.css` — dashboard layout
- `public/admin.js` — dashboard polling and controls
- `public/admin-login.html` — staff PIN sign-in
- `public/browse.html` — gated sample page
- `data/state.json` — local campaign portal state

## API

- `GET /api/bootstrap` — campaign details, free pass and current session
- `GET /api/session` — current browser session
- `POST /api/connect` — create a free session after `{"support":true}`
- `POST /api/support/decline` — record an anonymous non-support response
- `POST /api/disconnect` — end the current session
- `GET /api/admin/state` — protected dashboard state
- `POST /api/admin/login` — staff sign-in
- `POST /api/admin/logout` — staff sign-out
- `POST /api/admin/reset` — restore the sample baseline
- `POST /api/admin/sessions/<id>/end` — end a supporter session

## Important note

This is a fully simulated local campaign and Wi-Fi portal. `Hon. David Kariuki` and `Civic Renewal Movement` are fictional presentation placeholders. No real political credentials, candidate affiliations or voter records are collected. Actual network blocking is not performed unless the router/firewall is configured to enforce these sessions.
