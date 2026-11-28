"""Builds tests/fixtures/report.pdf: two pages of text, each with a ruled (vector) table."""
import pathlib

import pymupdf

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


def draw_table(page: pymupdf.Page, top: float, rows: list[list[str]]) -> None:
    left, width, h = 72, 420, 22
    cols = len(rows[0])
    w = width / cols
    for r, row in enumerate(rows):
        y = top + r * h
        for c, cell in enumerate(row):
            rect = pymupdf.Rect(left + c * w, y, left + (c + 1) * w, y + h)
            page.draw_rect(rect, color=(0, 0, 0), width=0.6)
            page.insert_textbox(rect + (4, 5, -4, 0), cell, fontsize=10, fontname="hebo" if r == 0 else "helv", align=0 if c == 0 else 2)


def main() -> None:
    out = pathlib.Path(__file__).parent / "fixtures" / "report.pdf"
    out.parent.mkdir(exist_ok=True)
    doc = pymupdf.open()
    for title, para, caption, rows in PAGES:
        page = doc.new_page(width=595, height=842)
        page.insert_text((72, 90), title, fontsize=20, fontname="hebo")
        page.insert_textbox(pymupdf.Rect(72, 110, 523, 170), para, fontsize=11, fontname="helv")
        page.insert_text((72, 200), caption, fontsize=14, fontname="hebo")
        draw_table(page, 215, rows)
    doc.set_metadata({"title": "Northwind Quarterly Report 2026", "author": "Finance"})
    doc.save(out)
    print(out)


if __name__ == "__main__":
    main()


def scanned() -> None:
    """tests/fixtures/scanned.pdf: page 1 of report.pdf as an image only (no text layer)."""
    src = pymupdf.open(pathlib.Path(__file__).parent / "fixtures" / "report.pdf")
    pix = src[0].get_pixmap(dpi=150)
    doc = pymupdf.open()
    page = doc.new_page(width=595, height=842)
    page.insert_image(page.rect, pixmap=pix)
    doc.save(pathlib.Path(__file__).parent / "fixtures" / "scanned.pdf")


if __name__ == "__main__":
    scanned()
