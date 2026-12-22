#!/usr/bin/env python3
"""Civic Renewal campaign captive portal — Python stdlib only."""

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
from urllib.parse import urlparse

BASE_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = BASE_DIR / "public"
DATA_DIR = BASE_DIR / "data"
STATE_FILE = DATA_DIR / "state.json"
HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8080"))

CAMPAIGN = {
    "candidate": "Hon. David Kariuki",
    "party": "Civic Renewal Movement",
    "ward": "Mavuno Ward",
    "office": "Candidate for Member of County Assembly",
    "slogan": "A stronger ward, built together.",
    "ssid": "CIVIC_RENEWAL",
}

PLANS = [{
    "id": "support",
    "name": "Supporter Wi-Fi",
    "price": 0,
    "minutes": 24 * 60,
    "durationLabel": "24 hours",
    "speed": "Free access",
    "desc": "Free community Wi-Fi for supporters.",
    "badge": "Free",
}]
PLAN_BY_ID = {plan["id"]: plan for plan in PLANS}

MIN = 60 * 1000
HOUR = 60 * MIN
DAY = 24 * HOUR
COOKIE_NAME = "civic_support_token"
TOKEN_RE = re.compile(r"^tok_[a-f0-9]{16,}$")
STAFF_COOKIE = "civic_staff"
STAFF_RE = re.compile(r"^stf_[A-Za-z0-9_-]{24,}$")
ADMIN_PIN = os.environ.get("ADMIN_PIN", "2468").strip() or "2468"
STAFF_TTL_MS = 12 * HOUR
STAFF_TOKENS = {}
ADMIN_FAILS = {}
ADMIN_MAX_FAILS = 8
ADMIN_FAIL_WINDOW_MS = 60 * 1000

_lock = threading.Lock()
STATE = {}


def now_ms():
    return int(time.time() * 1000)


def start_of_today_ms(now=None):
    dt = datetime.fromtimestamp((now or now_ms()) / 1000)
    return int(dt.replace(hour=0, minute=0, second=0, microsecond=0).timestamp() * 1000)


def today_str(now=None):
    return datetime.fromtimestamp((now or now_ms()) / 1000).strftime("%Y-%m-%d")


def new_session_token():
    return "tok_" + secrets.token_hex(16)


def new_staff_token():
    token = "stf_" + secrets.token_urlsafe(24)
    now = now_ms()
    with _lock:
        for old, exp in list(STAFF_TOKENS.items()):
            if exp <= now:
                STAFF_TOKENS.pop(old, None)
        STAFF_TOKENS[token] = now + STAFF_TTL_MS
    return token


def valid_staff_token(token):
    if not token or not STAFF_RE.match(token):
        return False
    now = now_ms()
    exp = STAFF_TOKENS.get(token)
    if exp is None:
        return False
    if exp <= now:
        STAFF_TOKENS.pop(token, None)
        return False
    return True


def make_session(*, token, plan, device, os_name, created_at, expires_at,
                 status="active", ended_at=None, support=True):
    return {
        "id": "ses_" + secrets.token_hex(5),
        "token": token,
        "support": support,
        "planId": plan["id"],
        "planName": plan["name"],
        "durationMin": plan["minutes"],
        "durationLabel": plan["durationLabel"],
        "speed": plan["speed"],
        "price": 0,
        "payment": "support",
        "device": device,
        "os": os_name,
        "status": status,
        "createdAt": int(created_at),
        "expiresAt": int(expires_at),
        "endedAt": ended_at,
    }


