"""Write the checked COLA criteria into VeritaScan's built-in items (client/src/lib/veritaScanData.ts, the `cola` field).

The owner-reviewed workbook checks every item's COLA reference against the COLA criteria (sheet "Items": "Item ID",
"Confidence", "Proposed COLA code(s), best first", "Reason"). This script turns each row into the item's `cola` value and
rewrites only the `cola` fields of the data file, keeping its line endings. Nothing else in the file changes, and a second
run changes nothing.

  High or Medium confidence: the proposed codes, best first, joined with ", ".
    A run of consecutive criteria under one code is written as a range: "PER 2, PER 3" -> "PER 2-3",
    "PRE 4, PRE 5, PRE 6" -> "PRE 4-6". The range sits where its best member was listed.
    Where the row's Reason names a run ("PER 5.1-5.6") and the proposal lists that run's first and last criteria, the run is
    written whole ("PER 5.1-5.6"): the proposal holds at most three codes, so a longer run is listed by its ends.
  Low confidence, or "No COLA criterion": empty, so the item shows no COLA number.

Only criterion codes go into the repo, never the workbook's text.

Run:  python scripts/apply-veritascan-cola-refs.py "<path to the workbook>" [--data <file>] [--check]
      --data   the data file to rewrite (default: client/src/lib/veritaScanData.ts beside this script's repo)
      --check  change nothing; exit 1 if the file differs from what the workbook gives
Needs openpyxl to read the workbook (read-only; the workbook is never saved).
"""
import argparse
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
DATA = REPO / "client" / "src" / "lib" / "veritaScanData.ts"
SHEET = "Items"
COL_ID, COL_CONF, COL_PROPOSED, COL_REASON = "Item ID", "Confidence", "Proposed COLA code(s), best first", "Reason"
NO_CRITERION = "No COLA criterion"
SHOWN = ("High", "Medium")

CODE_RE = re.compile(r"^([A-Z]{1,5}) (\d+)(?:\.(\d+))?$")
# A run named in the Reason: "PER 5.1-5.6", "MA 24-26", "PST 2-3".
RUN_RE = re.compile(r"\b([A-Z]{1,5}) (\d+(?:\.\d+)?)\s*[-\u2013]\s*(\d+(?:\.\d+)?)\b")
def item_re(field):
    """One item line of the data file, split around its `field` value: (before, id, value, after)."""
    return re.compile(r'^(\s*\{\s*id:\s*(\d+),.*\b' + field + r':\s*")((?:[^"\\]|\\.)*)(".*)$', re.S)


ITEM_RE = item_re("cola")


def parse_number(num):
    """'5' -> (None, 5); '5.6' -> (5, 6): the level a number sits at, and its place in that level."""
    major, _, minor = num.partition(".")
    return (None, int(major)) if not minor else (int(major), int(minor))


def parse_code(code):
    m = CODE_RE.match(code)
    if not m:
        raise ValueError(f"not a COLA criterion code: {code!r}")
    prefix, major, minor = m.group(1), int(m.group(2)), m.group(3)
    level, n = (None, major) if minor is None else (major, int(minor))
    return prefix, level, n


def fmt(prefix, level, lo, hi):
    one = (lambda n: f"{n}") if level is None else (lambda n: f"{level}.{n}")
    return f"{prefix} {one(lo)}" if lo == hi else f"{prefix} {one(lo)}-{one(hi)}"


def cola_value(confidence, proposed, reason=""):
    """The `cola` value for one workbook row."""
    if str(confidence or "").strip() not in SHOWN:
        return ""
    proposed = str(proposed or "").strip()
    if not proposed or proposed == NO_CRITERION:
        return ""
    codes = [c.strip() for c in proposed.split(";") if c.strip()]
    # entry: [prefix, level, lo, hi, position in the best-first list]
    entries = [[*parse_code(c)[:2], parse_code(c)[2], parse_code(c)[2], i] for i, c in enumerate(codes)]

    def merge(group, lo, hi):
        pos = min(e[4] for e in group)
        for e in group:
            entries.remove(e)
        entries.append([group[0][0], group[0][1], lo, hi, pos])

    # 1. A run the Reason names, when the proposal lists its first and last criteria.
    for m in RUN_RE.finditer(str(reason or "")):
        prefix, (la, a), (lb, b) = m.group(1), parse_number(m.group(2)), parse_number(m.group(3))
        if la != lb or a >= b:
            continue
        same = [e for e in entries if e[0] == prefix and e[1] == la]
        if any(e[2] == a for e in same) and any(e[3] == b for e in same):
            merge([e for e in same if a <= e[2] and e[3] <= b], a, b)
    # 2. Consecutive criteria under one code, however they were ordered.
    changed = True
    while changed:
        changed = False
        for x in entries:
            for y in entries:
                if x is not y and x[0] == y[0] and x[1] == y[1] and x[3] + 1 == y[2]:
                    merge([x, y], x[2], y[3])
                    changed = True
                    break
            if changed:
                break
    entries.sort(key=lambda e: e[4])
    return ", ".join(fmt(e[0], e[1], e[2], e[3]) for e in entries)


def read_workbook(path):
    """{item id: (confidence, proposed, reason)} from the workbook's Items sheet. Read-only; never saved."""
    import openpyxl  # only needed here

    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        rows = list(wb[SHEET].iter_rows(values_only=True))
    finally:
        wb.close()
    head = [str(c or "").strip() for c in rows[0]]
    for col in (COL_ID, COL_CONF, COL_PROPOSED, COL_REASON):
        if col not in head:
            raise SystemExit(f'column "{col}" not found on sheet "{SHEET}"')
    ix = {h: i for i, h in enumerate(head)}
    out = {}
    for r in rows[1:]:
        if not r or r[ix[COL_ID]] is None:
            continue
        out[int(r[ix[COL_ID]])] = (r[ix[COL_CONF]], r[ix[COL_PROPOSED]], r[ix[COL_REASON]])
    return out


def rewrite(text, values, field="cola"):
    """The data file's text with each listed item's `field` (cola, or aabb for apply-veritascan-aabb-refs.py) set.
    Returns (new text, ids changed, ids found)."""
    pattern = ITEM_RE if field == "cola" else item_re(field)
    lines = text.splitlines(keepends=True)
    changed, found = [], set()
    for i, line in enumerate(lines):
        body = line.rstrip("\r\n")
        m = pattern.match(body)
        if not m:
            continue
        item_id = int(m.group(2))
        if item_id not in values:
            continue
        found.add(item_id)
        new = values[item_id].replace("\\", "\\\\").replace('"', '\\"')
        if m.group(3) != new:
            lines[i] = m.group(1) + new + m.group(4) + line[len(body):]
            changed.append(item_id)
    return "".join(lines), changed, found


def counts(values):
    given = [v for v in values.values() if v]
    return {
        "items": len(values),
        "given a code": len(given),
        "given a range": sum(1 for v in given if re.search(r"\d-\d", v)),
        "left empty": sum(1 for v in values.values() if not v),
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("workbook")
    ap.add_argument("--data", default=str(DATA))
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args(argv)

    rows = read_workbook(args.workbook)
    values = {iid: cola_value(*row) for iid, row in rows.items()}
    data = Path(args.data)
    text = data.read_bytes().decode("utf-8")
    new, changed, found = rewrite(text, values)
    missing = sorted(set(values) - found)
    if missing:
        raise SystemExit(f"items in the workbook but not in {data}: {missing}")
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
