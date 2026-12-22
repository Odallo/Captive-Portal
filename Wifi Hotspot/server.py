#!/usr/bin/env python3
"""LiveConnect Hotspot — demo hotspot billing portal server (Python stdlib only).

Routes
------
GET  /                       Captive portal
GET  /admin                  Staff dashboard
GET  /browse                 Simulated external site (gated by an active session)
GET  /api/bootstrap          Plans, device info, current session
GET  /api/session            Current session for this browser
POST /api/vouchers/check     Validate a voucher code
POST /api/connect            Create a session (free / M-Pesa demo / voucher)
POST /api/disconnect         End this browser's session
GET  /api/admin/state        Everything the staff dashboard needs
POST /api/admin/vouchers     Generate a new voucher code
POST /api/admin/sessions/<id>/end   End a user session
POST /api/admin/reset        Restore the demo baseline
GET  /generate_204, /hotspot-detect.html, /connecttest.txt, /ncsi.txt
                             Simulated OS captive-portal probe endpoints
"""

import hmac
import json
import os
import re
import secrets
import threading
import time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = BASE_DIR / "public"
DATA_DIR = BASE_DIR / "data"
STATE_FILE = DATA_DIR / "state.json"
HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8080"))

PLANS = [
    {
        "id": "min30",
        "name": "30 Minutes",
        "price": 5,
        "minutes": 30,
        "durationLabel": "30 minutes",
        "speed": "5 Mbps",
        "desc": "Quick check — messages, maps or a short call.",
        "badge": None,
    },
    {
        "id": "hour",
        "name": "1 Hour",
        "price": 10,
        "minutes": 60,
        "durationLabel": "1 hour",
        "speed": "5 Mbps",
        "desc": "Quick browse, WhatsApp and email.",
        "badge": None,
    },
    {
        "id": "twohour",
        "name": "2 Hours",
        "price": 30,
        "minutes": 2 * 60,
        "durationLabel": "2 hours",
        "speed": "10 Mbps",
        "desc": "Study, stream or work for a couple of hours.",
        "badge": None,
    },
    {
        "id": "twelvehour",
        "name": "12 Hours",
        "price": 50,
        "minutes": 12 * 60,
        "durationLabel": "12 hours",
        "speed": "10 Mbps",
        "desc": "A half-day bundle for work, classes or streaming.",
        "badge": None,
    },
    {
        "id": "day",
        "name": "Day Pass",
        "price": 100,
        "minutes": 24 * 60,
        "durationLabel": "24 hours",
        "speed": "10 Mbps",
        "desc": "A full day of browsing, socials and streaming.",
        "badge": "Most popular",
    },
    {
        "id": "week",
        "name": "Week Pass",
        "price": 300,
        "minutes": 7 * 24 * 60,
        "durationLabel": "7 days",
        "speed": "15 Mbps",
        "desc": "Best value for regular home or hostel use.",
        "badge": "Best value",
    },
]
PLAN_BY_ID = {p["id"]: p for p in PLANS}

MIN = 60 * 1000
HOUR = 60 * MIN
DAY = 24 * HOUR
COOKIE_NAME = "liveconnect_token"
TOKEN_RE = re.compile(r"^tok_[a-f0-9]{16,}$")

# Staff dashboard protection (simple PIN + short-lived staff cookie).
STAFF_COOKIE = "liveconnect_staff"
STAFF_RE = re.compile(r"^stf_[A-Za-z0-9_-]{24,}$")
ADMIN_PIN = os.environ.get("ADMIN_PIN", "2468").strip() or "2468"
STAFF_TTL_MS = 12 * HOUR
STAFF_TOKENS = {}       # staff token -> expiry (ms)
ADMIN_FAILS = {}        # client IP -> [failure timestamps (ms)]
ADMIN_MAX_FAILS = 8
ADMIN_FAIL_WINDOW_MS = 60 * 1000

_lock = threading.Lock()
STATE = {}


# --------------------------------------------------------------------------
# Time helpers
# --------------------------------------------------------------------------

def now_ms():
    return int(time.time() * 1000)


def start_of_today_ms(now=None):
    dt = datetime.fromtimestamp((now or now_ms()) / 1000)
    return int(dt.replace(hour=0, minute=0, second=0, microsecond=0).timestamp() * 1000)


