# LiveConnect Hotspot — Kenya pay-as-you-go Wi-Fi demo

A self-contained hotspot billing portal built for a Kenyan ISP / Wi-Fi hotspot operator:

1. A user joins the open **`LiveConnect_WiFi`** hotspot and lands on the payment page.
2. They choose a bundle, enter their name and email, and enter their M-Pesa phone number.
3. They approve a simulated M-Pesa prompt and are connected with a live countdown.
4. The operator sees the user, bundle, receipt and revenue live in **LiveConnect Ops**.

No card details, no real M-Pesa requests, no real network enforcement — everything runs locally on Python 3 stdlib + static HTML/CSS/JS with bundled fonts. All amounts are in **KSh**.

## Run it

```bash
./run.sh
```

Or with options:

```bash
PORT=8090 ADMIN_PIN=2468 ./run.sh
```

| URL | What it is |
| --- | --- |
| `http://localhost:8080/` | LiveConnect hotspot portal (user flow) |
| `http://localhost:8080/admin` | LiveConnect Ops sign-in (staff PIN required) → live dashboard |
| `http://localhost:8080/browse` | Sample external page, only reachable while a bundle session is active |

The default port is `8080`. Portal state is saved to `data/state.json` and resets to the sample baseline each new day. **Reset data** in the dashboard restores it instantly.

### Staff dashboard PIN

- **Default PIN:** `2468` — override with `ADMIN_PIN=yourpin ./run.sh`.
- `/admin` and every `/api/admin/*` route require a valid staff cookie (12 hours, HttpOnly, Secure over HTTPS).
- Use **Sign out** in the dashboard header to end the staff session.
- After 8 wrong PIN attempts in a minute from the same address, sign-in pauses for one minute.
- This is demo-grade protection, not production authentication.

### Bundles

| Bundle | Price | Duration | Speed |
| --- | --- | --- | --- |
| 30 Minutes | KSh 5 | 30 minutes | 5 Mbps |
| 1 Hour | KSh 10 | 1 hour | 5 Mbps |
| 2 Hours | KSh 30 | 2 hours | 10 Mbps |
| 12 Hours | KSh 50 | 12 hours | 10 Mbps |
| Day Pass | KSh 100 | 24 hours | 10 Mbps |
| Week Pass | KSh 300 | 7 days | 15 Mbps |

Sample vouchers (one-time): `LIVE20` (1 Hour), `LIVE100` (Day Pass), `LIVE300` (Week Pass).

Seed baseline at reset: 3 users online, 7 sessions today, revenue **KSh 630**, 3 vouchers available.

## What's simulated vs real

- **Real here:** the full portal flow, M-Pesa number validation/formatting, session creation and timing, active/ended sessions, voucher checks, staff PIN protection, the live operator dashboard and JSON persistence.
- **Simulated here:** the M-Pesa STK prompt (`Confirm payment` plays the approval), receipts are mock codes, the "Till" is a demo number, and no real internet access is granted or blocked. `/browse` is a sample walled-garden page gated by an active session.
- **Needed for a real hotspot deployment:** a router running a captive portal (e.g. MikroTik Hotspot), Safaricom Daraja M-Pesa integration, a public HTTPS server/database, and real MAC/IP session enforcement in the router firewall. Then update the ticker/portal copy and policies for your registered operator details.

## Demo script (about 2 minutes)

1. Open the portal on a phone or laptop. Pick **Day Pass – KSh 100** and press **Continue — KSh 100**.
2. Fill in name and email, keep the M-Pesa number (it is prefilled with `0712 345 678`), tick the terms and press **Pay KSh 100 with M-Pesa**.
3. Show the **Check your phone** M-Pesa prompt. Press **Cancel and go back** once to show details are preserved, then go forward again and press the green **Confirm payment** button.
4. Watch the live **Connecting you…** steps, then the **You're online** screen with a running countdown.
5. Open a second window on `/admin` and sign in with the staff PIN. The new user appears in Live sessions with their M-Pesa receipt, **Users online** and **Revenue today** jump, and the hourly chart grows. Press **End** to disconnect them live.
6. Back on the portal tab, demonstrate a voucher under **Have a voucher code?** (e.g. `LIVE20`), then use **Reset data** in the dashboard to restore the clean baseline.

## Files

```
server.py            Python 3 stdlib server: plans, M-Pesa validation, sessions, vouchers, staff auth, JSON state
run.sh               Launch helper (PORT / ADMIN_PIN env vars)
public/
  index.html         LiveConnect hotspot portal
  styles.css         Base component styles
  hotspot.css        LiveConnect navy/blue/green theme overrides
  app.js             Portal client state machine (bundle → details → M-Pesa → connect)
  admin.html         LiveConnect Ops dashboard (served after staff sign-in)
  admin-login.html   Staff PIN sign-in page
  admin.css          Dashboard layout
  admin.js           Dashboard rendering + polling + actions
  browse.html        Gated sample external site
  favicon.svg        LiveConnect icon
  fonts/             Bundled DM Sans + Fraunces woff2 files
data/state.json      Saved demo state (generated on first run)
```

## API quick reference

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/bootstrap` | Bundles, device hints, current session |
| `GET` | `/api/session` | Current browser session |
| `POST` | `/api/vouchers/check` | Validate a voucher `{code}` |
| `POST` | `/api/connect` | Create a session (M-Pesa or voucher) |
| `POST` | `/api/disconnect` | End this browser's session |
| `GET` | `/api/admin/state` | Dashboard stats, sessions, vouchers (staff cookie required) |
| `POST` | `/api/admin/login` | Staff sign-in `{pin}` — sets staff cookie |
| `POST` | `/api/admin/logout` | Staff sign-out — clears staff cookie |
| `POST` | `/api/admin/vouchers` | Generate a voucher `{planId}` (staff cookie required) |
| `POST` | `/api/admin/sessions/<id>/end` | End a user session (staff cookie required) |
| `POST` | `/api/admin/reset` | Restore the sample baseline (staff cookie required) |

Captive-portal OS probes are also served at `/generate_204`, `/hotspot-detect.html`, `/connecttest.txt` and `/ncsi.txt`.

## Sharing a live link

For a remote presenter, run the server and place a tunnel in front of it:

```bash
cloudflared tunnel --url http://localhost:8090
```

Share the resulting `https://….trycloudflare.com` link and the staff PIN separately. A free quick-tunnel link stays live only while the server and tunnel processes stay running on this machine. For a permanent URL, deploy the folder to any host that runs Python 3 (there are no third-party dependencies).
