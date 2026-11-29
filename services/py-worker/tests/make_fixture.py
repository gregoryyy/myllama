"""Builds the worker's test PDFs with permissive libraries only:

- tests/fixtures/report.pdf: two pages of text, each with a ruled (vector) table (reportlab, BSD);
- tests/fixtures/scanned.pdf: page 1 of report.pdf as an image only, no text layer (pypdfium2 renders it).

    uv run --with reportlab python tests/make_fixture.py
"""
import io
import pathlib

import pypdfium2 as pdfium
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

FIXTURES = pathlib.Path(__file__).parent / "fixtures"
WIDTH, HEIGHT = A4  # 595 × 842 points

PAGES = [
    (
        "Northwind Quarterly Report 2026",
        "This report summarises revenue by region for the first three quarters of 2026. "
        "All figures are in thousands of euros. Growth was driven by the Nordics and Iberia.",
        "Revenue by region",
        [["Region", "Q1", "Q2", "Q3"], ["Nordics", "1,240", "1,380", "1,655"], ["DACH", "2,010", "1,950", "1,890"], ["Iberia", "760", "845", "1,020"], ["Benelux", "980", "1,005", "1,610"]],
    ),
    (
        "Outlook",
        "The board expects DACH to stabilise in Q4. Headcount grew from 212 to 238 employees between January and September.",
        "Headcount by team",
        [["Team", "January", "September"], ["Engineering", "88", "101"], ["Sales", "64", "71"], ["Operations", "60", "66"]],
    ),
]


def y(top: float) -> float:
    """reportlab measures from the bottom; the layout below is written from the top."""
    return HEIGHT - top


def wrap(c: canvas.Canvas, text: str, font: str, size: float, width: float) -> list[str]:
    lines, line = [], ""
    for word in text.split():
        trial = f"{line} {word}".strip()
        if c.stringWidth(trial, font, size) > width and line:
            lines.append(line)
            line = word
        else:
            line = trial
    return lines + [line] if line else lines


def draw_table(c: canvas.Canvas, top: float, rows: list[list[str]]) -> None:
    left, width, h = 72, 420, 22
    w = width / len(rows[0])
    c.setLineWidth(0.6)
    for r, row in enumerate(rows):
        row_top = top + r * h
        for col, cell in enumerate(row):
            x = left + col * w
            c.rect(x, y(row_top + h), w, h)
            font = "Helvetica-Bold" if r == 0 else "Helvetica"
            c.setFont(font, 10)
            if col == 0:
                c.drawString(x + 4, y(row_top + 15), cell)
            else:
                c.drawRightString(x + w - 4, y(row_top + 15), cell)


def report() -> pathlib.Path:
    out = FIXTURES / "report.pdf"
    out.parent.mkdir(exist_ok=True)
    c = canvas.Canvas(str(out), pagesize=A4)
    c.setTitle("Northwind Quarterly Report 2026")
    c.setAuthor("Finance")
    for title, para, caption, rows in PAGES:
        c.setFont("Helvetica-Bold", 20)
        c.drawString(72, y(90), title)
        c.setFont("Helvetica", 11)
        for i, line in enumerate(wrap(c, para, "Helvetica", 11, 451)):
            c.drawString(72, y(122 + i * 14), line)
        c.setFont("Helvetica-Bold", 14)
        c.drawString(72, y(200), caption)
        draw_table(c, 215, rows)
        c.showPage()
    c.save()
    return out


def scanned() -> pathlib.Path:
    out = FIXTURES / "scanned.pdf"
    image = pdfium.PdfDocument(str(FIXTURES / "report.pdf"))[0].render(scale=150 / 72).to_pil()
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    c = canvas.Canvas(str(out), pagesize=A4)
    c.drawImage(ImageReader(io.BytesIO(buf.getvalue())), 0, 0, WIDTH, HEIGHT)
    c.showPage()
    c.save()
    return out


if __name__ == "__main__":
    print(report())
    print(scanned())
