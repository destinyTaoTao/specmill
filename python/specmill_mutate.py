"""Run trusted unittest cases against one changed return field at a time."""

import argparse
import importlib
import inspect
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import traceback
import unittest
from unittest.mock import patch


def unique_object(items):
    obj = dict(items)
    if len(obj) != len(items):
        raise ValueError()
    return obj


def validate_plan(plan):
    def identifier(value, limit=64):
        return isinstance(value, str) and value.isascii() and value.isidentifier() and len(value) <= limit

    if not isinstance(plan, list) or not 1 <= len(plan) <= 64:
        raise ValueError()
    seen, mapped = set(), {}
    for case in plan:
        if not isinstance(case, dict) or case.keys() != {"key", "test", "target", "path", "fields"}:
            raise ValueError()
        key, test, target = case["key"], case["test"], case["target"]
        if (not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,79}", key)
                or not isinstance(test, str) or not isinstance(target, str) or max(len(test), len(target)) > 255):
            raise ValueError()
        module, member = target.split(":")
        if (mapped.setdefault(key, test) != test or len(member.split(".")) != 2
                or len(test.split(".")) < 3 or not test.split(".")[-1].startswith("test")
                or not all(identifier(part, 255) for part in (test + "." + module + "." + member).split("."))):
            raise ValueError()
        steps, fields = case["path"], case["fields"]
        if (not isinstance(steps, list) or len(steps) > 16 or any(p != "*" and not identifier(p) for p in steps)
                or not isinstance(fields, list) or not fields):
            raise ValueError()
        for field in fields:
            if not identifier(field) or (key, field) in seen or len(seen) >= 64:
                raise ValueError()
            seen.add((key, field))
    return plan


def git(env, *args, **kwargs):
    return subprocess.check_output(
        ["git", "--no-optional-locks", "--no-replace-objects", "-c", "core.fsmonitor=false", *args],
        env=env, timeout=30, stderr=subprocess.DEVNULL, **kwargs,
    )


def clean_head(env):
    root = git(env, "rev-parse", "--show-toplevel").decode("utf-8").strip()
    commit = git(env, "rev-parse", "--verify", "HEAD^{commit}").decode("ascii").strip()
    if (not Path(root).samefile(Path.cwd()) or not re.fullmatch(r"[0-9a-f]{40}(?:[0-9a-f]{24})?", commit)
            or git(env, "status", "--porcelain=v1", "--untracked-files=normal", "--ignore-submodules=none")):
        raise ValueError()
    return commit


def copy_tree(output, env, commit):
    files = []
    total = 0
    for row in git(env, "ls-tree", "-rlz", commit).split(b"\0")[:-1]:
        header, raw = row.split(b"\t", 1)
        mode, kind, oid, size = header.split()
        if kind != b"blob" or mode not in (b"100644", b"100755"):
            raise ValueError()
        parts = raw.decode("utf-8").split("/")
        if any(not part or part.endswith((" ", ".")) or "\\" in part or ":" in part or part.lower() == ".git"
               or re.fullmatch(r"(?i:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?", part) for part in parts):
            raise ValueError()
        total += int(size)
        files.append((oid, int(size), output.joinpath(*parts)))
    if not files or len(files) > 50000 or total > 256 * 1024 * 1024:
        raise ValueError()
    # Read blobs directly so no checkout filters or export-ignore substitutions apply.
    blobs = git(env, "cat-file", "--batch", input=b"".join(oid + b"\n" for oid, _, _ in files))
    pos = 0
    for oid, size, path in files:
        header = oid + b" blob " + str(size).encode() + b"\n"
        if not blobs.startswith(header, pos):
            raise ValueError()
        pos += len(header)
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as stream:
            stream.write(memoryview(blobs)[pos:pos + size])
        pos += size + 1
    if pos != len(blobs):
        raise ValueError()


def changed(value, path, field, control):
    if path and path[0] == "*":
        if type(value) is not list:
            return value, 0
        items = [changed(item, path[1:], field, control) for item in value]
        return [item for item, _ in items], sum(n for _, n in items)
    if type(value) is not dict:
        return value, 0
    if path:
        child, count = changed(value.get(path[0]), path[1:], field, control)
        return ({**value, path[0]: child}, count) if count else (value, 0)
    old = value.get(field)
    if type(old) is bool:
        new = not old
    elif type(old) is int:
        new = old + 1
    elif type(old) is str and old:
        # Flip one low bit without changing code point count or UTF-8 width.
        # A seconds digit also keeps an ISO timestamp valid, including leap days.
        index = 18 if re.match(r"[0-9]{4}-[0-9]{2}-[0-9]{2}[Tt ][0-9]{2}:[0-9]{2}:[0-9]{2}", old) else 0
        new = old[:index] + chr(ord(old[index]) ^ 1) + old[index + 1:]
    else:
        return value, 0
    return {**value, field: old if control else new}, 1


