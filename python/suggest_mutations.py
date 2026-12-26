"""Find literal dictionary/list paths on class method returns, without importing project code."""

import ast
from collections import Counter
import json
import sys
import warnings


def step(node):
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
        return "*" if isinstance(node.operand, ast.Constant) and type(node.operand.value) is int else None
    if isinstance(node, ast.Constant):
        if type(node.value) is int:
            return "*"
        key = node.value
        if isinstance(key, str) and key.isascii() and key.isidentifier() and len(key) <= 64:
            return key
    return None


def mutation_paths(method: ast.FunctionDef, calls: dict[ast.Call, str]) -> list[dict]:
    """Only a literal lookup or list use supplies a path. A bare call need not even return a dict."""
    stores = Counter(node.id for node in ast.walk(method)
                     if isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)))
    aliases = {}
    locations = {}
    containers = set()

    def resolve(node):
        suffix = []
        while isinstance(node, ast.Subscript) and isinstance(node.ctx, ast.Load):
            key = step(node.slice)
            if key is None or len(suffix) >= 17:
                return None
            suffix.append(key)
            node = node.value
        if node in calls:
            call, path = node, ()
        elif isinstance(node, ast.Name) and node.id in aliases:
            call, path = aliases[node.id]
        else:
            return None
        return call, path + tuple(reversed(suffix))

    def record(origin):
        call, path = origin
        if not path:
            return
        target = calls[call]
        field = path[-1] if path[-1] != "*" else None
        parent = path[:-1] if field else path
        if len(parent) > 16:
            return
        for i, key in enumerate(parent):
            containers.add((target, parent[:i], key))
        _, fields = locations.setdefault((target, parent), (call.lineno, set()))
        if field:
            fields.add(field)

    for statement in method.body:
        if isinstance(statement, (ast.Raise, ast.Return)):
            break
        if isinstance(statement, (ast.Assign, ast.AnnAssign)) and (origin := resolve(statement.value)):
            targets = statement.targets if isinstance(statement, ast.Assign) else [statement.target]
            for name in targets:
                value = origin
                if isinstance(name, (ast.List, ast.Tuple)) and len(name.elts) == 1:
                    name = name.elts[0]
                    value = origin[0], origin[1] + ("*",)
                    record(value)
                if isinstance(name, ast.Name) and stores[name.id] == 1 and len(value[1]) <= 16:
                    aliases[name.id] = value

        pending = [statement]
        while pending:
            node = pending.pop()
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
                continue
            # Treat [] in an equality assertion as a list hint, including an empty-result test.
            if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
                    and node.func.attr in ("assertEqual", "assertListEqual") and len(node.args) >= 2):
                for actual, expected in (node.args[:2], node.args[:2][::-1]):
                    if isinstance(expected, ast.List) and (origin := resolve(actual)):
                        record((origin[0], origin[1] + ("*",)))
            if isinstance(node, ast.Subscript):
                # Never reinterpret the prefix of an unsupported lookup as a root field.
                if origin := resolve(node):
                    record(origin)
                pending.append(node.slice)  # Offsets can themselves come from the returned record.
                continue
            pending.extend(ast.iter_child_nodes(node))

    result = []
    for (target, path), (line, fields) in locations.items():
        leaves = sorted(key for key in fields if (target, path, key) not in containers)
        if leaves or not fields:
            result.append(dict(target=target, line=line, path=list(path), fields=leaves))
    return result


def defined_methods(source):
    """The runner patches only methods defined directly on a local class."""
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", SyntaxWarning)
            module = ast.parse(source)
    except (SyntaxError, ValueError, OverflowError, RecursionError, MemoryError):
        return []
    definitions = (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)
    names = Counter(node.name for node in module.body if isinstance(node, definitions))
    methods = []
    for cls in module.body:
        if not isinstance(cls, ast.ClassDef) or names[cls.name] != 1:
            continue
        members = Counter(node.name for node in cls.body if isinstance(node, definitions))
        for func in cls.body:
            if (isinstance(func, ast.FunctionDef) and members[func.name] == 1
                    and all(isinstance(d, ast.Name) and d.id in ("staticmethod", "classmethod")
                            for d in func.decorator_list)
                    and not any(isinstance(n, (ast.Yield, ast.YieldFrom)) for n in ast.walk(func))):
                methods.append(cls.name + "." + func.name)
    return methods


if __name__ == "__main__":
    request = json.loads(sys.stdin.buffer.read(8 * 1024 * 1024))
    methods = set(defined_methods(request["source"]))
    print(json.dumps([name for name in request["members"] if name in methods]))
