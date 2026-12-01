"""uv run python -m unittest discover tests"""
import unittest

from myllama_worker import page

PARA = "<p>" + "This paragraph is the article's own text about extraction, long enough to count. " * 3 + "</p>"
HTML = f"""<html><head><title>How pages become text | Example News</title>
<meta property="article:published_time" content="2026-11-30"></head><body>
<header><nav><a href="/">Home</a> <a href="/news">News</a> <a href="/login">Sign in</a></nav></header>
<main><article><h1>How pages become text</h1>{PARA}<h2>Tables</h2>
<table><tr><th>Step</th><th>Tool</th></tr><tr><td>HTML</td><td>trafilatura</td></tr></table>{PARA}{PARA}
</article></main><footer>© 2026 Example News. All rights reserved.</footer></body></html>"""


class PageTest(unittest.TestCase):
    def test_main_text_as_markdown(self):
        self.assertTrue(page.available().startswith("trafilatura"))
        r = page.extract(HTML, "https://news.test/a")
        self.assertIn("## Tables", r["markdown"])
        self.assertIn("| Step | Tool |", r["markdown"])
        self.assertIn("article's own text", r["markdown"])
        self.assertNotIn("Sign in", r["markdown"])
        self.assertNotIn("All rights reserved", r["markdown"])
        self.assertEqual(r["title"], "How pages become text")
        self.assertEqual(r["date"], "2026-11-30")

    def test_empty_page(self):
        with self.assertRaises(ValueError):
            page.extract("  ", None)


if __name__ == "__main__":
    unittest.main()