def today_str(now=None):
    return datetime.fromtimestamp((now or now_ms()) / 1000).strftime("%Y-%m-%d")


# --------------------------------------------------------------------------
# Staff authentication helpers
# --------------------------------------------------------------------------

def new_staff_token():
    token = "stf_" + secrets.token_urlsafe(24)
    now = now_ms()
    with _lock:
        for old, exp in list(STAFF_TOKENS.items()):
            if exp <= now:
                STAFF_TOKENS.pop(old, None)
        STAFF_TOKENS[token] = now + STAFF_TTL_MS
    return token


def staff_token_valid(token):
    if not token or not STAFF_RE.match(token):
        return False
    now = now_ms()
    with _lock:
        exp = STAFF_TOKENS.get(token)
        if exp is None:
            return False
        if exp <= now:
            STAFF_TOKENS.pop(token, None)
            return False
        return True


def revoke_staff_token(token):
    if token:
        with _lock:
            STAFF_TOKENS.pop(token, None)


def admin_login_throttled(ip):
    now = now_ms()
    with _lock:
        fails = [t for t in ADMIN_FAILS.get(ip, []) if now - t < ADMIN_FAIL_WINDOW_MS]
        if fails:
            ADMIN_FAILS[ip] = fails
        else:
            ADMIN_FAILS.pop(ip, None)
        return len(fails) >= ADMIN_MAX_FAILS


def record_admin_fail(ip):
    with _lock:
        ADMIN_FAILS.setdefault(ip, []).append(now_ms())


def clear_admin_fails(ip):
    with _lock:
        ADMIN_FAILS.pop(ip, None)


# --------------------------------------------------------------------------
# Data model / persistence
# --------------------------------------------------------------------------

def make_receipt():
    """Mock Safaricom-style M-Pesa confirmation code (demo only)."""
    letters = "ABCDEFGHJKLMNPQRSTUVWXYZ"
    alnum = letters + "0123456789"
    return secrets.choice(letters) + "".join(secrets.choice(alnum) for _ in range(9))


def normalize_kenyan_phone(raw):
    """Return a Safaricom M-Pesa number as 2547XXXXXXXX / 2541XXXXXXXX, or None."""
    digits = re.sub(r"\D", "", str(raw or ""))
    if len(digits) == 10 and digits[0] == "0" and digits[1] in "71":
        digits = "254" + digits[1:]
    elif len(digits) == 9 and digits[0] in "71":
        digits = "254" + digits
    if len(digits) == 12 and digits.startswith("254") and digits[3] in "71":
        return digits
    return None


def format_kenyan_phone(canonical):
    """254712345678 -> 0712 345 678 for friendly display."""
    local = "0" + canonical[3:]
    return "%s %s %s" % (local[:4], local[4:7], local[7:])


def _session(*, token, name, email, plan, price, payment, device, os_name,
             created_at, expires_at, status="active", ended_at=None,
             voucher=None, mpesa_phone=None, mpesa_receipt=None):
    return {
        "id": "ses_" + secrets.token_hex(4),
        "token": token,
        "name": name,
        "email": email,
        "planId": plan["id"],
        "planName": plan["name"],
        "durationMin": plan["minutes"],
        "durationLabel": plan["durationLabel"],
        "speed": plan["speed"],
        "price": price,
        "payment": payment,
        "voucher": voucher,
        "mpesaPhone": mpesa_phone,
        "mpesaReceipt": mpesa_receipt,
        "device": device,
        "os": os_name,
        "status": status,
        "createdAt": int(created_at),
        "expiresAt": int(expires_at),
        "endedAt": ended_at,
    }


