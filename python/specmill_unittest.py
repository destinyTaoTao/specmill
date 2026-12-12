"""Run external unittest cases and write a fresh JUnit XML report, without logs."""

import sys
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path


class ReportResult(unittest.TextTestResult):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.cases = []
        self.before = None
        self.incomplete = False

    def counts(self):
        return {
            "error": len(self.errors),
            "failure": len(self.failures) + len(self.unexpectedSuccesses),
            "skipped": len(self.skipped) + len(self.expectedFailures),
        }

    def startTest(self, test):
        super().startTest(test)
        self.before = self.counts()
        self.passed = False

    def addSuccess(self, test):
        super().addSuccess(test)
        self.passed = True

    def fixture(self, test, status):
        # Class/module fixtures outside startTest/stopTest use "setUpClass (module.Class)".
        if self.before is None:
            name, _, classname = test.id().partition(" (")
            self.cases.append((classname.removesuffix(")") or "unittest", name, status))

    def addError(self, test, err):
        super().addError(test, err)
        self.fixture(test, "error")

    def addSkip(self, test, reason):
        super().addSkip(test, reason)
        self.fixture(test, "skipped")

    def stopTest(self, test):
        super().stopTest(test)
        # One parent can record several subtest or teardown outcomes.
        status = next((key for key, n in self.counts().items() if n > self.before[key]), None)
        self.before = None
        if status is None and not self.passed:
            self.incomplete = True
            return
        classname, _, name = test.id().rpartition(".")
        self.cases.append((classname, name, status))

    def xml(self):
        suite = ET.Element("testsuite", name="unittest", tests=str(len(self.cases)))
        for classname, name, status in self.cases:
            case = ET.SubElement(suite, "testcase", classname=classname, name=name)
            if status:
                ET.SubElement(case, status)
        for attr, tag in (("errors", "error"), ("failures", "failure"), ("skipped", "skipped")):
            suite.set(attr, str(len(suite.findall(f"testcase/{tag}"))))
        return ET.tostring(suite, encoding="utf-8", xml_declaration=True)


class ReportRunner(unittest.TextTestRunner):
    resultclass = ReportResult


def main():
    if len(sys.argv) < 2:
        print("Usage: specmill_unittest.py OUTPUT.xml [unittest arguments]", file=sys.stderr)
        return 2
    output = Path(sys.argv[1]).absolute()
    if output.exists() or output.is_symlink() or not output.parent.is_dir():
        print("Choose a new report path in an existing directory.", file=sys.stderr)
        return 2
    sys.path.insert(0, str(Path.cwd()))
    try:
        result = unittest.main(
            module=None, argv=[sys.argv[0], *sys.argv[2:]], testRunner=ReportRunner, exit=False
        ).result
    except KeyboardInterrupt:
        return 130
    if result.incomplete or (result.shouldStop and result.wasSuccessful()):
        return 130
    if not result.cases:
        return 5
    report = result.xml()
    try:
        with output.open("xb") as stream:
            stream.write(report)
    except OSError:
        print("Cannot write the new report.", file=sys.stderr)
        return 2
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main())
