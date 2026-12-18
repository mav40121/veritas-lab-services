"""Write the reviewed CLEP standards into VeritaScan's built-in items (client/src/lib/veritaScanData.ts, the `clep` field).

NYS PR 1 (Michael 2026-12-17, Q55 = 1). The owner-reviewed workbook ("VeritaScan CLEP reference check", Lab\\Regulatory\\NYS)
proposes, for each VeritaScan item, the Wadsworth Center CLEP standard(s) it corresponds to (sheet "Items": "Item ID",
"Confidence", a column starting "Proposed CLEP standard", "Reason"). This script turns each row into the item's `clep` value
and rewrites only the `clep` fields of the data file, keeping its line endings. Nothing else in the file changes, and a
second run changes nothing. The COLA and AABB references were written the same way (apply-veritascan-cola-refs.py).

  High or Medium confidence: the proposed standard IDs, best first, joined with ", " ("QC S3; QC S5" -> "QC S3, QC S5").
  Low confidence, "No CLEP standard", or a blank proposal: no `clep` on the item, so it shows no CLEP reference.
  Every ID must look like a CLEP standard ID ("QC S3", "LIS S1", "BT S5") or a section's Fundamental Standard ("QMS FS");
  anything else stops the run with its row.

Only standard IDs go into the repo, never the workbook's or NYS's text. Where the reference shows (a NYS-CLEP laboratory
only) and the "pending review" label are decided in shared/clepRefs.ts.

Run:  python scripts/apply-veritascan-clep-refs.py "<path to the workbook>" [--data <file>] [--check]
      python scripts/apply-veritascan-clep-refs.py --json <file> [--data <file>] [--check]
      --json   {"<item id>": "<IDs>"} instead of a workbook: for a local test build only, never committed as data
      --data   the data file to rewrite (default: client/src/lib/veritaScanData.ts beside this script's repo)
      --check  change nothing; exit 1 if the file differs from what the input gives
      --levels High,Medium (default) or High: the confidence levels written. Michael 2026-12-18 (Q82 = 2) had the High rows
               loaded before his review, still labeled pending review; Medium waits for it.
Needs openpyxl to read a workbook (read-only; the workbook is never saved).
"""
import argparse
import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
DATA = REPO / "client" / "src" / "lib" / "veritaScanData.ts"
SHEET = "Items"
COL_ID, COL_CONF, COL_REASON = "Item ID", "Confidence", "Reason"
COL_PROPOSED_PREFIX = "Proposed CLEP standard"
NO_STANDARD = "No CLEP standard"
SHOWN = ("High", "Medium")

# A standard ("QC S3", "BT S5") or a section's Fundamental Standard ("QMS FS"), as GSS v2.1 numbers them.
ID_RE = re.compile(r"^[A-Z]{1,6} (?:S\d{1,3}[a-z]?|FS)$")
# One item line: { id: N, ... cola: "..." [, clep: "..."] },
ITEM_RE = re.compile(r'^(\s*\{\s*id:\s*(\d+),.*\bcola:\s*"(?:[^"\\]|\\.)*")((?:,\s*clep:\s*"(?:[^"\\]|\\.)*")?)(\s*\}.*)$', re.S)
CLEP_IN = re.compile(r'clep:\s*"((?:[^"\\]|\\.)*)"')


def set_levels(levels):
    """Which confidence levels are written ("High,Medium" by default; "High" writes High rows only). Only High and Medium
    can be chosen: a Low row or one with no standard is never written."""
    global SHOWN
    chosen = tuple(dict.fromkeys(l.strip() for l in str(levels or "").split(",") if l.strip()))
    bad = [l for l in chosen if l not in ("High", "Medium")]
    if not chosen or bad:
        raise SystemExit(f"--levels takes High and/or Medium, got {levels!r}")
    SHOWN = chosen


