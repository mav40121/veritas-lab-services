#!/usr/bin/env python3
"""
Receipt for scripts/training-videos-upload.py's two guards (TV1 security review, 2026-12-06):
  1. a --base that isn't this computer must be https (and needs --go), checked before anything is sent;
  2. a redirect is never followed: the upload fails and stops, and the x-admin-secret header never reaches the address the
     redirect names. The control shows Python's default opener WOULD carry the header there, so the check bites.
Two throwaway HTTP servers on 127.0.0.1 (ports 5292 and 5293 by default; TV_GUARD_PORTS="a,b" to change): one answers every
POST with a 302 to the other, which records what reaches it. The video is a few hundred made-up bytes; nothing leaves this
computer. Run: python scripts/verify-training-videos-upload-guard.py
"""
import contextlib
import http.server
import importlib.util
import io
import os
import struct
import sys
import tempfile
import threading
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("tv_upload", os.path.join(HERE, "training-videos-upload.py"))
up = importlib.util.module_from_spec(spec)
spec.loader.exec_module(up)

failures = 0


def check(name, cond, detail=""):
    global failures
    print(f"{'PASS' if cond else 'FAIL'}  {name}{'  :: ' + detail if (not cond and detail) else ''}")
    if not cond:
        failures += 1


def box(kind, payload):
    return struct.pack(">I", 8 + len(payload)) + kind + payload


def made_up_mp4():
    ftyp = box(b"ftyp", b"isom" + b"\x00\x00\x02\x00" + b"isomiso2mp41")
    mvhd = bytearray(100)
    mvhd[12:16] = struct.pack(">I", 1000)
    mvhd[16:20] = struct.pack(">I", 3000)
    return ftyp + box(b"moov", box(b"mvhd", bytes(mvhd))) + box(b"mdat", b"\x41" * 400)


def run(argv):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        code = up.main(argv)
    return code, out.getvalue()


ports = [int(p) for p in os.environ.get("TV_GUARD_PORTS", "5292,5293").split(",")]
seen = {"redirector": [], "catcher": []}


def handler(name, redirect_to=None):
    class H(http.server.BaseHTTPRequestHandler):
        def _any(self):
            n = int(self.headers.get("Content-Length") or 0)
            if n:
                self.rfile.read(n)
            seen[name].append({"method": self.command, "path": self.path, "secret": self.headers.get("x-admin-secret")})
            if redirect_to:
                self.send_response(302)
                self.send_header("Location", redirect_to)
                self.send_header("Content-Length", "0")
                self.end_headers()
            else:
                body = b'{"action":"create","dryRun":true}'
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        do_POST = do_GET = _any

        def log_message(self, *a):
            pass

    return H


catcher = http.server.HTTPServer(("127.0.0.1", ports[1]), handler("catcher"))
redirector = http.server.HTTPServer(("127.0.0.1", ports[0]), handler("redirector", f"http://127.0.0.1:{ports[1]}/api/admin/training-videos"))
for s in (catcher, redirector):
    threading.Thread(target=s.serve_forever, daemon=True).start()

secret = "-".join(["made", "up", "admin", "value"])
os.environ["ADMIN_SECRET"] = secret
try:
    with tempfile.TemporaryDirectory() as folder:
        with open(os.path.join(folder, "01 Made-up test clip.mp4"), "wb") as f:
            f.write(made_up_mp4())

        code, text = run([folder, "--check", "--base", "http://not-local.invalid", "--go"])
        check("1a. a non-local http --base is refused before anything is sent, even with --go", code == 2 and "isn't https" in text, text.strip())
        code, text = run([folder, "--apply", "--base", "http://not-local.invalid"])
        check("1b. without --go it is refused too", code == 2 and "add --go" in text, text.strip())
        check("1c. nothing reached either local server", not seen["redirector"] and not seen["catcher"])

        code, text = run([folder, "--check", "--base", f"http://127.0.0.1:{ports[0]}"])
        check("2a. a redirect fails the upload and stops it", code == 1 and "302 redirect" in text and "not followed" in text, text.strip())
        check("2b. the redirector got the one request, the address it named got none (no secret carried)",
              len(seen["redirector"]) == 1 and seen["redirector"][0]["secret"] == secret and not seen["catcher"], str(seen))

        # Control: Python's default opener follows a 302 and copies the header along, the leak the guard prevents.
        before = len(seen["catcher"])
        req = urllib.request.Request(f"http://127.0.0.1:{ports[0]}/api/admin/training-videos", data=b"x", method="POST",
                                     headers={"x-admin-secret": secret})
        try:
            urllib.request.urlopen(req, timeout=10).read()
        except Exception:
            pass
        carried = seen["catcher"][before:]
        check("2c. control: the default opener would have carried the secret to the redirect's address", len(carried) == 1 and carried[0]["secret"] == secret, str(carried))
finally:
    redirector.shutdown()
    catcher.shutdown()

print("\nALL PASS" if not failures else f"\n{failures} FAILED")
sys.exit(1 if failures else 0)
