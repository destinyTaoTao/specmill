import subprocess
import sys
import tempfile
import textwrap
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path


RUNNER = Path(__file__).resolve().parents[2] / "python" / "specmill_unittest.py"


class UnittestReportTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.report = self.root / "results.xml"

    def run_cases(self, source, *args):
        (self.root / "test_small.py").write_text(
            "import unittest\n" + textwrap.dedent(source), encoding="utf-8"
        )
        return subprocess.run(
            [sys.executable, "-B", str(RUNNER), str(self.report), *args],
            cwd=self.root, capture_output=True, timeout=15,
        )

    def test_discovery_reports_explicit_pass_skip_and_expected_failure(self):
        process = self.run_cases("""
            class Sample(unittest.TestCase):
                def test_ok(self):
                    print('private output')

                @unittest.skip('private reason')
                def test_skip(self):
                    pass

                @unittest.expectedFailure
                def test_expected(self):
                    self.fail('private message')
        """, "discover", "-s", ".", "-p", "test_small.py")
        self.assertEqual(process.returncode, 0, process.stderr)
        suite = ET.parse(self.report).getroot()
        self.assertEqual(suite.tag, "testsuite")
        self.assertEqual(suite.attrib, dict(name="unittest", tests="3", failures="0", errors="0", skipped="2"))
        self.assertEqual([case.attrib for case in suite], [
            dict(classname="test_small.Sample", name=name)
            for name in ("test_expected", "test_ok", "test_skip")
        ])
        self.assertEqual([[child.tag for child in case] for case in suite], [["skipped"], [], ["skipped"]])
        self.assertNotIn(b"private", self.report.read_bytes())

    def test_aggregates_subtests_and_fixture_errors_without_hiding_failures(self):
        process = self.run_cases("""
            class Sample(unittest.TestCase):
                def test_multiple(self):
                    for n in (1, 2):
                        with self.subTest(message='private', n=n):
                            self.fail('private failure')

                def test_mixed(self):
                    with self.subTest('private skip'):
                        self.skipTest('private')
                    with self.subTest('private error'):
                        raise ValueError('private')

                @unittest.expectedFailure
                def test_unexpected(self):
                    pass

            class Setup(unittest.TestCase):
                @classmethod
                def setUpClass(cls):
                    raise ValueError("private fixture")

                def test_not_run(self):
                    pass
        """, "test_small.Sample", "test_small.Setup")
        self.assertEqual(process.returncode, 1, process.stderr)
        suite = ET.parse(self.report).getroot()
        self.assertEqual(suite.attrib, dict(name="unittest", tests="4", failures="2", errors="2", skipped="0"))
        self.assertEqual([(c.get("classname"), c.get("name"), c[0].tag) for c in suite], [
            ("test_small.Sample", "test_mixed", "error"),
            ("test_small.Sample", "test_multiple", "failure"),
            ("test_small.Sample", "test_unexpected", "failure"),
            ("test_small.Setup", "setUpClass", "error"),
        ])
        self.assertNotIn(b"private", self.report.read_bytes())

    def test_no_report_for_empty_or_interrupted_runs(self):
        self.assertEqual(self.run_cases("", "discover").returncode, 5)
        self.assertFalse(self.report.exists())
        for interrupt in ("raise KeyboardInterrupt", "result.stop()"):
            with self.subTest(interrupt=interrupt):
                process = self.run_cases(f"""
                    class Sample(unittest.TestCase):
                        def run(self, result):
                            super().run(result)
                            {interrupt}

                        def test_started(self):
                            pass

                        def test_unreached(self):
                            pass
                """, "test_small.Sample")
                self.assertEqual(process.returncode, 130, process.stderr)
                self.assertFalse(self.report.exists())

    def test_does_not_run_tests_with_an_existing_report_path(self):
        self.report.write_bytes(b"previous run")
        process = self.run_cases("raise RuntimeError('ran a test')", "discover")
        self.assertEqual(process.returncode, 2)
        self.assertNotIn(b"ran a test", process.stderr)
        self.assertEqual(self.report.read_bytes(), b"previous run")
