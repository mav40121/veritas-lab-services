"""Write the checked AABB standard numbers into VeritaScan's built-in items (client/src/lib/veritaScanData.ts, the `aabb` field).

The owner-reviewed workbook checks every item's AABB reference against AABB's standards for blood banks and transfusion
services (sheet "Items": "ID", "AABB standard applies?", "Proposed AABB standard(s), best first", "Confidence", "Reason (one
line)", "Changed before final", "Change made after the draft?"; sheet "Changed before final"). This script turns each row
into the item's `aabb` value and rewrites only the `aabb` fields of the data file, keeping its line endings. Nothing else in
the file changes, and a second run changes nothing. The file rewrite is apply-veritascan-cola-refs.py's, with field "aabb".

  Shown: High or Medium confidence with a proposed standard: the numbers, best first, joined with ", ", numbers only (the
    screens label them AABB). Consecutive siblings under one parent are a range: "5.1.2.2, 5.1.2.3" -> "5.1.2.2-5.1.2.3",
    "8.3, 8.2" -> "8.2-8.3", the range sitting where its best member was listed. Where the row's Reason names a run
    ("5.27.1-5.27.6") and the proposal lists its first and last standards, the run is written whole (as for COLA). A
    chapter heading number ending in ".0" (1.0 is the chapter title "Organization", not a standard) never joins a range,
    and is dropped when the row also lists a standard inside that chapter: "1.1, 1.0, 1.2.1" -> "1.1, 1.2.1".
  Empty, so the item shows no AABB number:
    - no standard applies ("AABB standard applies?" No, or a proposal of none or N/A);
    - the standard changed between the proposed edition and the final one, or is marked for checking: "Changed before final"
      Yes with "Change made after the draft?" Yes or Check. A Yes whose change the proposed edition already holds ("No
      (already in the draft)") keeps its numbers. The "Changed before final" sheet must name the same items (each standard's
      own answer and the items it lists); if it doesn't, the script stops and changes nothing;
    - Low confidence.

Only standard numbers go into the repo, never the workbook's text.

Run:  python scripts/apply-veritascan-aabb-refs.py "<path to the workbook>" [--data <file>] [--check]
      --data   the data file to rewrite (default: client/src/lib/veritaScanData.ts beside this script's repo)
      --check  change nothing; exit 1 if the file differs from what the workbook gives
Needs openpyxl to read the workbook (read-only; the workbook is never saved).
"""
import argparse
import importlib.util
import re
import sys
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("apply_veritascan_cola_refs", HERE / "apply-veritascan-cola-refs.py")
_cola = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_cola)
DATA = _cola.DATA

SHEET, CHANGES_SHEET = "Items", "Changed before final"
COL_ID, COL_APPLIES, COL_PROPOSED = "ID", "AABB standard applies?", "Proposed AABB standard(s), best first"
COL_CONF, COL_REASON = "Confidence", "Reason (one line)"
COL_CHANGED, COL_AFTER = "Changed before final", "Change made after the draft?"
CH_AFTER, CH_ITEMS = "Change made after the draft?", "Proposed for VeritaScan items"
SHOWN = ("High", "Medium")
NONE_WORDS = {"", "none", "n/a", "na", "should be none"}

NUMBER_RE = re.compile(r"^\d+(?:\.\d+)*$")
CHAPTER_RE = re.compile(r"^\d+\.0$")
# A run named in the Reason: "5.27.1-5.27.6".
RUN_RE = re.compile(r"(?<![\d.])(\d+(?:\.\d+)+)\s*[-\u2013]\s*(\d+(?:\.\d+)+)(?![\d.])")

SHOWN_REASON = "shown"
EMPTY_REASONS = ("no standard applies", "changed after the proposed edition", "marked for checking", "low confidence")


def hidden_for_change(changed, after):
    """'changed after the proposed edition', 'marked for checking', or None (not changed, or the draft already holds it)."""
    if str(changed or "").strip().lower() != "yes":
        return None
    a = str(after or "").strip().lower()
    if a.startswith("yes"):
        return EMPTY_REASONS[1]
    if a.startswith("check"):
        return EMPTY_REASONS[2]
    if a.startswith("no"):
        return None
    raise ValueError(f'unreadable "{COL_AFTER}": {after!r}')


def split_number(num):
    """'5.1.2.3' -> ('5.1.2', 3); '8' -> ('', 8); anything else -> None (written as it is, never part of a range)."""
    if not NUMBER_RE.match(num):
        return None
    parent, _, last = num.rpartition(".")
    return parent, int(last)


def fmt(parent, lo, hi):
    one = (lambda n: f"{parent}.{n}") if parent else (lambda n: f"{n}")
    return one(lo) if lo == hi else f"{one(lo)}-{one(hi)}"


def is_chapter_heading(num):
    """'1.0', '10.0': a chapter's heading number (its title), not a standard."""
    return bool(CHAPTER_RE.match(num))


