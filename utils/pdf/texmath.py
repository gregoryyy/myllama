"""Rewrite LaTeX-style math delimiters to the dollar syntax pandoc's gfm reader understands.

Used by `just pdf` (from lakeshore). Exports from chat assistants write display math as \\[ … \\] and inline math as
\\( … \\). GitHub-flavoured Markdown reads \\[ as an escaped bracket, so pandoc loses the math. This
filter turns display blocks into $$ … $$ and inline math into $…$ before pandoc parses the file. The
source file is never changed. Fenced code blocks and inline code spans are left alone.

Usage: python3 -I texmath.py SOURCE.md > OUT.md
"""

import re
import sys

FENCE = re.compile(r"^\s*(```|~~~)")
INLINE = re.compile(r"\\\((.+?)\\\)")
CODE_SPAN = re.compile(r"(`+)(.+?)\1")
ONE_LINE_DISPLAY = re.compile(r"^(\s*)\\\[(.+)\\\]\s*$")
QUOTED = re.compile(r'"([^"\n]*)"')
TEXT_GROUP = re.compile(r"\\(?:text|textrm|textit|mathrm|mbox)\{[^{}]*\}")


def math_body(tex: str) -> str:
    """Wrap quoted strings in \\text{…}: LaTeX accepts "ACME" in math, pandoc's math parser doesn't.

    Quotes already inside a \\text{…} group are left alone."""
    out, pos = [], 0
    for group in TEXT_GROUP.finditer(tex):
        out.append(QUOTED.sub(lambda m: '\\text{"' + m.group(1) + '"}', tex[pos : group.start()]))
        out.append(group.group(0))
        pos = group.end()
    out.append(QUOTED.sub(lambda m: '\\text{"' + m.group(1) + '"}', tex[pos:]))
    return "".join(out)


def inline_math(text: str) -> str:
    """Replace \\( … \\) with $…$ outside code spans; pandoc needs no space inside the dollars."""
    out, pos = [], 0
    for span in CODE_SPAN.finditer(text):
        out.append(INLINE.sub(lambda m: f"${math_body(m.group(1).strip())}$", text[pos : span.start()]))
        out.append(span.group(0))
        pos = span.end()
    out.append(INLINE.sub(lambda m: f"${math_body(m.group(1).strip())}$", text[pos:]))
    return "".join(out)


def convert(lines: list[str]) -> list[str]:
    """Display blocks become one $$ … $$ line: pandoc parses blocks before math, so a body line
    starting with = or - would make a setext heading, + or 1. a list, # a heading, > a quote."""
    out: list[str] = []
    fence: str | None = None
    display: list[str] | None = None
    indent = ""
    for line in lines:
        marker = FENCE.match(line)
        if fence is not None:
            if marker and marker.group(1) == fence:
                fence = None
            out.append(line)
            continue
        if marker and display is None:
            fence = marker.group(1)
            out.append(line)
            continue
        stripped = line.strip()
        if display is None and stripped == "\\[":
            display, indent = [], line[: len(line) - len(line.lstrip())]
        elif display is not None and stripped == "\\]":
            out.append(f"{indent}$${math_body(' '.join(display))}$$\n")
            display = None
        elif display is not None:
            if stripped:
                display.append(stripped)
        elif m := ONE_LINE_DISPLAY.match(line):
            out.append(f"{m.group(1)}$${math_body(m.group(2).strip())}$$\n")
        else:
            out.append(inline_math(line))
    if display is not None:  # unclosed \[: keep the lines as they were
        out.append(f"{indent}\\[\n" + "".join(f"{indent}{d}\n" for d in display))
    return out


if __name__ == "__main__":
    with open(sys.argv[1], encoding="utf-8") as f:
        sys.stdout.write("".join(convert(f.readlines())))
