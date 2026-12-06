#!/usr/bin/env python3
"""
Upload the narrated training videos (TV1, 2026-12-06; server/trainingVideos.ts) from a folder, one request per video.

  python scripts/training-videos-upload.py "<folder>"                          dry run: reads each file, prints the plan, sends nothing
  python scripts/training-videos-upload.py "<folder>" --check --base URL       the server's own dry run (POST with apply false; writes nothing)
  python scripts/training-videos-upload.py "<folder>" --apply --base URL       uploads (a local server)
  python scripts/training-videos-upload.py "<folder>" --apply --base https://www.veritaslabservices.com --go   production

Any --base that isn't this computer (localhost, 127.0.0.1, ::1) also needs --go and must be https, and a redirect is never
followed (it would carry the admin secret header elsewhere): the upload fails and stops. The admin secret comes from the ADMIN_SECRET
environment variable and is never printed. Each .mp4 is read for its bytes, SHA-256, duration (OpenCV) and one poster frame
(OpenCV, a tenth of the way in, encoded as JPEG in memory); nothing is written to disk and no video is changed.

Titles come from the file names: "05 VeritaMap part 1 - build your test menu.mp4" is order 5 and the title "VeritaMap(R) part 1 -
build your test menu", the leading number dropped and the words kept, the first mention of each product name given its mark
(registered on VeritaAssure, VeritaMap, VeritaScan and VeritaCheck, TM on the rest). The slug is the words in lower case joined
by hyphens; the module is the first product name in the title (none for VeritaAssure). A one-line description comes from
DESCRIPTIONS by slug (none when the slug isn't there). A rerun of the same files answers "unchanged" and writes nothing.
"""
import argparse
import hashlib
import json
import os
import re
import secrets
import sys
import urllib.error
import urllib.parse
import urllib.request

MAX_VIDEO_BYTES = 50 * 1024 * 1024
REGISTERED = {"VeritaAssure", "VeritaMap", "VeritaScan", "VeritaCheck"}
MODULE_KEYS = {
    "veritacheck", "veritamap", "veritascan", "veritacomp", "veritapolicy", "veritastaff", "veritalab", "veritapt", "veritatrack",
    "veritaresponse", "veritaqc", "veritamaintain", "veritabench", "veritapace", "veritashift", "veritaqa", "veritastock", "veritaops",
}
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}

# One plain line per video, from its title (the owner reviews these). No em or en dashes.
DESCRIPTIONS = {
    "meet-veritaassure": "An introduction to the VeritaAssure® suite.",
    "free-resources-library": "The free resources library and what is in it.",
    "lab-setup-clia-number-two-factor-sign-in-accreditation": "Setting up your lab: the CLIA number, two-factor sign-in and accreditation.",
    "lab-members-and-seat-types": "Adding the people in your lab and choosing each one's seat type.",
    "veritamap-part-1-build-your-test-menu": "Building your test menu in VeritaMap®.",
    "veritamap-part-2-what-your-map-tells-you": "Reading what your VeritaMap® shows about your test menu.",
    "veritacheck-coverage-what-your-test-menu-requires": "Coverage: the studies your test menu requires.",
    "veritacheck-new-analyzer-verification-packages": "Verification packages for a new analyzer.",
    "veritacheck-which-study-do-i-need": "Choosing the study you need.",
    "veritacheck-running-a-method-comparison": "Running a Correlation / Method Comparison study.",
    "veritacheck-the-report-and-updated-coverage": "The study report, and how coverage updates after it.",
    "veritacheck-other-study-types": "The other VeritaCheck® study types.",
    "veritastaff-roster-clia-roles-and-cms-209": "The staff roster, CLIA roles and the CMS 209.",
    "veritacomp-technical-competency-signed-off-by-method": "Technical competency, signed off method by method.",
    "veritacomp-waived-non-technical-and-quizzes": "Waived and non-technical competency, and quizzes.",
    "veritastaff-continuing-education-and-letters-of-delegation": "Continuing education and letters of delegation.",
}