def make_baseline(now=None):
    """Seed a believable mid-day snapshot so the demo never looks empty."""
    now = now or now_ms()
    day_start = start_of_today_ms(now)

    def clamp_start(ms_ago):
        return max(now - ms_ago, day_start + 45 * 1000)

    def active(name, email, plan_id, price, payment, device, os_name,
               started_min_ago, remaining_min, mpesa_phone=None, mpesa_receipt=None):
        plan = PLAN_BY_ID[plan_id]
        started = clamp_start(started_min_ago * MIN)
        ended_ts = min(started + plan["minutes"] * MIN, now + remaining_min * MIN)
        return _session(
            token="tok_seed_" + secrets.token_hex(10), name=name, email=email,
            plan=plan, price=price, payment=payment, device=device,
            os_name=os_name, created_at=started, expires_at=ended_ts,
            mpesa_phone=mpesa_phone, mpesa_receipt=mpesa_receipt,
        )

    def finished(name, email, plan_id, price, payment, device, os_name,
                 started_min_ago, lasted_min, mpesa_phone=None, mpesa_receipt=None):
        plan = PLAN_BY_ID[plan_id]
        started = clamp_start(started_min_ago * MIN)
        ended_ts = min(started + lasted_min * MIN, now - 20 * 1000)
        if ended_ts <= started:
            ended_ts = started + 1000
        return _session(
            token="tok_seed_" + secrets.token_hex(10), name=name, email=email,
            plan=plan, price=price, payment=payment, device=device,
            os_name=os_name, created_at=started, expires_at=started + plan["minutes"] * MIN,
            status="ended", ended_at=int(ended_ts),
            mpesa_phone=mpesa_phone, mpesa_receipt=mpesa_receipt,
        )

    sessions = [
        active("Maya Chen", "maya.chen@example.com", "day", 100, "mpesa",
               "MacBook Air", "macOS", 95, 22 * 60 + 25, "0712 345 678", "SJ89K2LM7Q"),
        active("Priya Nair", "priya.nair@example.com", "week", 300, "mpesa",
               "Pixel 9", "Android", 130, 6 * 24 * 60 + 22 * 60 + 52, "0722 118 904", "QK47M2P8XA"),
        active("Liam O'Connor", "liam.oc@example.com", "hour", 10, "mpesa",
               "iPhone 15", "iOS", 12, 46, "0790 556 118", "LM20H7R4KD"),
        finished("Sofia Reyes", "sofia.reyes@example.com", "day", 100, "mpesa",
                 "MacBook Pro", "macOS", 240, 46, "0701 223 344", "QW83NB5XZK"),
        finished("Noah Williams", "noah.w@example.com", "day", 100, "mpesa",
                 "Windows PC", "Windows", 320, 55, "0790 556 118", "KL29CV7RTM"),
        finished("Emma Laurent", "emma.laurent@example.com", "hour", 10, "mpesa",
                 "iPad", "iPadOS", 75, 30, "0711 204 663", "EM20H3T9PC"),
        finished("Jonas Weber", "jonas.weber@example.com", "hour", 10, "mpesa",
                 "Android phone", "Android", 190, 24, "0729 840 215", "JN20H6W2QB"),
    ]

    def voucher(code, plan_id, created_at):
        return {
            "code": code,
            "planId": plan_id,
            "status": "available",
            "createdAt": int(created_at),
            "redeemedAt": None,
            "redeemedBy": None,
        }

    vouchers = [
        voucher("LIVE20", "hour", now - 3 * HOUR),
        voucher("LIVE100", "day", now - 3 * HOUR),
        voucher("LIVE300", "week", now - 3 * HOUR),
    ]

    return {
        "seedDate": today_str(now),
        "seededAt": now,
        "sessions": sessions,
        "vouchers": vouchers,
    }


def save_state():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    tmp = STATE_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(STATE, indent=2), encoding="utf-8")
    os.replace(tmp, STATE_FILE)


def load_state():
    global STATE
    fresh = None
    if STATE_FILE.exists():
        try:
            data = json.loads(STATE_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict) and data.get("seedDate") == today_str():
                fresh = data
        except (OSError, ValueError):
            fresh = None
    if fresh is None:
        fresh = make_baseline()
        STATE = fresh
        save_state()
    else:
        STATE = fresh
        # Recover from an uncleanly written file.
        STATE.setdefault("sessions", [])
        STATE.setdefault("vouchers", [])


def eff_status(session, now=None):
    if session["status"] == "active" and (now or now_ms()) >= session["expiresAt"]:
        return "expired"
    return session["status"]


def public_session(session, now=None):
    now = now or now_ms()
    status = eff_status(session, now)
    return {
        "id": session["id"],
        "reference": session["id"].split("_")[-1].upper(),
        "name": session["name"],
        "email": session["email"],
        "planId": session["planId"],
        "planName": session["planName"],
        "durationMin": session["durationMin"],
        "durationLabel": session["durationLabel"],
        "speed": session["speed"],
        "price": session["price"],
        "payment": session["payment"],
        "voucher": session.get("voucher"),
        "mpesaPhone": session.get("mpesaPhone"),
        "mpesaReceipt": session.get("mpesaReceipt"),
        "device": session["device"],
        "os": session["os"],
        "status": status,
        "createdAt": session["createdAt"],
        "expiresAt": session["expiresAt"],
        "endedAt": session["endedAt"],
        "remainingMs": max(0, session["expiresAt"] - now) if status == "active" else 0,
    }


