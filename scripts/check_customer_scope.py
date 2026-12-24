#!/usr/bin/env python3
"""customer-scope-gate: every PR says who the change reaches.

Michael 2026-12-24: "When we get a client email with a good idea, we make
changes to the site. What if it is an equivalent (or bad) idea? We cant be
changing other users. WHat will prevent that?"

A PR body must hold a "## Who this changes" section naming exactly ONE scope,
each on its own line (a leading bullet or bold marks are fine):

    Only: <organization or lab>     (a setting for that customer; everyone
                                     else keeps today's default)
    Every lab                       (changes every customer; needs Michael's
                                     go in his words, below)
    No customer-visible change      (CI, scripts, docs, internal tooling)

"Every lab" also needs a line in the section starting  Michael's go:  with his
words in quotes, at least 10 characters inside the quotes.

Input: the PR body from the PR_BODY environment variable (the workflow passes
it through env, never through ${{ }} in a script), or from a file named as the
first argument. Exit 0 = pass, 1 = fail. Every failure says what is missing.
"""

from __future__ import annotations

import os
import re
import sys

HEADING_RE = re.compile(r"^\s{0,3}#{1,6}\s*who this changes\s*:?\s*#*\s*$", re.IGNORECASE)
ANY_HEADING_RE = re.compile(r"^\s{0,3}#{1,6}\s")
# A line's leading list/quote/bold markers, stripped before matching a scope.
LEAD_RE = re.compile(r"^[\s>*_+\-]*")

ONLY_RE = re.compile(r"^only\s*:\s*(.*)$", re.IGNORECASE)
EVERY_RE = re.compile(r"^every\s+lab\b", re.IGNORECASE)
NONE_RE = re.compile(r"^no\s+customer[\s-]visible\s+change\b", re.IGNORECASE)
GO_RE = re.compile(r"^michael[\u2019']s\s+go\s*:\s*(.*)$", re.IGNORECASE)
QUOTED_RE = re.compile(r"\"([^\"]*)\"|\u201c([^\u201d]*)\u201d")

HOW_TO = (
    "Add this to the PR description, with exactly one scope line:\n"
    "\n"
    "  ## Who this changes\n"
    "  Only: <the organization or lab it changes>\n"
    "\n"
    "or 'Every lab' (plus a line  Michael's go: \"<his words>\"),\n"
    "or 'No customer-visible change'.\n"
    "A client's preference is built as a setting for that client only; a change\n"
    "for every lab needs Michael's explicit go (CLAUDE.md, 'Client asks: who this changes')."
)


def normalize(line: str) -> str:
    line = line.replace("**", "").replace("__", "")
    return LEAD_RE.sub("", line).strip()


def section_lines(body: str) -> list[str] | None:
    lines = body.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    out: list[str] | None = None
    in_fence = False
    for line in lines:
        if line.lstrip().startswith("```"):
            in_fence = not in_fence
            if out is not None:
                out.append(line)
            continue
        if not in_fence and HEADING_RE.match(line):
            if out is not None:
                # A second "Who this changes" heading: treat as part of the same check.
                continue
            out = []
            continue
        if out is not None:
            if not in_fence and ANY_HEADING_RE.match(line):
                break
            out.append(line)
    return out


def check(body: str | None) -> tuple[bool, str]:
    body = body or ""
    sec = section_lines(body)
    if sec is None:
        return False, "FAIL: this PR has no '## Who this changes' section.\n\n" + HOW_TO

    scopes: list[str] = []
    only_targets: list[str] = []
    go_quotes: list[str] = []
    go_lines = 0
    in_fence = False
    for raw in sec:
        if raw.lstrip().startswith("```"):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        line = normalize(raw)
        if not line:
            continue
        m = ONLY_RE.match(line)
        if m:
            scopes.append("Only")
            only_targets.append(m.group(1).strip())
            continue
        if EVERY_RE.match(line):
            scopes.append("Every lab")
            continue
        if NONE_RE.match(line):
            scopes.append("No customer-visible change")
            continue
        g = GO_RE.match(line)
        if g:
            go_lines += 1
            for q in QUOTED_RE.finditer(g.group(1)):
                go_quotes.append((q.group(1) if q.group(1) is not None else q.group(2)).strip())

    distinct = sorted(set(scopes))
    if not scopes:
        return False, (
            "FAIL: the 'Who this changes' section is there, but it doesn't name who the change reaches.\n\n"
            + HOW_TO
        )
    if len(distinct) > 1:
        return False, (
            "FAIL: the 'Who this changes' section names more than one scope ("
            + ", ".join(distinct)
            + "). Pick the one that is true for this PR.\n\n"
            + HOW_TO
        )
    # Several "Only:" lines are fine (two organizations, say), as long as each names one.
    scope = distinct[0]

    if scope == "Only":
        empty = [t for t in only_targets if len(re.sub(r"[\s*_`<>]", "", t)) < 2]
        if empty:
            return False, (
                "FAIL: 'Only:' needs the organization or lab this PR changes, written after it "
                "(for example 'Only: Lifepoint Health organization').\n\n" + HOW_TO
            )
        return True, "PASS: scope is Only: " + "; ".join(only_targets)

    if scope == "Every lab":
        good = [q for q in go_quotes if len(q) >= 10]
        if not good:
            if go_quotes:
                why = "the quote after Michael's go: is shorter than 10 characters"
            elif go_lines:
                why = "the Michael's go: line doesn't put his words in quotes"
            else:
                why = "there is no line starting  Michael's go:  with his words in quotes"
            return False, (
                "FAIL: 'Every lab' changes every customer, so it needs Michael's explicit go, and "
                + why
                + ".\nAdd a line to the section like:\n\n"
                '  Michael\'s go: "<his words approving the change for every lab>"\n\n'
                "If the change came from one client's preference, build it as a setting for that "
                "client instead and use 'Only:'."
            )
        return True, 'PASS: scope is Every lab, with Michael\'s go: "' + good[0] + '"'

    return True, "PASS: scope is No customer-visible change"


def main() -> int:
    if len(sys.argv) > 1:
        with open(sys.argv[1], encoding="utf-8") as f:
            body = f.read()
    else:
        body = os.environ.get("PR_BODY", "")
    ok, message = check(body)
    print(message)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
