"""uv run python -m unittest discover tests"""
import pathlib
import unittest

from myllama_worker import extract as ex

FIX = pathlib.Path(__file__).parent / "fixtures"


class ExtractTest(unittest.TestCase):
    def test_pdf_tables_and_pages(self):
        r = ex.extract(str(FIX / "report.pdf"))
        self.assertEqual(r["pages"], 2)
        self.assertEqual(r["tables"], 2)
        self.assertEqual(r["quality"], "text")
        self.assertIn("<!-- page 2 -->", r["markdown"])
        self.assertRegex(r["markdown"], r"\|\s*DACH\s*\|\s*2,010\s*\|\s*1,950\s*\|\s*1,890\s*\|")

    def test_ocr_rows_stay_together(self):
        # (text, confidence, (x, y, w, h)), y from the bottom
        found = [("1,655", 1, (0.7, 0.50, 0.1, 0.02)), ("Nordics", 1, (0.1, 0.505, 0.1, 0.02)), ("Title", 1, (0.1, 0.9, 0.3, 0.03))]
        self.assertEqual(ex._rows(found), "Title\nNordics | 1,655")

    def test_unsupported(self):
        with self.assertRaises(ValueError):
            ex.extract(__file__)


if __name__ == "__main__":
    unittest.main()
