#!/usr/bin/env python3
import json
import os
import subprocess
import time
import urllib.request
import urllib.error

PORT = 8191
BASE = f"http://127.0.0.1:{PORT}"


def request(path, method="GET", body=None, headers=None):
    data = None if body is None else json.dumps(body).encode("utf-8")
    req_headers = {"Content-Type": "application/json"}
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=req_headers)
    try:
        with urllib.request.urlopen(req, timeout=3) as response:
            raw = response.read()
            return response.status, dict(response.headers.items()), json.loads(raw or b"null")
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        return exc.code, dict(exc.headers.items()), json.loads(raw or b"null")


def wait_for_server(process):
    for _ in range(40):
        if process.poll() is not None:
            raise RuntimeError("campaign server exited before test")
        try:
            status, _, _ = request("/api/bootstrap")
            if status == 200:
                return
        except Exception:
            pass
        time.sleep(0.1)
    raise RuntimeError("campaign server did not start")


def test_support_manifesto_flow():
    env = os.environ.copy()
    env.update({"PORT": str(PORT), "ADMIN_PIN": "2468"})
    process = subprocess.Popen(
        ["python3", "server.py"],
        cwd="/home/odallo/Desktop/Captive",
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        wait_for_server(process)

        status, _, bootstrap = request("/api/bootstrap")
        assert status == 200
        plan = next((p for p in bootstrap["plans"] if p["id"] == "support"), None)
        assert plan is not None, "support plan missing"
        assert plan["price"] == 0

        status, _, result = request("/api/connect", "POST", {"support": True})
        assert status == 200, result
        assert result["session"]["support"] is True

        status, _, result = request("/api/support/decline", "POST", {})
        assert status == 200, result
        assert result["declined"] is True

        status, _, admin = request("/api/admin/state")
        assert status == 401, admin
        print("PASS: support manifest flow, decline event, protected admin API")
    finally:
        process.terminate()
        process.wait(timeout=5)


if __name__ == "__main__":
    test_support_manifesto_flow()
