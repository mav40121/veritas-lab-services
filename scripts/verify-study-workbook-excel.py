"""B14d receipt: recalculate VeritaCheck study workbooks in Microsoft Excel and compare every formula with the value the
workbook was saved with (VeritaCheck's own value).

The integration test (tests/integration/study-exports.test.ts) evaluates every formula with a small evaluator written
from Excel's documented rules. This script is the check that Excel itself agrees: it opens each workbook read-only in
Excel (Windows, through COM), runs a full recalculation, and compares each formula cell's recalculated value with the
cached value VeritaCheck wrote, to the decimals the cell's number format shows (the report's precision). Nothing is
saved; the workbooks are closed unchanged.

Run (Windows with Excel installed): python scripts/verify-study-workbook-excel.py <folder of .xlsx files>
Prints PASS or FAIL per workbook and exits non-zero on any FAIL.
"""
import glob
import os
import re
import sys

import openpyxl
import win32com.client


def decimals_of(fmt):
    m = re.match(r"^0\.(0+)$", fmt or "")
    return len(m.group(1)) if m else (0 if fmt == "0" else None)


def main(folder):
    files = sorted(glob.glob(os.path.join(folder, "*.xlsx")))
    if not files:
        print("No workbooks in", folder)
        return 1
    excel = win32com.client.DispatchEx("Excel.Application")
    excel.Visible = False
    excel.DisplayAlerts = False
    failures = 0
    try:
        for path in files:
            formulas = openpyxl.load_workbook(path, data_only=False)
            cached = openpyxl.load_workbook(path, data_only=True)
            cells = []
            for ws in formulas.worksheets:
                for row in ws.iter_rows():
                    for c in row:
                        if isinstance(c.value, str) and c.value.startswith("="):
                            cells.append((ws.title, c.coordinate, c.value, cached[ws.title][c.coordinate].value))
            wb = excel.Workbooks.Open(os.path.abspath(path), 0, True)
            try:
                excel.CalculateFull()
                bad = []
                for sheet, addr, formula, want in cells:
                    rng = wb.Worksheets(sheet).Range(addr)
                    got = rng.Value2
                    dp = decimals_of(rng.NumberFormat)
                    if isinstance(want, (int, float)) and not isinstance(want, bool):
                        tol = 0.5 * 10 ** -dp if dp is not None else 1e-9 * max(1.0, abs(want))
                        ok = isinstance(got, (int, float)) and abs(got - want) <= tol
                    else:
                        ok = str(got) == str(want)
                    if not ok:
                        bad.append(f"{sheet}!{addr} Excel {got!r} saved {want!r} :: {formula}")
            finally:
                wb.Close(False)
            name = os.path.basename(path)
            if bad:
                failures += 1
                print(f"FAIL  {name}: {len(bad)} of {len(cells)} formulas differ")
                for b in bad[:20]:
                    print("      ", b)
            else:
                print(f"PASS  {name}: {len(cells)} formulas recalculated by Excel match VeritaCheck's values")
    finally:
        excel.Quit()
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else "."))
