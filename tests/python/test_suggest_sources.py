from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import textwrap
import unittest


spec = spec_from_file_location("suggest_sources", Path(__file__).parents[2] / "python/suggest_sources.py")
reader = module_from_spec(spec)
spec.loader.exec_module(reader)


def inspect(body, extra_import="", setup="self.store = Reader()"):
    source = f"""from library.store import Store as Reader
{extra_import}
class Case:
    def setUp(self):
        {setup}
    def test_lookup(self):
{textwrap.indent(textwrap.dedent(body), '        ')}
"""
    return reader.inspect_source(source, ["tests.test_store.Case.test_lookup"], mutations=True)[0]


class SuggestSourcesTest(unittest.TestCase):
    def test_function_ranges_include_decorators_but_ignore_ambiguous_and_nested_definitions(self):
        source = "\n".join([
            "class Store:", "    @staticmethod", "    def read(", "        item,", "    ):",
            "        def helper(): pass", "        return item", "class Other:", "    def read(self): pass",
            "    def read(self): pass", "async def render(): pass", "def bound(): pass", "bound = 1",
        ])
        self.assertEqual(reader.function_ranges(source), {
            "Store.read": {"start": 2, "end": 7}, "render": {"start": 11, "end": 11},
        })
        self.assertEqual(reader.function_ranges("def broken("), {})

    def test_narrows_bindings_to_one_method_without_running_nested_code(self):
        result = inspect("""
            def helper():
                return Reader().hidden()["foo"]
            self.assertEqual(self.store.read()["id"], 1)
            Reader.preview()["title"]
        """)
        self.assertEqual([call["target"] for call in result["calls"]],
                         ["library.store:Store.read", "library.store:Store.preview"])
        self.assertNotIn("Store.hidden", [ref["symbol"] for ref in result["references"]])

    def test_fixture_assignments_and_deletes_do_not_inherit_the_setup_target(self):
        for replace in ("self.store = untracked()", "del self.store", "if flag: self.store = untracked()",
                        "self.store, _ = pair", "self.store = untracked()\nself.store = other()"):
            with self.subTest(replace=replace):
                result = inspect(replace + "\nself.store.read()['id']")
                self.assertEqual(result, dict(references=[], calls=[]))
        replaced = inspect("self.store = NewReader()\nself.store.read()['id']", "from new import NewReader")
        self.assertEqual([call["target"] for call in replaced["calls"]], ["new:NewReader.read"])

    def test_ambiguous_import_or_local_rebinding_does_not_resolve_to_the_imported_class(self):
        for extra in ("from other import Reader", "Reader = object()", "from .other import Reader"):
            with self.subTest(extra=extra):
                self.assertEqual(inspect("self.store.read()['id']", extra), dict(references=[], calls=[]))
        for local in ("Reader = factory()", "from other import Reader", "del Reader",
                      "try: pass\nexcept Exception as Reader: pass"):
            with self.subTest(local=local):
                self.assertEqual(inspect(local + "\nReader().read()['id']"), dict(references=[], calls=[]))
