import json
import os
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path


RUNNER = Path(__file__).resolve().parents[2] / "python" / "specmill_mutate.py"


class MutationRunnerTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.repo = self.root / "repo"
        self.repo.mkdir()
        self.report = self.root / "report.json"
        self.plan = self.root / "plan.json"
        self.env = {k: v for k, v in os.environ.items() if not k.upper().startswith("GIT_")}
        self.env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")
        self.git("init", "-q")
        (self.repo / "src").mkdir()
        (self.repo / "tests").mkdir()
        (self.repo / "tests/__init__.py").touch()
        (self.repo / "src/example.py").write_text(textwrap.dedent("""
            class Store:
                def find(self):
                    return {"items": [{"role": "private-value", "start": 2, "active": True}]}
        """), encoding="utf-8")
        self.case = dict(key="store.find", test="tests.test_rows.Rows.test_read",
                         target="example:Store.find", path=["items", "*"], fields=["role", "start", "active"])

    def git(self, *args):
        return subprocess.check_output(
            ["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", *args],
            cwd=self.repo, env=self.env, text=True, timeout=10,
        ).strip()

    def commit(self, source):
        (self.repo / "tests/test_rows.py").write_text(
            "import unittest\nfrom example import Store\n" + textwrap.dedent(source), encoding="utf-8"
        )
        self.git("add", ".")
        self.git("commit", "-qm", "fixture")
        return self.git("rev-parse", "HEAD")

    def run_plan(self, *cases, timeout=5):
        self.plan.write_text(json.dumps(cases), encoding="utf-8")
        return subprocess.run(
            [sys.executable, "-I", "-B", str(RUNNER), "--plan", str(self.plan), "--report", str(self.report),
             "--timeout", str(timeout)],
            cwd=self.repo, env=self.env, capture_output=True, timeout=45,
        )

    def test_isolated_baseline_and_single_field_runs_produce_only_bounded_results(self):
        method = "test_" + "long_description_" * 4
        self.case["test"] = "tests.test_rows.Rows." + method
        commit = self.commit(f"""
            from pathlib import Path
            class Rows(unittest.TestCase):
                def {method}(self):
                    print("private-log")
                    with Path("marker").open("x") as f:
                        f.write("one run only")
                    hit = Store().find()["items"][0]
                    self.assertEqual(hit["role"], "private-value")
                    self.assertTrue(hit["active"])
        """)
        result = self.run_plan(self.case)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((self.repo / "marker").exists())
        self.assertEqual(self.git("status", "--porcelain"), "")
        common = {key: value for key, value in self.case.items() if key != "fields"}
        self.assertEqual(json.loads(self.report.read_bytes()), {
            "format": "specmill-mutations-v1", "commit": commit, "results": [
                {**common, "field": "role", "hits": 1, "status": "killed", "reason": "assertion_failed"},
                {**common, "field": "start", "hits": 1, "status": "survived", "reason": "passed"},
                {**common, "field": "active", "hits": 1, "status": "killed", "reason": "assertion_failed"},
            ],
        })
        self.assertNotIn(b"private", result.stdout + result.stderr + self.report.read_bytes())


    def test_generated_plan_requires_confirmation_for_the_same_clean_commit(self):
        head = self.commit("""
            class Rows(unittest.TestCase):
                def test_read(self):
                    self.assertIn("role", Store().find()["items"][0])
        """)
        self.case["fields"] = ["role"]
        plan = dict(format="specmill-mutation-plan-v1", commit=head, plan=[self.case])
        self.plan.write_text(json.dumps(plan), encoding="utf-8")

        def run(*args):
            return subprocess.run(
                [sys.executable, "-I", "-B", str(RUNNER), "--plan", str(self.plan),
                 "--report", str(self.report), *args],
                cwd=self.repo, env=self.env, capture_output=True, timeout=45,
            )

        for args in [[], ["--confirm-commit", "a" * 40], ["--confirm-commit", head[:12]]]:
            self.assertEqual(run(*args).returncode, 2)
            self.assertFalse(self.report.exists())
        self.assertEqual(run("--confirm-commit", head).returncode, 0)
        self.assertEqual(json.loads(self.report.read_bytes())["results"][0]["status"], "survived")
        self.report.unlink()
        self.git("commit", "--allow-empty", "-qm", "new commit")
        self.assertEqual(run("--confirm-commit", head).returncode, 2)
        self.assertFalse(self.report.exists())

    def test_a_production_assertion_is_not_a_test_assertion(self):
        (self.repo / "src/example.py").write_text(textwrap.dedent("""
            class Store:
                def find(self):
                    return {"active": True}
                def consume(self):
                    assert self.find()["active"]
        """), encoding="utf-8")
        self.commit("""
            class Rows(unittest.TestCase):
                def test_production(self):
                    Store().consume()
                def check_active(self, row):
                    self.assertTrue(row["active"])
                def test_helper(self):
                    self.check_active(Store().find())
        """)
        cases = [{**self.case, "key": name, "test": "tests.test_rows.Rows.test_" + name,
                  "path": [], "fields": ["active"]} for name in ["production", "helper"]]
        result = self.run_plan(*cases)
        self.assertEqual(result.returncode, 0, result.stderr)
        rows = json.loads(self.report.read_bytes())["results"]
        self.assertEqual([(row["status"], row["reason"], row["hits"]) for row in rows], [
            ("inconclusive", "error", 1), ("killed", "assertion_failed", 1),
        ])

    def test_same_module_application_assertion_is_not_a_test_assertion(self):
        self.commit("""
            class Reader:
                def read(self):
                    return {"active": True}
                def consume(self):
                    assert self.read()["active"]
            class Rows(unittest.TestCase):
                def test_read(self):
                    Reader().consume()
        """)
        case = {**self.case, "target": "tests.test_rows:Reader.read", "path": [], "fields": ["active"]}
        result = self.run_plan(case)
        self.assertEqual(result.returncode, 0, result.stderr)
        row, = json.loads(self.report.read_bytes())["results"]
        self.assertEqual((row["status"], row["reason"]), ("inconclusive", "error"))

    def test_copy_identity_wrapper_and_late_hits_do_not_fake_a_kill(self):
        (self.repo / "src/example.py").write_text(textwrap.dedent("""
            class Store:
                cached = {"role": "user"}
                def find(self):
                    return self.cached
        """), encoding="utf-8")
        self.commit("""
            class Rows(unittest.TestCase):
                def test_identity(self):
                    self.assertIs(Store().find(), Store().find())
                def test_early(self):
                    self.assertEqual(Store.find.__name__, "find")
                def test_late(self):
                    with self.subTest():
                        self.assertEqual(Store.find.__name__, "find")
                    Store().find()
                def tearDown(self):
                    Store().find()
        """)
        cases = [{**self.case, "key": name, "test": "tests.test_rows.Rows.test_" + name,
                  "path": [], "fields": ["role"]} for name in ["identity", "early", "late"]]
        result = self.run_plan(*cases)
        self.assertEqual(result.returncode, 0, result.stderr)
        rows = json.loads(self.report.read_bytes())["results"]
        self.assertEqual([(row["status"], row["reason"], row["hits"]) for row in rows], [
            ("inconclusive", "error", 2), ("inconclusive", "error", 0), ("inconclusive", "error", 1),
        ])

    def test_string_mutations_preserve_length_utf8_budget_and_timestamp_grammar(self):
        (self.repo / "src/example.py").write_text(textwrap.dedent("""
            class Store:
                def find(self):
                    return {"items": [{"value": v} for v in ("user", "2026-12-12T13:05:00Z", "字", "é", "😸")]}
        """), encoding="utf-8")
        self.commit("""
            from datetime import datetime
            class Rows(unittest.TestCase):
                def test_read(self):
                    values = [item["value"] for item in Store().find()["items"]]
                    self.assertEqual([len(v) for v in values], [4, 20, 1, 1, 1])
                    self.assertEqual([len(v.encode()) for v in values], [4, 20, 3, 2, 4])
                    datetime.fromisoformat(values[1])
        """)
        result = self.run_plan({**self.case, "fields": ["value"]})
        self.assertEqual(result.returncode, 0, result.stderr)
        row, = json.loads(self.report.read_bytes())["results"]
        self.assertEqual((row["status"], row["hits"]), ("survived", 5))

    def test_ambiguous_project_modules_and_redirected_test_methods_fail_closed(self):
        (self.repo / "example.py").write_bytes((self.repo / "src/example.py").read_bytes())
        (self.repo / "local.py").write_bytes((self.repo / "src/example.py").read_bytes())
        self.commit("""
            class Rows(unittest.TestCase):
                def test_read(self): Store().find()
            class Redirected(unittest.TestCase):
                def __init__(self, name): super().__init__("test_other")
                def test_read(self): pass
                def test_other(self):
                    import local
                    local.Store().find()
        """)
        valid = {**self.case, "fields": ["active"]}
        changed = {**valid, "key": "redirect", "target": "local:Store.find", "test": "tests.test_rows.Redirected.test_read"}
        result = self.run_plan(valid, changed)
        self.assertEqual(result.returncode, 0, result.stderr)
        rows = json.loads(self.report.read_bytes())["results"]
        self.assertEqual([(row["reason"], row["hits"]) for row in rows], [("error", 0), ("error", 0)])

    def test_skips_errors_and_assertions_outside_the_test_body_are_not_kills(self):
        self.commit("""
            class Rows(unittest.TestCase):
                def setUp(self):
                    if self._testMethodName == "test_setup":
                        self.assertTrue(Store().find()["items"][0]["active"])
                def tearDown(self):
                    if self._testMethodName == "test_teardown":
                        self.assertTrue(Store().find()["items"][0]["active"])
                def test_setup(self): pass
                def test_teardown(self): pass
                def test_failed(self): self.fail("private failure")
                def test_skip(self): self.skipTest("private reason")
                def test_error(self):
                    if not Store().find()["items"][0]["active"]:
                        raise RuntimeError("private error")
                def test_miss(self): pass
                def test_timeout(self):
                    if not Store().find()["items"][0]["active"]:
                        import time
                        time.sleep(20)
        """)
        cases = [{**self.case, "key": name, "test": "tests.test_rows.Rows.test_" + name, "fields": ["active"]}
                 for name in ["setup", "teardown", "failed", "skip", "error", "miss", "timeout"]]
        result = self.run_plan(*cases, timeout=2)
        self.assertEqual(result.returncode, 0, result.stderr)
        rows = json.loads(self.report.read_bytes())["results"]
        self.assertEqual([row["reason"] for row in rows],
                         ["not_hit", "not_hit", "baseline_failed", "skipped", "error", "not_hit", "timeout"])
        self.assertEqual([row["status"] for row in rows], ["inconclusive"] * len(cases))
        self.assertNotIn(b"private", result.stdout + result.stderr + self.report.read_bytes())

    def test_rejects_external_modules_and_handles_root_dictionary_without_changing_shared_state(self):
        (self.repo / "src/example.py").write_text(textwrap.dedent("""
            class Store:
                record = {"id": 1, "role": "mutated", "empty": "", "private": None}
                @classmethod
                def find(cls):
                    return cls.record
        """), encoding="utf-8")
        self.commit("""
            class Rows(unittest.TestCase):
                def test_read(self):
                    first = Store.find()
                    second = Store.find()
                    self.assertEqual(Store.record["id"], 1)
                    self.assertTrue(first["role"])
                    self.assertEqual(first["role"], "mutated")
                    self.assertEqual(first["id"], second["id"])
        """)
        valid = {**self.case, "path": [], "fields": ["id", "role", "empty", "private", "missing"]}
        invalid = {**valid, "key": "external", "target": "unittest.result:TestResult.wasSuccessful", "fields": ["id"]}
        result = self.run_plan(valid, invalid)
        self.assertEqual(result.returncode, 0, result.stderr)
        rows = json.loads(self.report.read_bytes())["results"]
        self.assertEqual([(row["reason"], row["hits"]) for row in rows], [
            ("passed", 2), ("assertion_failed", 2), ("not_hit", 0), ("not_hit", 0), ("not_hit", 0), ("error", 0),
        ])

    def test_wildcard_visits_every_list_row_but_never_a_mapping_named_star(self):
        (self.repo / "src/example.py").write_text(textwrap.dedent("""
            class Store:
                def find(self):
                    return {"items": [{"id": 3}, {"id": 8}, {}], "*": {"id": 11}}
        """), encoding="utf-8")
        self.commit("""
            class Rows(unittest.TestCase):
                def test_read(self):
                    for item in Store().find()["items"]:
                        with self.subTest():
                            self.assertIn(item.get("id"), [3, 8, None])
        """)
        one = {**self.case, "fields": ["id"]}
        result = self.run_plan(one, {**one, "key": "other", "path": ["*"]})
        self.assertEqual(result.returncode, 0, result.stderr)
        rows = json.loads(self.report.read_bytes())["results"]
        self.assertEqual([(row["reason"], row["hits"]) for row in rows], [("assertion_failed", 2), ("not_hit", 0)])

    def test_rejects_dirty_sources_repository_reports_and_link_entries(self):
        head = self.commit("""
            class Rows(unittest.TestCase):
                def test_read(self): Store().find()
        """)
        one = {**self.case, "fields": ["start"]}
        self.report = self.repo / "report.json"
        self.assertEqual(self.run_plan(one).returncode, 2)
        self.assertFalse(self.report.exists())
        self.report = self.root / "outside.json"
        (self.repo / "local.txt").write_text("dirty", encoding="utf-8")
        self.assertEqual(self.run_plan(one).returncode, 2)
        (self.repo / "local.txt").unlink()
        self.assertFalse(self.report.exists())
        # Add index entries directly so these checks need no symlink privileges.
        blob = self.git("rev-parse", "HEAD:src/example.py")
        for mode, oid in [("120000", blob), ("160000", head)]:
            self.git("update-index", "--add", "--cacheinfo", mode, oid, "entry")
            self.git("commit", "-qm", "unsupported mode")
            self.assertEqual(self.run_plan(one).returncode, 2)
            self.assertFalse(self.report.exists())

    def test_rejects_ambiguous_or_unbounded_plans_and_never_replaces_a_report(self):
        self.commit("""
            class Rows(unittest.TestCase):
                def test_read(self):
                    Store().find()
        """)
        conflicting = {**self.case, "test": "tests.test_rows.Rows.test_other", "fields": ["other"]}
        self.assertEqual(self.run_plan(self.case, conflicting).returncode, 2)
        self.assertFalse(self.report.exists())
        for changes in ({"key": "bad key"}, {"test": "a.b.eval()"}, {"target": "example:Store.find()"},
                        {"path": ["items", "__dict__()"]}, {"fields": []}, {"fields": ["a"] * 2},
                        {"test": "tests.Rows.test_" + "a" * 250}, {"fields": ["a" * 65]},
                        {"fields": [f"field{i}" for i in range(65)]}, {"extra": "private text"}):
            with self.subTest(changes=changes):
                self.assertEqual(self.run_plan({**self.case, **changes}).returncode, 2)
                self.assertFalse(self.report.exists())
        self.assertEqual(self.run_plan(self.case, self.case).returncode, 2)
        self.assertEqual(self.run_plan(self.case, timeout=0).returncode, 2)
        self.assertFalse(self.report.exists())
        self.report.write_bytes(b"existing")
        self.assertEqual(self.run_plan(self.case).returncode, 2)
        self.assertEqual(self.report.read_bytes(), b"existing")


if __name__ == "__main__":
    unittest.main()
