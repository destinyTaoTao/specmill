"""Locate direct field checks in unittest source without importing or running it."""
import ast
import json
import sys
import warnings
from functools import cache


# Only the checked arguments. Diagnostics, tolerances and setup are not checks.
UNARY = {"assertTrue", "assertFalse", "assertIsNone", "assertIsNotNone"}
BINARY = {
    "assertEqual", "assertNotEqual", "assertAlmostEqual", "assertNotAlmostEqual",
    "assertLess", "assertLessEqual", "assertGreater", "assertGreaterEqual",
    "assertIs", "assertIsNot", "assertIn", "assertNotIn", "assertIsInstance",
    "assertNotIsInstance", "assertCountEqual", "assertSequenceEqual", "assertListEqual",
    "assertTupleEqual", "assertSetEqual", "assertDictEqual", "assertMultiLineEqual",
    "assertRegex", "assertNotRegex",
}
FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)
SEQUENCES = (ast.Tuple, ast.List, ast.ListComp)
ASSERTIONS = UNARY | BINARY
MAX_INVENTORY_FIELDS = 128


def operands(statement):
    if isinstance(statement, ast.Assert):
        return [] if isinstance(statement.test, SEQUENCES) else [statement.test]
    if isinstance(statement, ast.Expr) and isinstance(statement.value, ast.Call):
        call = statement.value
        if (isinstance(call.func, ast.Attribute) and isinstance(call.func.value, ast.Name)
                and call.func.value.id == "self" and not any(isinstance(arg, ast.Starred) for arg in call.args)):
            if call.func.attr in UNARY and call.args and not isinstance(call.args[0], SEQUENCES):
                return call.args[:1]
            if call.func.attr in BINARY and len(call.args) >= 2:
                return call.args[:2]
    return []


def accesses(expr):
    if isinstance(expr, (ast.Attribute, ast.Subscript)) and isinstance(expr.value, (ast.Dict, ast.Constant, *SEQUENCES)):
        return
    if isinstance(expr, ast.Attribute):
        yield expr.attr
    elif isinstance(expr, ast.Subscript) and isinstance(expr.slice, ast.Constant):
        yield expr.slice.value
    elif isinstance(expr, ast.Compare):
        for value in [expr.left, *expr.comparators]:
            yield from accesses(value)
    elif isinstance(expr, (ast.Tuple, ast.List)):
        for value in expr.elts:
            yield from accesses(value)
    elif isinstance(expr, ast.ListComp):
        yield from accesses(expr.elt)


def bindings(scope):
    # Only trust an unconditional definition with no other binding in the scope.
    # Do not descend into method bodies or nested classes when checking shadows.
    result = {}
    pending = list(scope.body)
    while pending:
        node = pending.pop()
        if isinstance(node, (*FUNCTIONS, ast.ClassDef)):
            result[node.name] = node if node.name not in result and not node.decorator_list else None
            continue
        if isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
            result[node.id] = None
        elif isinstance(node, ast.alias):
            result[node.asname or node.name.split(".")[0]] = None
        elif (isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name)
              and isinstance(node.ctx, (ast.Store, ast.Del))):
            result[node.value.id, node.attr] = None
        pending.extend(ast.iter_child_nodes(node))
    return result


def methods(module):
    classes = bindings(module)
    for cls in module.body:
        if isinstance(cls, ast.ClassDef) and classes[cls.name] is cls:
            members = bindings(cls)
            if members.keys() & ASSERTIONS or any((cls.name, name) in classes for name in ASSERTIONS):
                continue  # A local override may not check its arguments.
            for method in cls.body:
                if isinstance(method, FUNCTIONS) and members[method.name] is method:
                    key = (cls.name, method.name)
                    if key not in classes:
                        yield key, method


def checks(statement):
    # Include custom or nested assertions for review, excluding other scopes.
    pending = [statement]
    while pending:
        node = pending.pop()
        if isinstance(node, (*FUNCTIONS, ast.ClassDef, ast.Lambda)):
            continue
        checked = operands(node)
        if checked:
            yield from checked
            continue
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr.startswith("assert"):
            yield from node.args
            yield from (kw.value for kw in node.keywords if kw.arg != "msg")
            continue
        pending.extend(ast.iter_child_nodes(node))