def make_baseline(now=None):
    now = now or now_ms()
    day_start = start_of_today_ms(now)
    plan = PLAN_BY_ID["support"]

    def clamp_start(minutes_ago):
        return max(now - minutes_ago * MIN, day_start + 45 * 1000)

    def active(device, os_name, started_min_ago, remaining_min):
        started = clamp_start(started_min_ago)
        expires = min(started + plan["minutes"] * MIN, now + remaining_min * MIN)
        return make_session(token="tok_seed_" + secrets.token_hex(12), plan=plan,
                            device=device, os_name=os_name, created_at=started,
                            expires_at=expires)

    def ended(device, os_name, started_min_ago, lasted_min):
        started = clamp_start(started_min_ago)
        ended = min(started + lasted_min * MIN, now - 20 * 1000)
        if ended <= started:
            ended = started + 1000
        return make_session(token="tok_seed_" + secrets.token_hex(12), plan=plan,
                            device=device, os_name=os_name, created_at=started,
                            expires_at=started + plan["minutes"] * MIN,
                            status="ended", ended_at=ended)

    sessions = [
        active("Android phone", "Android", 18, 23 * 60 + 42),
        active("iPhone", "iOS", 31, 22 * 60 + 29),
        active("Laptop", "Windows", 47, 23 * 60 + 13),
        ended("Android phone", "Android", 95, 52),
        ended("MacBook", "macOS", 135, 74),
        ended("Android tablet", "Android", 205, 38),
        ended("Laptop", "Linux", 310, 64),
    ]

    declines = [
        {"id": "dec_" + secrets.token_hex(4), "createdAt": now - 18 * MIN, "device": "Android phone"},
        {"id": "dec_" + secrets.token_hex(4), "createdAt": now - 42 * MIN, "device": "iPhone"},
        {"id": "dec_" + secrets.token_hex(4), "createdAt": now - 76 * MIN, "device": "Laptop"},
    ]

    return {
        "seedDate": today_str(now),
        "seededAt": now,
        "sessions": sessions,
        "declines": declines,
    }


def save_state():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    tmp = STATE_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(STATE, indent=2), encoding="utf-8")
    os.replace(tmp, STATE_FILE)


def load_state():
    global STATE
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if STATE_FILE.exists():
        try:
            raw = json.loads(STATE_FILE.read_text(encoding="utf-8"))
            if isinstance(raw, dict) and "sessions" in raw:
                raw.setdefault("declines", [])
                STATE = raw
                today = today_str()
                if raw.get("seedDate") != today:
                    STATE = make_baseline()
                    save_state()
                return
        except Exception:
            pass
    STATE = make_baseline()
    save_state()


def eff_status(session, now=None):
    now = now or now_ms()
    if session.get("status") == "active" and now >= session["expiresAt"]:
        return "expired"
    return session.get("status", "ended")


def public_session(session, now=None):
    now = now or now_ms()
    status = eff_status(session, now)
    return {
        "id": session["id"],
        "reference": session["id"].split("_")[-1].upper(),
        "support": bool(session.get("support", True)),
        "planId": session["planId"],
        "planName": session["planName"],
        "durationMin": session["durationMin"],
        "durationLabel": session["durationLabel"],
        "speed": session["speed"],
        "price": 0,
        "payment": "support",
        "device": session["device"],
        "os": session["os"],
        "status": status,
        "createdAt": session["createdAt"],
        "expiresAt": session["expiresAt"],
        "endedAt": session.get("endedAt"),
    }


def detect_device(ua):
    ua = ua or ""
    if "iPhone" in ua:
        return {"label": "iPhone", "os": "iOS", "kind": "mobile"}
    if "iPad" in ua:
        return {"label": "iPad", "os": "iPadOS", "kind": "tablet"}
    if "Android" in ua:
        return {"label": "Android phone", "os": "Android", "kind": "mobile"}
    if "Macintosh" in ua:
        return {"label": "MacBook", "os": "macOS", "kind": "laptop"}
    if "Windows" in ua:
        return {"label": "Laptop", "os": "Windows", "kind": "laptop"}
    if "Linux" in ua:
        return {"label": "Laptop", "os": "Linux", "kind": "laptop"}
    return {"label": "Mobile device", "os": "Web browser", "kind": "mobile"}


def find_session_by_token(token, now=None):
    if not token:
        return None
    for session in STATE["sessions"]:
        if hmac.compare_digest(str(session.get("token", "")), token):
            if eff_status(session, now) in ("active", "expired"):
                return session
    return None


def api_bootstrap(token, ua):
    now = now_ms()
    raw = find_session_by_token(token, now)
    session = public_session(raw, now) if raw and eff_status(raw, now) == "active" else None
    return {
        "campaign": CAMPAIGN,
        "plans": PLANS,
        "device": detect_device(ua),
        "session": session,
        "serverTime": now,
    }