class Outcome(unittest.TestResult):
    def __init__(self, suite, test, wrapped):
        super().__init__()
        self.test_code = vars(suite)[test].__code__
        self.checks = {fn.__code__ for fn in vars(suite).values() if inspect.isfunction(fn)}
        self.wrapped = wrapped
        self.hits = 0
        self.bad_failure = False
        self.passed = False

    def addSuccess(self, test):
        self.passed = True

    def check_failure(self, err):
        # The test may call application code which itself raises AssertionError.
        # Follow past unittest's assertion helpers to the actual check site.
        frames = [frame.f_code for frame, _ in traceback.walk_tb(err[2])
                  if frame.f_globals.get("__name__", "").split(".")[0] != "unittest"]
        if ((self.wrapped and not self.hits) or not isinstance(err[1], AssertionError) or self.test_code not in frames
                or frames[-1] not in self.checks or frames[-1].co_filename != self.test_code.co_filename):
            self.bad_failure = True

    def addFailure(self, test, err):
        self.check_failure(err)
        super().addFailure(test, err)

    def addSubTest(self, test, subtest, err):
        if err:
            self.check_failure(err)
        super().addSubTest(test, subtest, err)

    def reason(self):
        if self.errors or self.bad_failure or self.unexpectedSuccesses or self.shouldStop:
            return "error"
        if self.skipped or self.expectedFailures:
            return "skipped"
        if self.testsRun != 1:
            return "error"
        if self.failures:
            return "assertion_failed"
        return "passed" if self.passed else "error"


def local_class(roots, module, name, method):
    paths = [root.joinpath(*module.split(".")) for root in roots]
    files = {file for path in paths for file in (path.with_suffix(".py"), path / "__init__.py") if file.is_file()}
    if len(files) != 1:
        raise ValueError()
    loaded = importlib.import_module(module)
    source = Path(loaded.__file__).resolve()
    cls = vars(loaded)[name]
    if (source not in files or not isinstance(cls, type) or cls.__module__ != module or cls.__name__ != name
            or Path(inspect.unwrap(getattr(cls, method)).__code__.co_filename).resolve() != source):
        raise ValueError()
    return cls


def run_case(case, field, control):
    roots = [Path.cwd().resolve() / "src", Path.cwd().resolve()]
    sys.path[:0] = list(map(str, roots))
    target, method = case["target"].split(":")
    owner, method = method.split(".")
    cls = local_class(roots, target, owner, method)
    module, name, test = case["test"].rsplit(".", 2)
    suite = local_class(roots, module, name, test)
    if not issubclass(suite, unittest.TestCase):
        raise ValueError()
    descriptor = cls.__dict__[method]
    bound = isinstance(descriptor, (classmethod, staticmethod))
    original = descriptor.__func__ if bound else descriptor
    outcome = Outcome(suite, test, field is not None)

    def wrapper(*args, **kwargs):
        value = original(*args, **kwargs)
        # A call in setUp, cleanup, tearDown or another thread cannot be
        # attributed to this test method.
        if not any(frame.f_code is outcome.test_code for frame, _ in traceback.walk_stack(sys._getframe(1))):
            return value
        result, count = changed(value, case["path"], field, control)
        outcome.hits += count
        return result

    instance = suite(test)
    if type(instance) is not suite or instance._testMethodName != test:
        raise ValueError()
    tests = unittest.TestSuite([instance])
    if field is None:
        tests.run(outcome)
    else:
        with patch.object(cls, method, type(descriptor)(wrapper) if bound else wrapper):
            tests.run(outcome)
    return outcome.hits, outcome.reason()


def worker():
    root = Path.cwd()
    if root.name != "project" or not root.parent.name.startswith("specmill-mutant-"):
        sys.exit(2)
    case, field, control = json.load(sys.stdin.buffer)
    validate_plan([case])
    if field is not None and field not in case["fields"]:
        sys.exit(2)
    with (root.parent / "result.json").open("x", encoding="utf-8") as stream:
        json.dump(run_case(case, field, control), stream)


