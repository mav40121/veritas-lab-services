#!/usr/bin/env python3
"""Receipt for scripts/check_customer_scope.py (customer-scope-gate).

Runs the check on sample PR bodies, both in-process and as the workflow runs
it (PR_BODY in the environment), and prints PASS/FAIL per case. Exits 1 if any
case doesn't come out as expected.
"""

from __future__ import annotations

import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from check_customer_scope import check  # noqa: E402

CASES = [
    # (name, body, expected_ok)
    ("1 missing section", "## Summary\nAdds a thing.\n\n## Testing\nRan it.\n", False),
    ("2 Only: an organization", "## Summary\nx\n\n## Who this changes\nOnly: Lifepoint Health organization\n\n## Testing\ny\n", True),
    (
        "3 Every lab with Michael's go",
        "## Who this changes\nEvery lab\nMichael's go: \"1, but from 1/1/27\"\n",
        True,
    ),
    ("4 Every lab without a go", "## Who this changes\nEvery lab\n", False),
    ("5 No customer-visible change", "## Who this changes\n- No customer-visible change (CI only)\n", True),
    (
        "6 two scopes at once",
        "## Who this changes\nOnly: Redington-Fairview lab 34\nEvery lab\nMichael's go: \"yes for everyone please\"\n",
        False,
    ),
    ("7 section with no scope line", "## Who this changes\nA few labs, probably.\n\n## Testing\nz\n", False),
    ("8 Only: with nothing after it", "## Who this changes\nOnly:\n", False),
    ("9 Every lab, go too short", "## Who this changes\nEvery lab\nMichael's go: \"1\"\n", False),
    ("10 Every lab, go not quoted", "## Who this changes\nEvery lab\nMichael's go: 1, but from 1/1/27\n", False),
    (
        "11 Every lab, curly quotes and apostrophe, bold",
        "## Who this changes\n**Every lab**\n- Michael\u2019s go: \u201cGive them a way to group them.\u201d\n",
        True,
    ),
    (
        "12 scope word only in a later section",
        "## Who this changes\nTBD\n\n## Notes\nEvery lab\n",
        False,
    ),
    (
        "13 scope inside a code block doesn't count",
        "## Who this changes\n```\nEvery lab\n```\n",
        False,
    ),
    ("14 empty body", "", False),
    (
        "15 'every lab' mid-sentence is not a scope",
        "## Who this changes\nOnly: Lifepoint Health organization; not every lab\n",
        True,
    ),
    ("16 CRLF line endings", "## Who this changes\r\nNo customer-visible change\r\n", True),
]


def run_as_workflow(body: str) -> int:
    env = dict(os.environ)
    env["PR_BODY"] = body
    env["PYTHONIOENCODING"] = "utf-8"
    r = subprocess.run(
        [sys.executable, os.path.join(HERE, "check_customer_scope.py")],
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    return r.returncode


def main() -> int:
    failures = 0
    print(f"{'case':52} {'expect':7} {'got':5} {'exit':4}  result")
    for name, body, expected in CASES:
        ok, message = check(body)
        code = run_as_workflow(body)
        good = ok == expected and code == (0 if expected else 1)
        if not good:
            failures += 1
        first = message.splitlines()[0] if message else ""
        print(f"{name:52} {'pass' if expected else 'fail':7} {'pass' if ok else 'fail':5} {code:<4}  {'PASS' if good else 'FAIL'}  | {first[:90]}")
    print()
    print("ALL PASS" if failures == 0 else f"{failures} FAILED")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