def clep_value(item_id, confidence, proposed):
    """The `clep` value for one workbook row ("" = none)."""
    if str(confidence or "").strip() not in SHOWN:
        return ""
    proposed = str(proposed or "").strip()
    if not proposed or proposed.lower() == NO_STANDARD.lower():
        return ""
    ids = [p.strip() for p in re.split(r"[;,]", proposed) if p.strip()]
    bad = [i for i in ids if not ID_RE.match(i)]
    if bad:
        raise SystemExit(f"item {item_id}: not a CLEP standard ID: {bad}")
    seen, out = set(), []
    for i in ids:
        if i not in seen:
            seen.add(i)
            out.append(i)
    return ", ".join(out)


def read_workbook(path):
    """{item id: clep value} from the workbook's Items sheet. Read-only; never saved."""
    import openpyxl  # only needed here

    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        rows = list(wb[SHEET].iter_rows(values_only=True))
    finally:
        wb.close()
    head = [str(c or "").strip() for c in rows[0]]
    proposed_cols = [h for h in head if h.startswith(COL_PROPOSED_PREFIX)]
    for col in (COL_ID, COL_CONF):
        if col not in head:
            raise SystemExit(f'column "{col}" not found on sheet "{SHEET}"')
    if len(proposed_cols) != 1:
        raise SystemExit(f'expected one column starting "{COL_PROPOSED_PREFIX}" on sheet "{SHEET}", found {proposed_cols}')
    ix = {h: i for i, h in enumerate(head)}
    out = {}
    for r in rows[1:]:
        if not r or r[ix[COL_ID]] is None:
            continue
        iid = int(r[ix[COL_ID]])
        out[iid] = clep_value(iid, r[ix[COL_CONF]], r[ix[proposed_cols[0]]])
    return out


def read_json(path):
    raw = json.loads(Path(path).read_text(encoding="utf-8"))
    return {int(k): clep_value(int(k), "High", v) for k, v in raw.items()}


def rewrite(text, values):
    """The data file's text with each listed item's `clep` set (added after `cola`, replaced, or removed when empty).
    Items not listed keep what they have. Returns (new text, ids changed, ids found)."""
    lines = text.splitlines(keepends=True)
    changed, found = [], set()
    for i, line in enumerate(lines):
        body = line.rstrip("\r\n")
        m = ITEM_RE.match(body)
        if not m:
            continue
        item_id = int(m.group(2))
        if item_id not in values:
            continue
        found.add(item_id)
        new_val = values[item_id]
        old = CLEP_IN.search(m.group(3))
        old_val = old.group(1) if old else ""
        if old_val == new_val and bool(old) == bool(new_val):
            continue
        seg = (', clep: "' + new_val.replace("\\", "\\\\").replace('"', '\\"') + '"') if new_val else ""
        lines[i] = m.group(1) + seg + m.group(4) + line[len(body):]
        changed.append(item_id)
    return "".join(lines), changed, found


def counts(values):
    return {
        "items": len(values),
        "given a CLEP reference": sum(1 for v in values.values() if v),
        "left without one": sum(1 for v in values.values() if not v),
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("workbook", nargs="?")
    ap.add_argument("--json")
    ap.add_argument("--data", default=str(DATA))
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--levels", default=",".join(SHOWN),
                    help="confidence levels written, from High,Medium (default both). "
                         "Michael 2026-12-18, Q82 = 2: High only, ahead of his review.")
    args = ap.parse_args(argv)
    if bool(args.workbook) == bool(args.json):
        raise SystemExit("give a workbook or --json, not both")
    set_levels(args.levels)

    values = read_workbook(args.workbook) if args.workbook else read_json(args.json)
    data = Path(args.data)
    text = data.read_bytes().decode("utf-8")
    new, changed, found = rewrite(text, values)
    missing = sorted(set(values) - found)
    if missing:
        raise SystemExit(f"items in the input but not in {data}: {missing}")
    for k, v in counts(values).items():
        print(f"{k}: {v}")
    print(f"changed: {len(changed)}")
    if args.check:
        return 1 if changed else 0
    if changed:
        data.write_bytes(new.encode("utf-8"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
