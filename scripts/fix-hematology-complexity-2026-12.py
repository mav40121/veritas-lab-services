#!/usr/bin/env python3
"""
Hematology analyzers in the FDA instrument library marked HIGH where FDA's CLIA database says MODERATE (Michael 2026-12-30,
option 1 on "Library hematology complexity": check all 9 against the FDA CLIA database, correct the confirmed ones).

Found while loading Sovah Danville (lab 103): the library had the Sysmex XN-2000's CBC as HIGH while the FDA's records for the
XN-series modules say MODERATE. Nine library entries marked their CBC HIGH. Each was looked up in the FDA CLIA Categorizations
database (accessdata.fda.gov/scripts/cdrh/cfdocs/cfClia/Results.cfm) on 2026-12-30. Only analytes that match an analyte group the
FDA record lists are changed; anything the record doesn't list is LEFT HIGH and printed, never guessed.

  Beckman Coulter DxH 520   CR180380 / K181475 (03/11/2019): CBC (WBC, Hgb, PLT, Hct, RBC, RBC indices), 5-part diff. No MPV record.
  Beckman Coulter DxH 600   CR140130 / K120771 (05/29/2014): CBC incl. RBC indices, PLT/MPV; WBC diff; retic; NRBC.
  Beckman Coulter DxH 800   CR140072 / K140911 (09/08/2014): CBC incl. RBC indices, PLT, MPV; WBC diff; retic; NRBC.
  Beckman Coulter DxH 900   CR260159 / K240252 (04/23/2026): CBC incl. RBC indices, MPV; WBC diff; NRBC; IRF; retic.
  Sysmex XN-2000            no record under its own name. FDA decision summary K141681 describes it as two XN-11/XN-21 (or
                            XN-10/XN-20) modules: CR140493 / K141681 (XN-11, XN-21) and K112605 (XN-10, XN-20, 10/24/2012):
                            WBC diff, retic, RBC, WBC, NRBC, IRF, IG count, RBC indices, MPV, IPF, Hgb, PLT, Hct; body fluid
                            RBC, WBC, TNC. All MODERATE.
  Sysmex XE-5000            K071967 (11/30/2007): Hgb, PLT, Hct, RBC, WBC; WBC diff; retic; NRBC; IRF; IG; HPC; body fluid RBC
                            and WBC. No RBC indices or MPV record.
  Abbott Alinity hq         no record under its own name; Alinity h-series System CR220004 / K220031 (08/14/2023): Hgb, PLT, Hct,
                            WBC diff, retic, RBC, WBC, NRBC, IRF, RBC indices, MPV.
  Siemens ADVIA 2120i       CR160608 / K162977 (08/25/2017): Hgb, PLT, Hct, RBC, RBC indices, MPV; WBC diff; WBC; body fluid RBC
                            and TNC. No retic or NRBC record in this document.
  Siemens ADVIA 120         K971998 (listed as BAYER ADVIA 120, 10/16/1998): Hgb, PLT, Hct, WBC diff, retic, RBC, WBC; CSF WBC
                            diff, RBC, WBC (K003796, K022331).

Existing lab maps keep what they hold: this changes only the library that new maps and the build page draw from. Edits the
"complexity" value in place as text, so the rest of the 1.1 MB file stays byte for byte; it checks the parsed result changed only those values. Re-runnable.
   python scripts/fix-hematology-complexity-2026-12.py          (apply)
   python scripts/fix-hematology-complexity-2026-12.py --check  (verify only: exit 1 unless every target reads MODERATE)
"""
import json, os, re, sys

PATH = os.path.join("client", "src", "lib", "fdaInstrumentData.json")