def find_session_by_token(token, now=None):
    if not token:
        return None
    now = now or now_ms()
    best = None
    for s in STATE["sessions"]:
        if s["token"] != token:
            continue
        if best is None or s["createdAt"] >= best["createdAt"]:
            best = s
    return best


# --------------------------------------------------------------------------
# Device detection
# --------------------------------------------------------------------------

def detect_device(ua):
    ua = ua or ""
    if "iPhone" in ua:
        return {"label": "iPhone", "os": "iOS", "kind": "phone"}
    if "iPad" in ua:
        return {"label": "iPad", "os": "iPadOS", "kind": "tablet"}
    if "Android" in ua:
        if "Mobile" in ua:
            return {"label": "Android phone", "os": "Android", "kind": "phone"}
        return {"label": "Android tablet", "os": "Android", "kind": "tablet"}
    if "Macintosh" in ua or "Mac OS X" in ua:
        return {"label": "Mac", "os": "macOS", "kind": "laptop"}
    if "Windows" in ua:
        return {"label": "Windows PC", "os": "Windows", "kind": "laptop"}
    if "CrOS" in ua:
        return {"label": "Chromebook", "os": "ChromeOS", "kind": "laptop"}
    if "Linux" in ua:
        return {"label": "Linux computer", "os": "Linux", "kind": "laptop"}
    return {"label": "This device", "os": "Web browser", "kind": "laptop"}


# --------------------------------------------------------------------------
# API handlers
# --------------------------------------------------------------------------

def api_bootstrap(token, ua):
    now = now_ms()
    with _lock:
        raw = find_session_by_token(token, now)
        session = public_session(raw, now) if raw else None
    return {
        "plans": PLANS,
        "device": detect_device(ua),
        "session": session,
        "serverTime": now,
    }


def api_check_voucher(body):
    code = str(body.get("code", "")).strip().upper()
    if not code:
        return 422, {"error": "Enter a voucher code first.", "field": "voucher"}
    with _lock:
        voucher = next((v for v in STATE["vouchers"] if v["code"] == code), None)
        if not voucher:
            return 404, {"error": "We don't recognise that code. Check the spelling and try again."}
        if voucher["status"] != "available":
            return 409, {"error": "That voucher has already been used."}
        plan = PLAN_BY_ID.get(voucher["planId"])
        if not plan:
            return 400, {"error": "That voucher isn't valid for any current pass."}
        return 200, {
            "voucher": {
                "code": voucher["code"],
                "plan": plan,
                "price": 0,
            }
        }


def api_connect(body, token, ua):
    name = str(body.get("name", "")).strip()
    email = str(body.get("email", "")).strip()
    voucher_code = str(body.get("voucher") or "").strip().upper()
    plan_id = str(body.get("planId") or "").strip()
    terms = bool(body.get("terms"))
    mpesa_canonical = normalize_kenyan_phone(body.get("mpesaPhone"))

    fields = {}
    if len(name) < 2:
        fields["name"] = "Please enter your full name."
    if not re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]{2,}$", email):
        fields["email"] = "Enter a valid email address, like alex@example.com."
    if not terms:
        fields["terms"] = "Please accept the Acceptable Use Policy to continue."

    now = now_ms()
    with _lock:
        existing = find_session_by_token(token, now)
        if existing and eff_status(existing, now) == "active":
            return 409, {"error": "This device is already online.", "session": public_session(existing, now)}

        voucher = None
        if voucher_code:
            voucher = next((v for v in STATE["vouchers"] if v["code"] == voucher_code), None)
            if not voucher:
                fields["voucher"] = "We don't recognise that code."
            elif voucher["status"] != "available":
                fields["voucher"] = "That voucher has already been used."
            else:
                plan = PLAN_BY_ID.get(voucher["planId"])
                if not plan:
                    fields["voucher"] = "That voucher isn't valid for any current pass."
        else:
            plan = PLAN_BY_ID.get(plan_id)
            if not plan:
                fields["planId"] = "Please choose a bundle."

        payment = "voucher"
        price = 0
        mpesa_phone = None
        mpesa_receipt = None

        if plan and not voucher_code:
            if plan["price"] > 0:
                payment = "mpesa"
                price = plan["price"]
                if not mpesa_canonical:
                    fields["mpesaPhone"] = "Enter your M-Pesa number, like 0712 345 678."
                else:
                    mpesa_phone = format_kenyan_phone(mpesa_canonical)
                    mpesa_receipt = make_receipt()
            else:
                payment = "free"
                price = 0

        if fields:
            first = next(iter(fields.values()))
            return 422, {"error": first, "fields": fields}

        device = detect_device(ua)
        session = _session(
            token=token, name=name, email=email, plan=plan, price=price,
            payment=payment, device=device["label"], os_name=device["os"],
            created_at=now, expires_at=now + plan["minutes"] * MIN,
            voucher=voucher["code"] if voucher else None,
            mpesa_phone=mpesa_phone, mpesa_receipt=mpesa_receipt,
        )
        STATE["sessions"].append(session)
        if voucher:
            voucher["status"] = "redeemed"
            voucher["redeemedAt"] = now
            voucher["redeemedBy"] = name
        save_state()
        return 200, {"session": public_session(session, now), "serverTime": now}


