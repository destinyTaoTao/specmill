"""Read bounded JUnit XML from stdin. Never load or execute the test project."""
import json
import sys
from xml.etree import ElementTree as ET


class LimitedTree(ET.TreeBuilder):
    def __init__(self):
        super().__init__()
        self.count = self.depth = 0

    def doctype(self, *args):
        raise ValueError("DTD")

    def start(self, tag, attrs):
        self.count += 1
        self.depth += 1
        if self.count > 50000 or self.depth > 32:
            raise ValueError("limit")
        return super().start(tag, attrs)

    def end(self, tag):
        self.depth -= 1
        return super().end(tag)

    def data(self, data):
        # stdout, failure bodies and diagnostics are not evidence identifiers.
        pass


def read_report(content):
    root = ET.fromstring(content, parser=ET.XMLParser(target=LimitedTree()))
    cases = []
    consistent = True

    def suite(node):
        nonlocal consistent
        if node.tag not in ("testsuites", "testsuite"):
            raise ValueError("suite")
        counts = dict(tests=0, failures=0, errors=0, skipped=0)
        for child in node:
            if child.tag in ("testsuites", "testsuite"):
                for key, value in suite(child).items():
                    counts[key] += value
            elif child.tag == "testcase" and node.tag == "testsuite":
                status = case_result(child)
                counts["tests"] += 1
                if status:
                    counts[status] += 1
                result = "skipped" if status == "skipped" else "failed" if status else "passed"
                cases.append([child.get("classname", ""), child.attrib["name"], child.get("file", ""), result])
            elif not metadata(child):
                raise ValueError("unsupported suite element")
        if node.tag == "testsuite" and "tests" not in node.attrib:
            raise ValueError("missing test count")
        for key, count in counts.items():
            if key in node.attrib and node.get(key) != str(count):
                consistent = False
        if (node.get("disabled", "0") != "0" or node.get("status", "passed") not in ("passed", "completed")
                or node.get("result", "passed") not in ("passed", "completed")):
            consistent = False
        return counts

    suite(root)
    if not cases:
        raise ValueError("empty")
    return dict(cases=cases, consistent=consistent)


def metadata(node):
    if node.tag == "properties":
        return all(item.tag == "property" and not len(item) for item in node)
    return node.tag in ("system-out", "system-err") and not len(node)


def case_result(case):
    if case.attrib.keys() - {"classname", "name", "file", "line", "time", "timestamp", "assertions", "status", "result", "url"}:
        raise ValueError("unsupported testcase attribute")
    if case.get("status", "run") not in ("run", "passed") or case.get("result", "completed") != "completed":
        raise ValueError("unsupported status")
    outcome = None
    for child in case:
        if metadata(child):
            continue
        if outcome or len(child) or child.tag not in ("failure", "error", "skipped"):
            raise ValueError("ambiguous outcome")
        outcome = {"failure": "failures", "error": "errors", "skipped": "skipped"}[child.tag]
    return outcome


if __name__ == "__main__":
    try:
        print(json.dumps(read_report(sys.stdin.buffer.read()), ensure_ascii=True))
    except (ET.ParseError, ValueError, KeyError, LookupError):
        sys.exit(1)