# A title the file name gets wrong by the repo's label rules (CLAUDE.md: "Correlation / Method Comparison", never "Method
# Comparison" alone). The slug still comes from the file name, so a rerun matches the same row.
TITLE_OVERRIDES = {
    "veritacheck-running-a-method-comparison": "VeritaCheck - running a Correlation / Method Comparison",
}

NAME = re.compile(r"^(\d+)\s+(.+)\.mp4$", re.IGNORECASE)
PRODUCT = re.compile(r"(?<![A-Za-z])(Verita[A-Z][A-Za-z]*)")


def with_marks(words):
    """The first mention of each product name gets its mark, unless it already carries one."""
    seen = set()

    def mark(m):
        name = m.group(1)
        after = words[m.end():m.end() + 1]
        if name in seen or after in ("®", "™"):
            return name
        seen.add(name)
        return name + ("®" if name in REGISTERED else "™")

    return PRODUCT.sub(mark, words)


def slug_of(words):
    s = re.sub(r"[^a-z0-9]+", "-", words.lower()).strip("-")
    return s[:80].strip("-")


def module_of(words):
    m = PRODUCT.search(words)
    key = m.group(1).lower() if m else None
    return key if key in MODULE_KEYS else None


def plan_for(path):
    base = os.path.basename(path)
    m = NAME.match(base)
    if not m:
        return None
    order, words = int(m.group(1)), m.group(2).strip()
    slug = slug_of(words)
    return {"file": path, "order": order, "words": words, "title": with_marks(TITLE_OVERRIDES.get(slug, words)), "slug": slug,
            "moduleKey": module_of(words), "description": DESCRIPTIONS.get(slug)}


def probe(path):
    """Duration in seconds and one poster frame (JPEG bytes), both read with OpenCV; nothing is written."""
    import cv2  # OpenCV: only for the duration and the one frame
    cap = cv2.VideoCapture(path)
    try:
        if not cap.isOpened():
            return None, None
        fps = cap.get(cv2.CAP_PROP_FPS) or 0
        frames = cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0
        duration = round(frames / fps, 2) if fps > 0 and frames > 0 else None
        if frames > 0:
            cap.set(cv2.CAP_PROP_POS_FRAMES, int(frames * 0.1))
        ok, frame = cap.read()
        if not ok:
            return duration, None
        h, w = frame.shape[:2]
        if w > 1280:
            frame = cv2.resize(frame, (1280, int(h * 1280 / w)), interpolation=cv2.INTER_AREA)
        ok, jpg = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), 82])
        return duration, (jpg.tobytes() if ok else None)
    finally:
        cap.release()


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def multipart(fields, files):
    boundary = "----vlstv" + secrets.token_hex(12)
    out = []
    for k, v in fields.items():
        if v is None:
            continue
        out.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n'.encode() + str(v).encode("utf-8") + b"\r\n")
    for k, (fname, ctype, data) in files.items():
        out.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"; filename="{fname}"\r\nContent-Type: {ctype}\r\n\r\n'.encode() + data + b"\r\n")
    out.append(f"--{boundary}--\r\n".encode())
    return boundary, b"".join(out)


def length(seconds):
    if not seconds:
        return "?"
    t = int(round(seconds))
    return f"{t // 60}:{t % 60:02d}"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect is never followed: following one would carry the x-admin-secret header to wherever it points."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None  # urllib then raises HTTPError with the 3xx code, and the upload fails


