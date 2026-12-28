#!/usr/bin/env python3
"""Check that commit subjects follow Conventional Commits 1.0.0 (adopted 2026-12-27).

Checks the commits between `--base` (default `origin/main`) and `HEAD`, leaving out git's merge commits
and commits made before the rule's adoption (`SINCE`), so earlier history is never flagged. A subject
passes when it reads `type(scope)!: description`: a type from `TYPES`, an optional lower-case scope, an
optional `!`, a description starting with a letter, digit or backtick, at most 72 characters in all.
git's own `Revert "..."` subjects pass too.

    python3 commit_subjects.py [--base REV]

Prints one line per finding and exits 1 on any; exits 2 when the base cannot be found (a shallow clone:
fetch the base branch first). The same check as lakeshore's `utils/ci/docs.py`, copied rather than
shared, since each repository owns its own tools. Standard library only.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from datetime import datetime, timezone

SINCE = datetime(2026, 12, 26, 23, 0, tzinfo=timezone.utc)  # 2026-12-27 00:00 Europe/Berlin
TYPES = ("feat", "fix", "docs", "test", "refactor", "perf", "build", "ci", "chore", "revert")
MAX_LEN = 72
SUBJECT = re.compile(rf"^(?:{'|'.join(TYPES)})(?:\([a-z0-9][a-z0-9./-]*\))?!?: [A-Za-z0-9`]")


def check(subject: str) -> str | None:
    """The problem with one subject, or None if it passes."""
    if subject.startswith('Revert "'):
        return None
    if not SUBJECT.match(subject):
        return "not in the form type(scope): description"
    if len(subject) > MAX_LEN:
        return f"longer than {MAX_LEN} characters"
    return None


def commits(base: str) -> list[tuple[str, datetime, str]]:
    out = subprocess.run(["git", "log", "--no-merges", "--format=%H%x1f%ct%x1f%s", f"{base}..HEAD"],
                         capture_output=True, text=True, check=True).stdout
    rows = []
    for line in out.splitlines():
        sha, stamp, subject = line.split("\x1f", 2)
        rows.append((sha, datetime.fromtimestamp(int(stamp), timezone.utc), subject))
    return rows


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--base", default="origin/main", help="commits after it are checked")
    args = parser.parse_args(argv)
    known = subprocess.run(["git", "rev-parse", "--verify", "--quiet", f"{args.base}^{{commit}}"],
                           capture_output=True, text=True)
    if known.returncode != 0:
        print(f"commit subjects: base {args.base!r} not found; fetch it (a shallow clone has no base)",
              file=sys.stderr)
        return 2
    findings = [f"{sha[:9]}: subject {problem}: {subject}"
                for sha, when, subject in commits(args.base)
                if when >= SINCE and (problem := check(subject))]
    for f in findings:
        print(f)
    if not findings:
        print("commit subjects: ok")
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main())