def attempt(tree, case, field, timeout, env, control=False):
    with tempfile.TemporaryDirectory(dir=tree.parent, prefix="specmill-mutant-") as folder:
        work = shutil.copytree(tree, Path(folder) / "project")
        result = Path(folder) / "result.json"
        try:
            subprocess.run(
                [sys.executable, "-I", "-B", str(Path(__file__).resolve()), "--worker"],
                cwd=work, env=env, input=json.dumps([case, field, control]).encode(),
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=timeout, check=True,
            )
            if result.is_symlink() or not result.is_file() or result.stat().st_size > 64:
                return 0, "error"
            hits, reason = json.loads(result.read_bytes())
            if type(hits) is not int or not 0 <= hits < 2**53 or reason not in ("passed", "assertion_failed", "error", "skipped"):
                return 0, "error"
            return hits, reason
        except subprocess.TimeoutExpired:
            return 0, "timeout"
        except (subprocess.CalledProcessError, OSError, ValueError, TypeError):
            return 0, "error"


def evaluate(tree, plan, timeout, env):
    for case in plan:
        _, baseline = attempt(tree, case, None, timeout, env)
        for field in case["fields"]:
            status = "inconclusive"
            if baseline != "passed":
                hits, reason = 0, "baseline_failed" if baseline == "assertion_failed" else baseline
            else:
                hits, reason = attempt(tree, case, field, timeout, env)
                if reason in ("passed", "assertion_failed"):
                    if not hits:
                        reason = "not_hit"
                    elif reason == "passed":
                        status = "survived"
                    else:
                        # Repeat the wrapper, path walk and copies without changing
                        # the field. A wrapper/identity failure is not a kill.
                        count, check = attempt(tree, case, field, timeout, env, control=True)
                        if check == "passed" and count >= hits:
                            status = "killed"
                        else:
                            reason = "error"
            yield {key: case[key] for key in ("key", "test", "target", "path")} | dict(
                field=field, hits=hits, status=status, reason=reason)


def main():
    cli = argparse.ArgumentParser(allow_abbrev=False, description=__doc__)
    cli.add_argument("--plan", required=True, type=Path)
    cli.add_argument("--confirm-commit", help="Full commit reviewed for a generated plan")
    cli.add_argument("--report", required=True, type=Path)
    cli.add_argument("--timeout", type=int, default=30)
    args = cli.parse_args()
    if (not 1 <= args.timeout <= 300 or args.report.is_symlink() or args.report.exists()
            or not args.report.parent.is_dir() or args.report.resolve().is_relative_to(Path.cwd().resolve())):
        raise ValueError()
    with args.plan.open("rb") as stream:
        data = stream.read(128 * 1024 + 1)
    if len(data) > 128 * 1024:
        raise ValueError()
    try:
        draft = json.loads(data.decode("utf-8-sig"), object_pairs_hook=unique_object)
        if isinstance(draft, dict):
            if (draft.keys() != {"format", "commit", "plan"} or draft["format"] != "specmill-mutation-plan-v1"
                    or not args.confirm_commit or args.confirm_commit != draft["commit"]):
                cli.error("Review the generated plan and pass --confirm-commit with its full commit.")
            draft = draft["plan"]
        plan = validate_plan(draft)
    except (ValueError, RecursionError):
        cli.error("Invalid mutation plan. Check test and target names (up to 255 characters), paths and unique key/field pairs.")
    env = {key: value for key, value in os.environ.items() if not key.upper().startswith("GIT_")}
    env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1", GIT_NO_LAZY_FETCH="1",
               GIT_TERMINAL_PROMPT="0", GIT_ALLOW_PROTOCOL="")
    commit = clean_head(env)
    if args.confirm_commit is not None and args.confirm_commit != commit:
        cli.error("The reviewed commit does not match HEAD. Regenerate the plan.")
    if Path(tempfile.gettempdir()).resolve().is_relative_to(Path.cwd().resolve()):
        raise ValueError()
    with tempfile.TemporaryDirectory() as folder:
        tree = Path(folder) / "source"
        copy_tree(tree, env, commit)
        results = list(evaluate(tree, plan, args.timeout, env))
    if clean_head(env) != commit:
        raise ValueError()
    with args.report.open("x", encoding="utf-8") as stream:
        json.dump(dict(format="specmill-mutations-v1", commit=commit, results=results), stream)


if __name__ == "__main__":
    if sys.argv[1:] == ["--worker"]:
        worker()
    else:
        try:
            main()
        except (OSError, ValueError, RecursionError, subprocess.SubprocessError):
            print("Check the plan, clean Git root and new external report path.", file=sys.stderr)
            sys.exit(2)
