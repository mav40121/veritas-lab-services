"""Write the reviewed CLEP standards into VeritaPolicy's master list (server/veritapolicyMasterList.ts, `clep_citations`).

NYS PR 2 (Michael 2026-12-17, Q57). The owner-reviewed workbook ("VeritaPolicy CLEP reference check", Lab\\Regulatory\\NYS)
proposes, for each master-list policy, the Wadsworth Center CLEP standard(s) it addresses (sheet "Policies": "Policy ID",
"Confidence", a column starting "Proposed CLEP standard"). This script writes each policy's `clep_citations` and changes
nothing else in the file; a second run changes nothing. The rules for a row are VeritaScan's (apply-veritascan-clep-refs.py
clep_value): High or Medium confidence only, standard IDs only ("QC S3", "QMS FS"), anything else stops the run.

Only standard IDs go into the repo, never the workbook's or NYS's text. Where the citations show (a NYS-CLEP laboratory
only) and the "pending review" label are decided in shared/clepRefs.ts and server/veritapolicyTracker.ts.

Run:  python scripts/apply-veritapolicy-clep-refs.py "<path to the workbook>" [--data <file>] [--check]
      python scripts/apply-veritapolicy-clep-refs.py --json <file> [--data <file>] [--check]
      --json   {"<policy id>": "<IDs>"} instead of a workbook: for a local test build only, never committed as data
      --data   the data file to rewrite (default: server/veritapolicyMasterList.ts beside this script's repo)
      --check  change nothing; exit 1 if the file differs from what the input gives
      --levels High,Medium (default) or High: the confidence levels written (VeritaScan's script, Q82 = 2 on 2026-12-18)
Needs openpyxl to read a workbook (read-only; the workbook is never saved).
"""
import argparse
import importlib.util
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
DATA = REPO / "server" / "veritapolicyMasterList.ts"
SHEET = "Policies"
COL_ID, COL_CONF = "Policy ID", "Confidence"
COL_PROPOSED_PREFIX = "Proposed CLEP standard"

# One rule for a row, shared with VeritaScan's script.
_spec = importlib.util.spec_from_file_location("scan_clep", HERE / "apply-veritascan-clep-refs.py")
_scan = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_scan)
clep_value = _scan.clep_value

POLICY_ID = re.compile(r'^\s*"policy_id":\s*"([^"]+)",')
AABB_LINE = re.compile(r'^(\s*)"aabb_citations":\s*"(?:[^"\\]|\\.)*",\s*$')
CLEP_LINE = re.compile(r'^\s*"clep_citations":\s*"((?:[^"\\]|\\.)*)",\s*$')


def read_workbook(path):
    """{policy id: clep value} from the workbook's Policies sheet. Read-only; never saved."""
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
        pid = str(r[ix[COL_ID]]).strip()
        if pid.endswith(".0"):
            pid = pid[:-2]
        out[pid] = clep_value(pid, r[ix[COL_CONF]], r[ix[proposed_cols[0]]])
    return out


def read_json(path):
    raw = json.loads(Path(path).read_text(encoding="utf-8"))
    return {str(k): clep_value(str(k), "High", v) for k, v in raw.items()}


def rewrite(text, values):
    """The data file's text with each listed policy's `clep_citations` line set (added after `aabb_citations`, replaced,
    or removed when empty). Policies not listed keep what they have. Returns (new text, ids changed, ids found)."""
    lines = text.splitlines(keepends=True)
    out, changed, found = [], [], set()
    current = None
    i = 0
    while i < len(lines):
        line = lines[i]
        body = line.rstrip("\r\n")
        eol = line[len(body):]
        m = POLICY_ID.match(body)
        if m:
            current = m.group(1)
        a = AABB_LINE.match(body)
        if a and current in values:
            found.add(current)
            indent = a.group(1)
            out.append(line)
            nxt = lines[i + 1].rstrip("\r\n") if i + 1 < len(lines) else ""
            old = CLEP_LINE.match(nxt)
            old_val = old.group(1) if old else None
            new_val = values[current]
            if old:
                i += 1  # the existing clep line is replaced or dropped below
            if new_val:
                esc = new_val.replace("\\", "\\\\").replace('"', '\\"')
                out.append(f'{indent}"clep_citations": "{esc}",{eol}')
            if (old_val or "") != new_val or (old is not None) != bool(new_val):
                changed.append(current)
            i += 1
            continue
        out.append(line)
        i += 1
    return "".join(out), changed, found


def counts(values):
    return {
        "policies": len(values),
        "given CLEP citations": sum(1 for v in values.values() if v),
        "left without": sum(1 for v in values.values() if not v),
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("workbook", nargs="?")
    ap.add_argument("--json")
    ap.add_argument("--data", default=str(DATA))
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--levels", default=",".join(_scan.SHOWN),
                    help="confidence levels written, from High,Medium (default both). "
                         "Michael 2026-12-18, Q82 = 2: High only, ahead of his review.")
    args = ap.parse_args(argv)
    if bool(args.workbook) == bool(args.json):
        raise SystemExit("give a workbook or --json, not both")
    _scan.set_levels(args.levels)  # clep_value reads the levels from the VeritaScan script, the one rule for a row

    values = read_workbook(args.workbook) if args.workbook else read_json(args.json)
    data = Path(args.data)
    text = data.read_bytes().decode("utf-8")
    new, changed, found = rewrite(text, values)
    missing = sorted(set(values) - found)
    if missing:
        raise SystemExit(f"policies in the input but not in {data}: {missing}")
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