def standards_value(proposed, reason=""):
    """The proposed numbers, best first, with consecutive siblings as ranges. A chapter heading (x.0) is dropped when the
    row also lists a standard in that chapter, and otherwise never joins a range."""
    nums = [n.strip() for n in str(proposed or "").split(";") if n.strip()]
    nums = [n for n in nums if not (is_chapter_heading(n) and any(o != n and o.startswith(n[:-1]) for o in nums))]
    # entry: [parent, lo, hi, position, literal]; a literal is written as it is and never joins a range
    entries = []
    for i, n in enumerate(nums):
        s = None if is_chapter_heading(n) else split_number(n)
        entries.append([s[0], s[1], s[1], i, None] if s else [None, None, None, i, n])

    def merge(group, lo, hi):
        pos = min(e[3] for e in group)
        for e in group:
            entries.remove(e)
        entries.append([group[0][0], lo, hi, pos, None])

    # 1. A run the Reason names, when the proposal lists its first and last standards.
    for m in RUN_RE.finditer(str(reason or "")):
        a, b = split_number(m.group(1)), split_number(m.group(2))
        if not a or not b or a[0] != b[0] or a[1] >= b[1]:
            continue
        same = [e for e in entries if e[4] is None and e[0] == a[0]]
        if any(e[1] == a[1] for e in same) and any(e[2] == b[1] for e in same):
            merge([e for e in same if a[1] <= e[1] and e[2] <= b[1]], a[1], b[1])
    # 2. Consecutive siblings, however they were ordered.
    changed = True
    while changed:
        changed = False
        for x in entries:
            for y in entries:
                if x is not y and x[4] is None and y[4] is None and x[0] == y[0] and x[2] + 1 == y[1]:
                    merge([x, y], x[1], y[2])
                    changed = True
                    break
            if changed:
                break
    entries.sort(key=lambda e: e[3])
    return ", ".join(e[4] if e[4] is not None else fmt(e[0], e[1], e[2]) for e in entries)


def aabb_value(applies, proposed, confidence, reason="", changed="No", after=None):
    """(the `aabb` value for one workbook row, why: 'shown' or one of EMPTY_REASONS)."""
    prop = str(proposed or "").strip()
    if str(applies or "").strip().lower() == "no" or prop.lower() in NONE_WORDS:
        return "", EMPTY_REASONS[0]
    hidden = hidden_for_change(changed, after)
    if hidden:
        return "", hidden
    if str(confidence or "").strip() not in SHOWN:
        return "", EMPTY_REASONS[3]
    return standards_value(prop, reason), SHOWN_REASON


def _rows(wb, sheet):
    rows = list(wb[sheet].iter_rows(values_only=True))
    head = [str(c or "").strip() for c in rows[0]]
    return head, rows[1:]


def read_workbook(path):
    """({item id: (applies, proposed, confidence, reason, changed, after)}, {item ids the changes sheet hides}). Read-only."""
    import openpyxl  # only needed here

    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        head, body = _rows(wb, SHEET)
        cols = (COL_ID, COL_APPLIES, COL_PROPOSED, COL_CONF, COL_REASON, COL_CHANGED, COL_AFTER)
        for col in cols:
            if col not in head:
                raise SystemExit(f'column "{col}" not found on sheet "{SHEET}"')
        ix = {h: i for i, h in enumerate(head)}
        items = {}
        for r in body:
            if not r or r[ix[COL_ID]] is None:
                continue
            items[int(r[ix[COL_ID]])] = tuple(r[ix[c]] for c in cols[1:])
        chead, cbody = _rows(wb, CHANGES_SHEET)
        for col in (CH_AFTER, CH_ITEMS):
            if col not in chead:
                raise SystemExit(f'column "{col}" not found on sheet "{CHANGES_SHEET}"')
        cx = {h: i for i, h in enumerate(chead)}
        sheet_hides = set()
        for r in cbody:
            if not r or r[0] is None:
                continue
            after = str(r[cx[CH_AFTER]] or "").strip()
            if after and hidden_for_change("Yes", after):
                for n in re.findall(r"\d+", str(r[cx[CH_ITEMS]] or "")):
                    sheet_hides.add(int(n))
    finally:
        wb.close()
    return items, sheet_hides


def values_for(items, sheet_hides):
    """{item id: value}, {item id: why}; stops if the two sheets don't name the same changed items."""
    item_hides = {iid for iid, row in items.items() if hidden_for_change(row[4], row[5])}
    if item_hides != sheet_hides:
        raise SystemExit(f'"{SHEET}" and "{CHANGES_SHEET}" disagree on the changed items: only in {SHEET}: '
                         f"{sorted(item_hides - sheet_hides)}; only in {CHANGES_SHEET}: {sorted(sheet_hides - item_hides)}")
    values, why = {}, {}
    for iid, (applies, proposed, conf, reason, changed, after) in items.items():
        values[iid], why[iid] = aabb_value(applies, proposed, conf, reason, changed, after)
    return values, why


def counts(values, why):
    given = [v for v in values.values() if v]
    out = {"items": len(values), "given a number": len(given), "given a range": sum(1 for v in given if re.search(r"\d-\d", v))}
    c = Counter(why.values())
    for r in EMPTY_REASONS:
        out[f"left empty, {r}"] = c.get(r, 0)
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("workbook")
    ap.add_argument("--data", default=str(DATA))
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args(argv)

    items, sheet_hides = read_workbook(args.workbook)
    values, why = values_for(items, sheet_hides)
    data = Path(args.data)
    text = data.read_bytes().decode("utf-8")
    new, changed, found = _cola.rewrite(text, values, field="aabb")
    missing = sorted(set(values) - found)
    if missing:
        raise SystemExit(f"items in the workbook but not in {data}: {missing}")
    for k, v in counts(values, why).items():
        print(f"{k}: {v}")
    print(f"changed: {len(changed)}")
    if args.check:
        return 1 if changed else 0
    if changed:
        data.write_bytes(new.encode("utf-8"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