OPENER = urllib.request.build_opener(NoRedirect)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Upload the narrated training videos (dry run unless --apply).")
    ap.add_argument("folder")
    ap.add_argument("--base", default="http://127.0.0.1:5290", help="server address (default a local server)")
    ap.add_argument("--apply", action="store_true", help="upload and keep (apply: true)")
    ap.add_argument("--check", action="store_true", help="send each video for the server's own dry run (apply: false)")
    ap.add_argument("--go", action="store_true", help="required when --base isn't this computer")
    args = ap.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    sending = args.apply or args.check
    parsed = urllib.parse.urlparse(args.base)
    host = parsed.hostname or ""
    if sending and host not in LOCAL_HOSTS and not args.go:
        print(f"REFUSED  {args.base} isn't this computer; add --go to send to it.")
        return 2
    if sending and host not in LOCAL_HOSTS and parsed.scheme != "https":
        print(f"REFUSED  {args.base} isn't https; the admin secret only goes to another computer over https.")
        return 2
    secret = os.environ.get("ADMIN_SECRET", "")
    if sending and not secret:
        print("REFUSED  set ADMIN_SECRET in the environment (it is never printed).")
        return 2

    names = sorted(n for n in os.listdir(args.folder) if n.lower().endswith(".mp4"))
    plans, skipped = [], []
    for n in names:
        p = plan_for(os.path.join(args.folder, n))
        (plans if p else skipped).append(p or n)
    for n in skipped:
        print(f"SKIP  {n}: the name doesn't start with its number")
    slugs = [p["slug"] for p in plans]
    if len(set(slugs)) != len(slugs):
        print("REFUSED  two files give the same slug")
        return 2

    mode = "APPLY" if args.apply else ("CHECK (server dry run)" if args.check else "DRY RUN (nothing sent)")
    print(f"{mode}: {len(plans)} videos from {args.folder} -> {args.base if sending else '(none)'}")
    failures = 0
    total = 0
    for p in sorted(plans, key=lambda x: x["order"]):
        size = os.path.getsize(p["file"])
        total += size
        duration, poster = probe(p["file"])
        digest = sha256_of(p["file"])
        line = (f"{p['order']:>2}. {p['title']} | slug {p['slug']} | {length(duration)} | {size / 1048576:.1f} MB | sha256 {digest[:12]} | "
                f"module {p['moduleKey'] or '-'} | poster {len(poster) // 1024 if poster else 0} KB | "
                f"{'description' if p['description'] else 'NO DESCRIPTION'}")
        if size > MAX_VIDEO_BYTES:
            print(f"FAIL  {line} | over the 50 MB limit")
            failures += 1
            continue
        if not sending:
            print(f"PLAN  {line}")
            continue
        with open(p["file"], "rb") as f:
            data = f.read()
        fields = {"slug": p["slug"], "title": p["title"], "description": p["description"], "moduleKey": p["moduleKey"] or "",
                  "order": p["order"], "durationSeconds": duration, "apply": "true" if args.apply else "false"}
        files = {"video": (f"{p['slug']}.mp4", "video/mp4", data)}
        if poster:
            files["poster"] = (f"{p['slug']}.jpg", "image/jpeg", poster)
        boundary, body = multipart(fields, files)
        req = urllib.request.Request(args.base.rstrip("/") + "/api/admin/training-videos", data=body, method="POST",
                                     headers={"Content-Type": f"multipart/form-data; boundary={boundary}", "x-admin-secret": secret})
        try:
            with OPENER.open(req, timeout=300) as r:
                out = json.loads(r.read().decode("utf-8"))
                print(f"OK    {line} | {r.status} {out.get('action')}{' (dry run)' if out.get('dryRun') else ''}")
        except urllib.error.HTTPError as e:
            if 300 <= e.code < 400:
                print(f"FAIL  {line} | {e.code} redirect to {e.headers.get('Location', '?')} not followed; stopping (check --base)")
                return 1
            try:
                out = json.loads(e.read().decode("utf-8"))
            except Exception:
                out = {}
            print(f"FAIL  {line} | {e.code} {out.get('code', '')} {out.get('error', '')} {out.get('problems', '')}")
            failures += 1
        except urllib.error.URLError as e:
            print(f"FAIL  {line} | {e.reason}")
            failures += 1
    print(f"{len(plans)} videos, {total / 1048576:.1f} MB in all, {failures} failed")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