CBC_DXH = ["WBC", "RBC", "HGB", "HCT", "MCV", "MCH", "MCHC", "RDW", "RDW-SD", "PLT"]
DIFF_DXH = ["NE%", "NE#", "LY%", "LY#", "MO%", "MO#", "EO%", "EO#", "BA%", "BA#"]
TARGETS = {
    "Beckman Coulter DxH 520": CBC_DXH + ["LY%", "LY#", "MO%", "MO#", "NE%", "NE#", "EO%", "EO#", "BA%", "BA#"],
    "Beckman Coulter DxH 600": CBC_DXH + ["MPV"] + DIFF_DXH + ["NRBC%", "NRBC#", "RET%", "RET#", "MRV"],
    "Beckman Coulter DxH 800": CBC_DXH + ["MPV"] + DIFF_DXH + ["NRBC%", "NRBC#", "RET%", "RET#", "MRV"],
    "Beckman Coulter DxH 900": CBC_DXH + ["MPV"] + DIFF_DXH + ["NRBC%", "NRBC#", "RET%", "RET#", "MRV", "IRF"],
    "Sysmex XN-2000": ["WBC", "RBC", "HGB", "HCT", "MCV", "MCH", "MCHC", "RDW-SD", "RDW-CV", "PLT", "MPV",
                       "NEUT#", "NEUT%", "LYMPH#", "LYMPH%", "MONO#", "MONO%", "EO#", "EO%", "BASO#", "BASO%",
                       "IG#", "IG%", "NRBC#", "NRBC%", "RET#", "RET%", "IRF", "IPF#", "IPF%", "TC-BF", "WBC-BF", "RBC-BF"],
    "Sysmex XE-5000": ["WBC", "RBC", "HGB", "HCT", "PLT", "NEUT% / #", "LYMPH% / #", "MONO% / #", "EO% / #", "BASO% / #",
                       "NRBC% / #", "RET% / #", "IRF", "IG% / #", "HPC#", "WBC-BF", "RBC-BF"],
    "Abbott Alinity hq": ["WBC", "NEU", "%NEU", "LYM", "%LYM", "MONO", "%MONO", "EOS", "%EOS", "BASO", "%BASO", "RBC", "HCT",
                          "HGB", "MCV", "MCH", "MCHC", "RDW", "NRBC", "NR/W", "RETIC", "%RETIC", "IRF", "PLT", "MPV"],
    "Siemens ADVIA 2120i": ["WBC", "RBC", "Hgb", "MCV", "Hct", "MCH", "MCHC", "RDW", "Plt", "MPV", "Neut %", "Neut #",
                            "Lymph %", "Lymph #", "Mono %", "Mono #", "Eos %", "Eos #", "Baso %", "Baso #", "LUC %", "LUC #",
                            "TNC", "RBC (body fluid)"],
    "Siemens ADVIA 120": ["WBC", "RBC", "Hgb", "Hct", "Plt", "Retic", "Neut%", "Lymph%", "Mono%", "Eos%", "Baso%", "LUC%",
                          "Neut#", "Lymph#", "Mono#", "Eos#", "Baso#", "LUC#", "CSF WBC", "CSF Neut", "CSF Lymph", "CSF Mono",
                          "CSF MN", "CSF PMN"],
}


def instrument_span(text, inst):
    """Start and end offsets of one top-level entry, found as text so nothing else in the file is touched."""
    m = re.search(r'^  ' + re.escape(json.dumps(inst, ensure_ascii=False)) + r': \{', text, re.M)
    if not m:
        return None
    nxt = re.search(r'^  \}', text[m.end():], re.M)
    return m.start(), m.end() + nxt.end()


def main():
    check_only = "--check" in sys.argv
    raw = open(PATH, "rb").read().decode("utf-8")
    before = json.loads(raw)
    text = raw
    changed, left_high, bad = 0, {}, []
    for inst, analytes in TARGETS.items():
        if inst not in before:
            bad.append(f"instrument not in library: {inst}")
            continue
        tests = before[inst]["tests"]
        for a in analytes:
            if a not in tests:
                bad.append(f"{inst}: no test named {a!r}")
                continue
            cx = tests[a]["complexity"]
            if cx == "MODERATE":
                continue
            if cx != "HIGH":
                bad.append(f"{inst} {a}: expected HIGH, found {cx}")
                continue
            if check_only:
                bad.append(f"{inst} {a}: still HIGH")
                continue
            s, e = instrument_span(text, inst)
            block = text[s:e]
            pat = re.compile(r'(^      ' + re.escape(json.dumps(a, ensure_ascii=False)) + r': \{\r?\n        "complexity": )"HIGH"', re.M)
            new_block, n = pat.subn(r'\1"MODERATE"', block)
            if n != 1:
                bad.append(f"{inst} {a}: found {n} text matches, expected 1")
                continue
            text = text[:s] + new_block + text[e:]
            changed += 1
        left_high[inst] = [n for n, t in tests.items() if t["complexity"] == "HIGH" and (check_only or n not in analytes)]
    if bad:
        print("STOP:\n  " + "\n  ".join(bad))
        sys.exit(1)
    if not check_only and changed:
        after = json.loads(text)
        diffs = []
        for k in set(before) | set(after):
            if before.get(k) == after.get(k):
                continue
            for t in set(before[k]["tests"]) | set(after[k]["tests"]):
                b, a2 = before[k]["tests"].get(t), after[k]["tests"].get(t)
                if b != a2:
                    diffs.append((k, t, b, a2))
            if {**before[k], "tests": None} != {**after[k], "tests": None}:
                bad.append(f"{k}: a field other than a test complexity changed")
        for k, t, b, a2 in diffs:
            if not (k in TARGETS and t in TARGETS[k] and b == {**a2, "complexity": "HIGH"} and a2["complexity"] == "MODERATE"):
                bad.append(f"unexpected change {k} {t}: {b} -> {a2}")
        if bad or len(diffs) != changed:
            print("STOP (nothing written):\n  " + "\n  ".join(bad or [f"{len(diffs)} changes found, {changed} made"]))
            sys.exit(1)
        with open(PATH, "wb") as f:
            f.write(text.encode("utf-8"))
    total = sum(len(v) for v in TARGETS.values())
    print(f"{'checked' if check_only else 'changed'} {changed if not check_only else total} analyte(s) on {len(TARGETS)} instruments; "
          f"every listed analyte reads MODERATE")
    for inst, names in left_high.items():
        print(f"  left HIGH (no FDA record for it): {inst}: {', '.join(names) if names else 'none'}")
    print("PASS")


if __name__ == "__main__":
    main()
