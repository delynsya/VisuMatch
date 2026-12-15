"""Synthetic (non-lyric) tests for B-roll plan query uniqueness.

Run from ai-service:  python -m unittest tests.test_broll_planning -v
"""

import unittest

from app.services.audio_context import build_fallback_plan
from app.services.llm import ensure_unique_queries


class UniqueQueryTests(unittest.TestCase):
    def test_duplicates_are_replaced_with_on_theme_variants(self):
        segments = [
            {
                "search_query": "woman opening door",
                "keywords": ["woman opening door"],
                "backup_keywords": ["red door"],
                "start": 0,
                "end": 5,
            },
            {
                "search_query": "woman opening door",
                "keywords": ["woman opening door"],
                "backup_keywords": ["red door"],
                "start": 5,
                "end": 10,
            },
            {
                "search_query": "Woman  Opening  Door",
                "keywords": [],
                "backup_keywords": [],
                "start": 10,
                "end": 15,
            },
        ]

        changed = ensure_unique_queries(segments)
        queries = [segment["search_query"].lower() for segment in segments]

        self.assertEqual(len(queries), len(set(queries)))
        self.assertEqual(changed, 2)
        # Every replacement must stay on the same subject ("door").
        self.assertTrue(all("door" in query for query in queries))

    def test_avoid_queries_from_previous_generation(self):
        segments = [
            {
                "search_query": "cyclist bridge dawn",
                "keywords": ["cyclist bridge dawn"],
                "backup_keywords": ["mountain bike"],
                "start": 0,
                "end": 5,
            }
        ]

        changed = ensure_unique_queries(segments, ["cyclist bridge dawn"])

        self.assertEqual(changed, 1)
        self.assertNotEqual(
            segments[0]["search_query"].lower(), "cyclist bridge dawn"
        )

    def test_fallback_plan_never_repeats_a_query(self):
        plan = build_fallback_plan(
            song_title="Synthetic City Song",
            artist=None,
            genre=None,
            context_hint=None,
            transcript=None,
            duration=60,
            range_start=0,
            range_end=60,
            max_clips=12,
        )

        queries = [segment["search_query"].lower() for segment in plan["segments"]]
        self.assertEqual(len(queries), 12)
        self.assertEqual(len(queries), len(set(queries)))
        self.assertTrue(plan["visual_theme"])

    def test_fallback_plan_respects_avoid_queries(self):
        plan = build_fallback_plan(
            song_title="Synthetic City Song",
            artist=None,
            genre=None,
            context_hint=None,
            transcript=None,
            duration=30,
            range_start=0,
            range_end=30,
            max_clips=6,
            avoid_queries=["city street night", "neon city skyline"],
        )

        queries = {segment["search_query"].lower() for segment in plan["segments"]}
        self.assertNotIn("city street night", queries)
        self.assertNotIn("neon city skyline", queries)


if __name__ == "__main__":
    unittest.main()