def api_connect(body, token, ua):
    support = body.get("support") is True
    if not support:
        return 422, {"error": "You must choose to support the campaign to receive free Wi-Fi.", "fields": {"support": "Choose Yes to continue."}}

    now = now_ms()
    with _lock:
        existing = find_session_by_token(token, now)
        if existing and eff_status(existing, now) == "active":
            return 409, {"error": "This device is already online.", "session": public_session(existing, now)}

        device = detect_device(ua)
        plan = PLAN_BY_ID["support"]
        session = make_session(
            token=token or new_session_token(),
            plan=plan,
            device=device["label"],
            os_name=device["os"],
            created_at=now,
            expires_at=now + plan["minutes"] * MIN,
            support=True,
        )
        STATE["sessions"].append(session)
        save_state()
        return 200, {"session": public_session(session, now), "serverTime": now, "newToken": session["token"]}


def api_decline(body, ua):
    now = now_ms()
    device = detect_device(ua)
    with _lock:
        STATE.setdefault("declines", []).append({
            "id": "dec_" + secrets.token_hex(4),
            "createdAt": now,
            "device": device["label"],
        })
        save_state()
    return 200, {"declined": True, "serverTime": now}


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
        declines = [dict(d) for d in STATE.get("declines", [])]

    sessions.sort(key=lambda s: (0 if s["status"] == "active" else 1, -s["createdAt"]))
    day_start = start_of_today_ms(now)
    today_sessions = [s for s in sessions if s["createdAt"] >= day_start]
    today_declines = [d for d in declines if d["createdAt"] >= day_start]
    online = [s for s in sessions if s["status"] == "active"]

    return {
        "stats": {
            "supportersOnline": len(online),
            "sessionsToday": len(today_sessions),
            "supportGrantedToday": len(today_sessions),
            "declinesToday": len(today_declines),
            "responsesToday": len(today_sessions) + len(today_declines),
        },
        "sessions": sessions,
        "declines": declines,
        "campaign": CAMPAIGN,
        "serverTime": now,
    }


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
    with _lock:
        STATE = make_baseline()
        save_state()
    return 200, {"ok": True, "state": api_admin_state()}


