import json
import subprocess
import sys
import textwrap
import unittest
from pathlib import Path


CHECKER = Path(__file__).resolve().parents[2] / "python" / "check_assertions.py"


class CheckAssertionsTest(unittest.TestCase):
    def check(self, source, *cases):
        payload = {
            "source": textwrap.dedent(source).lstrip(),
            "tests": [{"id": name, "fields": fields} for name, fields in cases],
        }
        result = subprocess.run(
            [sys.executable, "-I", "-S", "-B", str(CHECKER)],
            input=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            capture_output=True, timeout=10,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, b"")
        return json.loads(result.stdout)

    def test_only_mapped_method_assertions_count_not_setup_or_messages(self):
        self.assertEqual(self.check("""
            raise RuntimeError("此代码不能执行")
            class Records:
                def test_find(self):
                    insert(role="writer", occurred_at=now)
                    row = lookup()
                    self.assertEqual(row["id"], 10, row["role"])
                    assert row.text == "role", row.occurred_at
                def test_other(self):
                    self.assertEqual(row.role, "writer")
                    self.assertEqual(row["occurred_at"], now)
        """, ("pkg.test_records.Records.test_find", ["role", "occurred_at", "text", "id"]),
             ("pkg.test_records.Records.test_other", ["occurred_at", "role"])), [
            [
                {"field": "role", "status": "missing", "line": 3},
                {"field": "occurred_at", "status": "missing", "line": 3},
                {"field": "text", "status": "direct", "line": 7},
                {"field": "id", "status": "direct", "line": 6},
            ],
            [
                {"field": "occurred_at", "status": "direct", "line": 10},
                {"field": "role", "status": "direct", "line": 9},
            ],
        ])

    def test_boundary_checks_are_distinct_from_test_data_and_text_assertions(self):
        self.assertEqual(self.check("""
            class Excerpts:
                def test_body(self):
                    start, end = 1, 5
                    add_span(start, end)
                    def view():
                        return fetch()
                    self.assertEqual([q["text"] for q in view()], ["word"])
                def test_ranges(self):
                    self.assertEqual(
                        [(q["start"], q["end"]) for q in view()], [(1, 5)]
                    )
                    self.assertTrue(result.active, result.hidden)
                    self.assertIn(result["lang"], allowed, msg=result.hidden)
                    self.assertIsNotNone(result.source, result.hidden)
        """, ("test_a.Excerpts.test_body", ["start", "end", "text"]),
             ("test_a.Excerpts.test_ranges", ["start", "end", "active", "lang", "source", "hidden"])), [
            [
                {"field": "start", "status": "missing", "line": 2},
                {"field": "end", "status": "missing", "line": 2},
                {"field": "text", "status": "direct", "line": 7},
            ],
            [
                {"field": "start", "status": "direct", "line": 9},
                {"field": "end", "status": "direct", "line": 9},
                {"field": "active", "status": "direct", "line": 12},
                {"field": "lang", "status": "direct", "line": 13},
                {"field": "source", "status": "direct", "line": 14},
                {"field": "hidden", "status": "missing", "line": 8},
            ],
        ])

    def test_unknown_when_id_is_inexact_redefined_or_decorated(self):
        cases = (
            "m.Logger.test_a", "m.Log.test", "m.Log.test_b", "m.Log.test_c",
            "m.Log.test_d", "m.Log.test_e", "m.Log.test_f", "m.Other.test_a", "Log.test_a",
        )
        self.assertEqual(self.check("""
            class Log:
                def test_a(self): assert result.id
                def test_b(self): assert result.id
                def test_b(self): pass
                def test_c(self): assert result.id
                test_c = test_a
                @replace
                def test_d(self): assert result.id
                def test_e(self): assert result.id
                if condition:
                    def test_e(self): pass
                def test_f(self): assert result.id
            Log.test_f = other
            class Other:
                def test_a(self): assert result.id
            class Other:
                pass
        """, *((name, ["id"]) for name in cases)), [[{"field": "id", "status": "unknown"}]] * len(cases))

    def test_indirect_and_optional_checks_are_not_direct(self):
        self.assertEqual(self.check("""
            class Entries:
                def test_show(self):
                    # assert obj.label
                    def helper():
                        self.assertTrue(obj.label)
                    label = "label"
                    self.assertTrue(label)
                    actor = obj["actor"]
                    self.assertEqual(actor, "user")
                    self.assertTrue(format(obj.created))
                    self.assertEqual(obj.get("lang"), "fr")
                    if enabled:
                        assert obj.hidden
                    obj.state = "draft"
                    obj["name"] = "Ada"
                    print(obj.slug)
                    self.assertTrue(obj.slug)
                def test_dynamic(self):
                    assert obj[field]
                    assert obj.slug
        """, ("m.Entries.test_show", ["actor", "created", "lang", "hidden", "state", "name", "label", "slug"]),
             ("m.Entries.test_dynamic", ["unknown_key", "slug"])), [
            [
                {"field": "actor", "status": "unknown", "line": 8},
                {"field": "created", "status": "unknown", "line": 10},
                {"field": "lang", "status": "unknown", "line": 11},
                {"field": "hidden", "status": "unknown", "line": 13},
                {"field": "state", "status": "missing", "line": 2},
                {"field": "name", "status": "missing", "line": 2},
                {"field": "label", "status": "missing", "line": 2},
                {"field": "slug", "status": "direct", "line": 17},
            ],
            [
                {"field": "unknown_key", "status": "unknown", "line": 19},
                {"field": "slug", "status": "direct", "line": 20},
            ],
        ])

    def test_ambiguity_cannot_promote_dead_code_or_shadowed_checks(self):
        self.assertEqual(self.check("""
            class Rows:
                def test_skip(self):
                    return
                    self.assertTrue(row.role)
                def test_data(self):
                    self.assertEqual({"role": "author"}["role"], "author")
                    self.assertEqual(*values, row.name)
                    self.assertTrue((row.id, "message"))
            class Custom:
                def assertEqual(self, a, b): pass
                def test_override(self):
                    self.assertEqual(row.role, "x")
            class Rebind:
                def test_override(self):
                    self.assertEqual = print
                    self.assertEqual(row.role, "x")
        """, ("m.Rows.test_skip", ["role"]),
             ("m.Rows.test_data", ["role", "name", "id"]),
             ("m.Custom.test_override", ["role"]),
             ("m.Rebind.test_override", ["role"])), [
            [{"field": "role", "status": "missing", "line": 2}],
            [
                {"field": "role", "status": "unknown", "line": 6},
                {"field": "name", "status": "unknown", "line": 7},
                {"field": "id", "status": "unknown", "line": 8},
            ],
            [{"field": "role", "status": "unknown"}],
            [{"field": "role", "status": "unknown"}],
        ])

    def test_simple_reads_are_not_assertions_and_indirect_fields_need_review(self):
        self.assertEqual(self.check("""
            class Rows:
                def test_row(self):
                    request = build(form.role)
                    row = fetch(request)
                    print(row.role)
                    row["role"]
                    assert row["roleName"] == "author"
                    self.assertTrue(normalize(row.name))
                    self.assertCustom(row.created)
        """, ("m.Rows.test_row", ["role", "name", "created"])), [[
            {"field": "role", "status": "missing", "line": 2},
            {"field": "name", "status": "unknown", "line": 8},
            {"field": "created", "status": "unknown", "line": 9},
        ]])

    def test_invalid_or_oversized_source_returns_unknown_without_echoing_diagnostics(self):
        prefix = "class A:\n    def test_x(self): assert row.id\n"
        for source in ("# private\nif ?", "bad\x00source", prefix + "#" + "中" * 350_000):
            with self.subTest(byte_count=len(source.encode("utf-8"))):
                self.assertEqual(self.check(source, ("m.A.test_x", ["id"])), [
                    [{"field": "id", "status": "unknown"}],
                ])


if __name__ == "__main__":
    unittest.main()