def api_disconnect(token):
    now = now_ms()
    with _lock:
        session = find_session_by_token(token, now)
        if not session or eff_status(session, now) != "active":
            return 200, {"ok": True, "session": public_session(session, now) if session else None}
        session["status"] = "ended"
        session["endedAt"] = now
        save_state()
        return 200, {"ok": True, "session": public_session(session, now), "serverTime": now}


def api_admin_state():
    now = now_ms()
    with _lock:
        sessions = [public_session(s, now) for s in STATE["sessions"]]
        vouchers = [dict(v) for v in STATE["vouchers"]]

    sessions.sort(key=lambda s: (0 if s["status"] == "active" else 1, -s["createdAt"]))
    vouchers.sort(key=lambda v: (0 if v["status"] == "available" else 1, -v["createdAt"]))

    day_start = start_of_today_ms(now)
    today = [s for s in sessions if s["createdAt"] >= day_start]
    online = [s for s in sessions if s["status"] == "active"]
    revenue = sum(s["price"] for s in today)
    redeemed = [v for v in vouchers if v["status"] == "redeemed"]

    return {
        "stats": {
            "onlineNow": len(online),
            "sessionsToday": len(today),
            "revenueToday": round(revenue, 2),
            "vouchersAvailable": sum(1 for v in vouchers if v["status"] == "available"),
            "vouchersRedeemed": len(redeemed),
            "vouchersTotal": len(vouchers),
        },
        "sessions": sessions,
        "vouchers": vouchers,
        "plans": PLANS,
        "serverTime": now,
    }


def api_admin_create_voucher(body):
    plan_id = str(body.get("planId") or "").strip()
    plan = PLAN_BY_ID.get(plan_id)
    if not plan:
        return 400, {"error": "Choose a bundle for the voucher."}

    alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
    now = now_ms()
    with _lock:
        existing = {v["code"] for v in STATE["vouchers"]}
        for _ in range(50):
            code = "LC-" + "".join(secrets.choice(alphabet) for _ in range(4))
            if code not in existing:
                break
        voucher = {
            "code": code,
            "planId": plan["id"],
            "status": "available",
            "createdAt": now,
            "redeemedAt": None,
            "redeemedBy": None,
        }
        STATE["vouchers"].insert(0, voucher)
        save_state()
    return 200, {"voucher": voucher, "plan": plan}


def api_admin_end_session(session_id):
    now = now_ms()
    with _lock:
        session = next((s for s in STATE["sessions"] if s["id"] == session_id), None)
        if not session:
            return 404, {"error": "Session not found."}
        if session["status"] == "active":
            session["status"] = "ended"
            session["endedAt"] = now
            save_state()
        return 200, {"ok": True, "session": public_session(session, now)}


def api_admin_reset():
    global STATE
    now = now_ms()
    with _lock:
        STATE = make_baseline(now)
        save_state()
    return 200, {"ok": True, "serverTime": now}