class Handler(BaseHTTPRequestHandler):
    server_version = "CivicPortal/1.0"

    def log_message(self, fmt, *args):
        return

    def cookie_value(self, name):
        raw = self.headers.get("Cookie", "")
        for part in raw.split(";"):
            part = part.strip()
            if part.startswith(name + "="):
                return part.split("=", 1)[1]
        return None

    def client_ip(self):
        return self.headers.get("X-Forwarded-For", self.client_address[0]).split(",")[0].strip()

    def send_json(self, status, payload, extra_headers=None):
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(raw)))
        if extra_headers:
            for key, value in extra_headers:
                self.send_header(key, value)
        self.end_headers()
        self.wfile.write(raw)

    def redirect(self, location, status=302):
        self.send_response(status)
        self.send_header("Location", location)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def read_json(self):
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0:
            return {}
        if length > 1024 * 1024:
            raise ValueError("Request too large")
        raw = self.rfile.read(length)
        if not raw:
            return {}
        return json.loads(raw.decode("utf-8"))

    def serve_file(self, relative_path, status=200):
        path = (PUBLIC_DIR / relative_path).resolve()
        try:
            path.relative_to(PUBLIC_DIR.resolve())
        except Exception:
            self.send_error(403)
            return
        if not path.is_file():
            self.send_error(404)
            return
        raw = path.read_bytes()
        mime = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "application/javascript; charset=utf-8",
            ".svg": "image/svg+xml",
            ".woff2": "font/woff2",
        }.get(path.suffix.lower(), "application/octet-stream")
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Cache-Control", "no-store" if path.suffix == ".html" else "public, max-age=300")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def staff_valid(self):
        return valid_staff_token(self.cookie_value(STAFF_COOKIE))

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path in ("/generate_204", "/gen_204"):
            self.send_response(204)
            self.end_headers()
            return
        if path in ("/hotspot-detect.html", "/library/test/success.html", "/connecttest.txt", "/ncsi.txt"):
            if path.endswith(".txt"):
                self.send_response(200)
                self.send_header("Content-Type", "text/plain")
                self.end_headers()
                self.wfile.write(b"Microsoft NCSI")
            else:
                self.serve_file("index.html")
            return

        if path == "/admin":
            self.serve_file("admin.html" if self.staff_valid() else "admin-login.html")
            return
        if path == "/admin.html":
            self.redirect("/admin")
            return

        if path == "/browse":
            token = self.cookie_value(COOKIE_NAME)
            raw = find_session_by_token(token, now_ms())
            if not raw or eff_status(raw, now_ms()) != "active":
                self.redirect("/?redirected=1")
            else:
                self.serve_file("browse.html")
            return

        if path == "/api/bootstrap":
            token = self.cookie_value(COOKIE_NAME)
            self.send_json(200, api_bootstrap(token, self.headers.get("User-Agent", "")))
            return
        if path == "/api/session":
            token = self.cookie_value(COOKIE_NAME)
            raw = find_session_by_token(token, now_ms())
            session = public_session(raw, now_ms()) if raw else None
            self.send_json(200, {"session": session, "serverTime": now_ms()})
            return
        if path == "/api/admin/state":
            if not self.staff_valid():
                self.send_json(401, {"error": "Staff sign-in required."})
            else:
                self.send_json(200, api_admin_state())
            return

        if path == "/":
            self.serve_file("index.html")
            return

        self.serve_file(path.lstrip("/"))

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path
        try:
            body = self.read_json()
        except Exception:
            self.send_json(400, {"error": "Invalid JSON."})
            return

        if path == "/api/support/decline":
            status, payload = api_decline(body, self.headers.get("User-Agent", ""))
            self.send_json(status, payload)
            return

        if path == "/api/connect":
            token = self.cookie_value(COOKIE_NAME)
            status, payload = api_connect(body, token, self.headers.get("User-Agent", ""))
            if status == 200:
                session_token = payload["newToken"]
                secure = "; Secure" if self.headers.get("X-Forwarded-Proto") == "https" or self.headers.get("Host", "").startswith("https") else ""
                cookie = f"{COOKIE_NAME}={session_token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={24 * 60 * 60}{secure}"
                self.send_json(status, payload, [("Set-Cookie", cookie)])
            else:
                self.send_json(status, payload)
            return

        if path == "/api/disconnect":
            token = self.cookie_value(COOKIE_NAME)
            status, payload = api_disconnect(token)
            clear = f"{COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"
            self.send_json(status, payload, [("Set-Cookie", clear)])
            return

        if path == "/api/admin/login":
            ip = self.client_ip()
            now = now_ms()
            with _lock:
                recent = [ts for ts in ADMIN_FAILS.get(ip, []) if now - ts <= ADMIN_FAIL_WINDOW_MS]
                ADMIN_FAILS[ip] = recent
                if len(recent) >= ADMIN_MAX_FAILS:
                    self.send_json(429, {"error": "Too many sign-in attempts. Try again in one minute."})
                    return
            pin = str(body.get("pin", "")).strip()
            if not hmac.compare_digest(pin, ADMIN_PIN):
                with _lock:
                    ADMIN_FAILS.setdefault(ip, []).append(now)
                self.send_json(401, {"error": "Incorrect PIN."})
                return
            token = new_staff_token()
            secure = "; Secure" if self.headers.get("X-Forwarded-Proto") == "https" or self.headers.get("Host", "").startswith("https") else ""
            cookie = f"{STAFF_COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={12 * 60 * 60}{secure}"
            self.send_json(200, {"ok": True}, [("Set-Cookie", cookie)])
            return

        if path == "/api/admin/logout":
            clear = f"{STAFF_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"
            self.send_json(200, {"ok": True}, [("Set-Cookie", clear)])
            return

        if path == "/api/admin/reset":
            if not self.staff_valid():
                self.send_json(401, {"error": "Staff sign-in required."})
            else:
                status, payload = 200, api_admin_reset()
                self.send_json(status, payload)
            return

        match = re.match(r"^/api/admin/sessions/([A-Za-z0-9_]+)/end$", path)
        if match:
            if not self.staff_valid():
                self.send_json(401, {"error": "Staff sign-in required."})
            else:
                status, payload = api_admin_end_session(match.group(1))
                self.send_json(status, payload)
            return

        self.send_json(404, {"error": "Endpoint not found."})


load_state()

if __name__ == "__main__":
    print("Civic Renewal campaign portal")
    print("  Portal    http://localhost:%d/" % PORT)
    print("  Admin     http://localhost:%d/admin" % PORT)
    print("  PIN       %s" % ADMIN_PIN)
    print("  SSID      %s" % CAMPAIGN["ssid"])
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
