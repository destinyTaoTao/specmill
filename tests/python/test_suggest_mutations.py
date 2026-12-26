import ast
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import textwrap
import unittest


spec = spec_from_file_location("suggest_mutations", Path(__file__).parents[2] / "python/suggest_mutations.py")
planner = module_from_spec(spec)
spec.loader.exec_module(planner)


def paths(body):
    method = ast.parse("def test_read(self):\n" + textwrap.indent(textwrap.dedent(body), "    ")).body[0]
    calls = {
        node: "data:Store." + node.func.attr for node in ast.walk(method)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
        and node.func.attr in ("read", "extra")
    }
    return [(row["target"], row["path"], row["fields"]) for row in planner.mutation_paths(method, calls)]


class SuggestMutationsTest(unittest.TestCase):
    def test_tracks_return_aliases_subscripts_and_unpacking_without_assuming_every_key_is_a_path(self):
        self.assertEqual(paths("""
            result = self.store.read()
            hit, = result["evidence"]
            self.assertEqual(hit["text"], body[hit["start"]:hit["end"]])
            self.assertTrue(hit["active"])
        """), [("data:Store.read", ["evidence", "*"], ["active", "end", "start", "text"])])
        self.assertEqual(paths("""
            record = Store().read()["outer"][0]["inner"][-1]
            self.assertIsNotNone(record["role"])
        """), [("data:Store.read", ["outer", "*", "inner", "*"], ["role"])])
        self.assertEqual(paths("""
            self.store.extra()
            item = self.store.read()
            self.assertEqual(item["role"], item["role"])
        """), [("data:Store.read", [], ["role"])])

    def test_does_not_execute_or_follow_nested_functions_or_unrelated_calls(self):
        self.assertEqual(paths("""
            def helper():
                return self.store.extra()["items"][0]
            self.assertEqual(self.store.read()["quotes"], [])
            with self.assertRaises(ValueError):
                self.store.read()
        """), [("data:Store.read", ["quotes", "*"], [])])

    def test_keeps_distinct_dictionary_levels_or_calls_separate_for_review(self):
        self.assertCountEqual(paths("""
            result = self.store.read()
            self.assertEqual(result["count"], 1)
            self.assertIsNotNone(result["rows"][0]["role"])
            self.assertEqual(self.store.extra()["id"], 2)
        """), [("data:Store.read", [], ["count"]), ("data:Store.read", ["rows", "*"], ["role"]),
               ("data:Store.extra", [], ["id"])])

    def test_unresolved_paths_and_shadowing_do_not_fall_back_to_a_guessed_root(self):
        for statement in (
            "self.store.read()[key]['role']",
            "self.store.read()['rows'][index]['role']",
            "self.store.read()['*']['role']",
            "self.store.read()['x-y']['role']",
            "row = self.store.read()\nrow = other\nself.assertTrue(row['role'])",
            "row = self.store.read()\nif ok: row = other\nself.assertTrue(row['role'])",
            "self.store.read()" + "['items']" * 18,
            "self.store.read()",
        ):
            with self.subTest(statement=statement):
                self.assertEqual(paths(statement), [])

    def test_targets_must_have_a_single_local_synchronous_definition(self):
        source = textwrap.dedent("""
            raise RuntimeError("must not import")
            class Store:
                def read(self): pass
                @classmethod
                def all(cls): pass
                async def fetch(self): pass
                @property
                def prop(self): pass
                def shadow(self): pass
                def shadow(self): pass
            class Duplicate:
                def read(self): pass
            class Duplicate:
                def read(self): pass
        """)
        self.assertCountEqual(planner.defined_methods(source), ["Store.read", "Store.all"])
        self.assertFalse(planner.defined_methods("def invalid"))