def references(expr, aliases):
    # Only inspect reads reaching a check. A dynamic key can refer to any field.
    pending = [expr]
    while pending:
        node = pending.pop()
        key = None
        if isinstance(node, ast.Attribute) and isinstance(node.ctx, ast.Load):
            yield node.attr, node.lineno
        elif isinstance(node, ast.Name) and node.id in aliases:
            # Resolve a simple alias once. Its first reference is enough to flag it.
            yield from references(aliases.pop(node.id), {})
        elif isinstance(node, ast.Subscript) and isinstance(node.ctx, ast.Load):
            key = node.slice
        elif isinstance(node, ast.Call):
            if isinstance(node.func, ast.Attribute) and node.func.attr == "get" and node.args:
                key = node.args[0]
            elif isinstance(node.func, ast.Name) and node.func.id in ("getattr", "hasattr") and len(node.args) > 1:
                key = node.args[1]
        if key is not None and not isinstance(key, ast.Slice):
            yield key.value if isinstance(key, ast.Constant) else None, node.lineno
        pending.extend(ast.iter_child_nodes(node))


@cache
def inspect_method(method):
    local = bindings(method)
    if "self" in local or any(("self", name) in local for name in ASSERTIONS):
        return None
    direct, indirect, aliases = {}, {}, {}
    for statement in method.body:
        if isinstance(statement, (ast.Return, ast.Raise)):
            break
        if isinstance(statement, (ast.Assign, ast.AnnAssign)) and statement.value:
            targets = statement.targets if isinstance(statement, ast.Assign) else [statement.target]
            for target in targets:
                if isinstance(target, ast.Name):
                    aliases[target.id] = statement.value
        for expr in checks(statement):
            for field, line in references(expr, aliases):
                indirect.setdefault(field, line)
        for operand in operands(statement):
            for field in accesses(operand):
                direct.setdefault(field, statement.lineno)
    return direct, indirect


def inventory_fields(direct, indirect):
    # A dynamic key or a truncated list prevents inferring that other fields are missing.
    fields = {}
    for group in (direct, indirect):
        for field in group:
            if isinstance(field, str) and len(field) <= 64 and field.isascii() and field.isidentifier():
                if field in fields:
                    continue
                if len(fields) == MAX_INVENTORY_FIELDS:
                    return fields, False
                fields[field] = None
    return fields, None not in indirect


def inspect_test(index, test, inventory):
    parts = test["id"].rsplit(".", 2)
    method = index.get(tuple(parts[1:]))
    checked = inspect_method(method) if method and parts[0] else None
    if checked is None:
        if inventory:
            return dict(complete=False, fields=[])
        return [dict(field=field, status="unknown") for field in test["fields"]]
    direct, indirect = checked
    if inventory:
        fields, complete = inventory_fields(direct, indirect)
    else:
        fields = test["fields"]
    findings = []
    for field in fields:
        if field in direct:
            findings.append(dict(field=field, status="direct", line=direct[field]))
        elif field in indirect or None in indirect:
            findings.append(dict(field=field, status="unknown", line=indirect.get(field, indirect.get(None))))
        else:
            findings.append(dict(field=field, status="missing", line=method.lineno))
    if inventory:
        return dict(line=method.lineno, complete=complete, fields=findings)
    return findings


def inspect_source(source, tests, inventory):
    try:
        if len(source.encode("utf-8")) > 1024 * 1024:
            raise ValueError("size")
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", SyntaxWarning)
            index = dict(methods(ast.parse(source)))
        return [inspect_test(index, test, inventory) for test in tests]
    except (SyntaxError, ValueError, OverflowError, RecursionError, MemoryError):
        return [inspect_test({}, test, inventory) for test in tests]


if __name__ == "__main__":
    try:
        # The envelope also includes escaped source, case IDs and field names.
        request = json.loads(sys.stdin.buffer.read(12 * 1024 * 1024).decode("utf-8"))
        tests = request["tests"]
        inventory = request.get("inventory") is True
        if len(tests) > 1000 or (not inventory and any(len(test["fields"]) > 32 for test in tests)):
            sys.exit(1)
        print(json.dumps(inspect_source(request["source"], tests, inventory), separators=(",", ":")))
    except (ValueError, TypeError, KeyError, AttributeError, RecursionError):
        sys.exit(1)
