"""The reranker's windows (M31); the model itself isn't loaded here."""
import unittest

from myllama_worker import rerank


class WindowsTest(unittest.TestCase):
    def test_short_passage_is_one_window(self):
        self.assertEqual(rerank.windows("a short passage"), ["a short passage"])

    def test_long_passage_overlaps_and_covers_the_end(self):
        words = [f"w{i}" for i in range(500)]
        ws = rerank.windows(" ".join(words))
        self.assertTrue(all(len(w.split()) <= rerank.WINDOW_WORDS for w in ws))
        self.assertEqual(ws[0].split()[0], "w0")
        self.assertIn("w499", ws[-1].split())
        # neighbours share words, so an answer across a window edge is read whole somewhere
        self.assertTrue(set(ws[0].split()) & set(ws[1].split()))


if __name__ == "__main__":
    unittest.main()