# --------------------------------------------------------------------------
# HTTP server
# --------------------------------------------------------------------------

MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".json": "application/json; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
}


class Handler(BaseHTTPRequestHandler):
    server_version = "LiveConnectPortal/1.0"
    protocol_version = "HTTP/1.1"

    # -- plumbing ---------------------------------------------------------
    def log_message(self, fmt, *args):
        if os.environ.get("QUIET"):
            return
        print("[%s] %s" % (time.strftime("%H:%M:%S"), fmt % args))

    def _cookie_token(self):
        raw = self.headers.get("Cookie", "")
        for part in raw.split(";"):
            if "=" not in part:
                continue
            k, v = part.strip().split("=", 1)
            if k == COOKIE_NAME and TOKEN_RE.match(v):
                return v
        return None

    def _staff_cookie_token(self):
        raw = self.headers.get("Cookie", "")
        for part in raw.split(";"):
            if "=" not in part:
                continue
            k, v = part.strip().split("=", 1)
            if k == STAFF_COOKIE and STAFF_RE.match(v):
                return v
        return None

    def _staff_authorized(self):
        return staff_token_valid(self._staff_cookie_token())

    def _client_ip(self):
        forwarded = self.headers.get("X-Forwarded-For", "")
        if forwarded:
            return forwarded.split(",")[0].strip()
        return self.client_address[0] if self.client_address else "unknown"

    def _staff_cookie_header(self, token, max_age):
        header = "%s=%s; Path=/; HttpOnly; SameSite=Lax; Max-Age=%d" % (
            STAFF_COOKIE, token, max_age,
        )
        if self.headers.get("X-Forwarded-Proto", "").lower() == "https":
            header += "; Secure"
        return header

    def _token(self, create=True):
        token = self._cookie_token()
        if token:
            return token
        if not create:
            return None
        token = "tok_" + secrets.token_hex(12)
        self._set_cookie = token
        return token

    def _send(self, status, body=b"", content_type="text/plain; charset=utf-8",
              headers=None):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(status)
        if content_type:
            self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if getattr(self, "_set_cookie", None):
            self.send_header(
                "Set-Cookie",
                "%s=%s; Path=/; Max-Age=%d; SameSite=Lax" % (COOKIE_NAME, self._set_cookie, 30 * 24 * 3600),
            )
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD" and body:
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def _json(self, status, obj, headers=None):
        body = json.dumps(obj).encode("utf-8")
        self._send(status, body, "application/json; charset=utf-8", headers)

    def _read_json(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return {}
        if length <= 0 or length > 64 * 1024:
            return {}
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
            return data if isinstance(data, dict) else {}
        except (ValueError, UnicodeDecodeError):
            return {}

    def _serve_static(self, rel_path):
        try:
            target = (PUBLIC_DIR / rel_path).resolve()
        except OSError:
            return self._send(404, "Not found")
        if not target.is_relative_to(PUBLIC_DIR) or not target.is_file():
            return self._send(404, "Not found")
        content_type = MIME.get(target.suffix.lower(), "application/octet-stream")
        try:
            body = target.read_bytes()
        except OSError:
            return self._send(404, "Not found")
        self._send(200, body, content_type)

    def _redirect(self, location):
        self._send(302, "", None, {"Location": location})

    # -- routing ----------------------------------------------------------
    def do_GET(self):
        self._set_cookie = None
        path = self.path.split("?", 1)[0]

        if path == "/api/bootstrap":
            token = self._token(create=True)
            return self._json(200, api_bootstrap(token, self.headers.get("User-Agent", "")))
        if path == "/api/session":
            token = self._token(create=True)
            now = now_ms()
            with _lock:
                raw = find_session_by_token(token, now)
                session = public_session(raw, now) if raw else None
            return self._json(200, {"session": session, "serverTime": now})
        if path == "/api/admin/state":
            if not self._staff_authorized():
                return self._json(401, {"error": "Staff sign-in required."})
            return self._json(200, api_admin_state())

        if path == "/":
            self._token(create=True)
            return self._serve_static("index.html")
        if path in ("/admin", "/admin/"):
            if not self._staff_authorized():
                return self._serve_static("admin-login.html")
            return self._serve_static("admin.html")
        if path in ("/admin.html", "/admin-login.html"):
            return self._redirect("/admin")
        if path in ("/browse", "/browse/"):
            token = self._token(create=True)
            now = now_ms()
            with _lock:
                raw = find_session_by_token(token, now)
                active = raw is not None and eff_status(raw, now) == "active"
            if not active:
                return self._redirect("/?redirected=1")
            return self._serve_static("browse.html")

        # Simulated OS captive-portal probes.
        if path in ("/generate_204", "/gen_204"):
            if self._has_active_session():
                return self._send(204, b"", None)
            return self._redirect("/?from=detect")
        if path == "/hotspot-detect.html":
            if self._has_active_session():
                return self._send(200, "<HTML><HEAD><TITLE>Success</TITLE></HEAD><BODY>Success</BODY></HTML>", "text/html; charset=utf-8")
            return self._redirect("/?from=detect")
        if path == "/connecttest.txt":
            if self._has_active_session():
                return self._send(200, "Microsoft Connect Test", "text/plain; charset=utf-8")
            return self._redirect("/?from=detect")
        if path == "/ncsi.txt":
            if self._has_active_session():
                return self._send(200, "Microsoft NCSI", "text/plain; charset=utf-8")
            return self._redirect("/?from=detect")

        if path == "/favicon.ico":
            return self._serve_static("favicon.svg")

        rel = path.lstrip("/")
        if ".." in Path(rel).parts:
            return self._send(404, "Not found")
        return self._serve_static(rel)

    def _has_active_session(self):
        token = self._token(create=True)
        now = now_ms()
        with _lock:
            raw = find_session_by_token(token, now)
            return raw is not None and eff_status(raw, now) == "active"

    def do_HEAD(self):
        return self.do_GET()

    def do_POST(self):
        self._set_cookie = None
        path = self.path.split("?", 1)[0]
        body = self._read_json()

        if path == "/api/vouchers/check":
            status, payload = api_check_voucher(body)
            return self._json(status, payload)
        if path == "/api/connect":
            token = self._token(create=True)
            status, payload = api_connect(body, token, self.headers.get("User-Agent", ""))
            return self._json(status, payload)
        if path == "/api/disconnect":
            token = self._token(create=True)
            status, payload = api_disconnect(token)
            return self._json(status, payload)
        if path == "/api/admin/login":
            ip = self._client_ip()
            if admin_login_throttled(ip):
                return self._json(429, {"error": "Too many attempts. Wait a minute and try again."})
            pin = str(body.get("pin") or "").strip()
            if not pin or not hmac.compare_digest(pin, ADMIN_PIN):
                record_admin_fail(ip)
                time.sleep(0.35)
                return self._json(401, {"error": "Incorrect PIN. Check the PIN and try again."})
            clear_admin_fails(ip)
            token = new_staff_token()
            headers = {"Set-Cookie": self._staff_cookie_header(token, int(STAFF_TTL_MS / 1000))}
            return self._json(200, {"ok": True}, headers)
        if path == "/api/admin/logout":
            revoke_staff_token(self._staff_cookie_token())
            headers = {"Set-Cookie": self._staff_cookie_header("", 0)}
            return self._json(200, {"ok": True}, headers)

        if path.startswith("/api/admin/"):
            if not self._staff_authorized():
                return self._json(401, {"error": "Staff sign-in required."})

        if path == "/api/admin/vouchers":
            status, payload = api_admin_create_voucher(body)
            return self._json(status, payload)
        if path == "/api/admin/reset":
            status, payload = api_admin_reset()
            return self._json(status, payload)
        m = re.match(r"^/api/admin/sessions/([A-Za-z0-9_]+)/end$", path)
        if m:
            status, payload = api_admin_end_session(m.group(1))
            return self._json(status, payload)

        return self._json(404, {"error": "Not found"})


def main():
    global STATE
    load_state()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    print("")
    print("  LiveConnect Hotspot — demo hotspot portal")
    print("  ─────────────────────────────────────────────")
    print("  Hotspot portal http://localhost:%d/" % PORT)
    print("  Staff console  http://localhost:%d/admin  (staff PIN required)" % PORT)
    print("  Redirect demo  http://localhost:%d/browse  (no pass → portal)" % PORT)
    print("  Vouchers       LIVE20 · LIVE100 · LIVE300")
    print("  Payments       M-Pesa demo prompts (simulated, nothing charged)")
    print("  Press Ctrl+C to stop")
    print("")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n  Stopped.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
