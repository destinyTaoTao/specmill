"""Find imported names used by particular unittest methods. Never load the project."""
import ast
import json
import sys
import warnings
from collections import Counter
from pathlib import Path

# -I omits the script directory. Only load helpers shipped alongside this script.
sys.path.append(str(Path(__file__).resolve().parent))
from check_assertions import FUNCTIONS, methods


def writes_in(statements):
    """Count competing bindings, including conditional assignments and deletes."""
    writes = Counter()
    pending = list(statements)
    while pending:
        node = pending.pop()
        if isinstance(node, (*FUNCTIONS, ast.ClassDef)):
            writes[node.name] += 1
            continue
        if isinstance(node, ast.alias):
            writes[node.asname or node.name.split(".")[0]] += 1
        elif isinstance(node, (ast.ExceptHandler, ast.MatchStar, ast.MatchAs)):
            writes[node.name] += 1
        elif isinstance(node, ast.MatchMapping):
            writes[node.rest] += 1
        elif isinstance(getattr(node, "ctx", None), (ast.Store, ast.Del)):
            writes[variable(node)] += 1
        pending.extend(ast.iter_child_nodes(node))
    return writes


def imports(tree):
    # A second binding, even a conditional one, makes the import ambiguous.
    writes = writes_in(tree.body)
    names = {}
    for stmt in tree.body:
        if not isinstance(stmt, (ast.Import, ast.ImportFrom)):
            continue
        for alias in stmt.names:
            if alias.name == "*":
                return {}
            name = alias.asname or alias.name.split(".")[0]
            if writes[name] != 1 or len(alias.name) > 255:
                continue
            if isinstance(stmt, ast.ImportFrom):
                if not stmt.level and len(stmt.module) <= 512:
                    names[name] = (stmt.module, alias.name)
            elif alias.asname or "." not in alias.name:
                names[name] = (alias.name, None)
    return names


def variable(node):
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.value.id == "self":
        return ("self", node.attr)


def imported(node, names):
    if isinstance(node, ast.Name):
        return names.get(node.id)
    if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name):
        item = names.get(node.value.id)
        if item and item[1] is None:
            return item[0], node.attr


def inspect_bindings(method, names, instances):
    writes = writes_in(method.body)
    writes.update(arg.arg for arg in ast.walk(method.args) if isinstance(arg, ast.arg) and arg.arg != "self")
    if "self" in writes:
        return {}, {}
    names = {k: v for k, v in names.items() if k not in writes}
    instances = {k: v for k, v in instances.items() if k not in writes}
    for stmt in method.body:
        if isinstance(stmt, ast.Assign) and len(stmt.targets) == 1:
            target = variable(stmt.targets[0])
        elif isinstance(stmt, ast.AnnAssign):
            target = variable(stmt.target)
        else:
            continue
        if target and writes[target] == 1 and isinstance(stmt.value, ast.Call):
            item = imported(stmt.value.func, names)
            if item and item[1] and item[1][0].isupper():
                instances[target] = (*item, stmt.lineno)
    return names, instances


def function_ranges(source):
    """Only unambiguous top-level functions and direct methods, including decorators."""
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", SyntaxWarning)
            tree = ast.parse(source)
        result = {}

        def collect(statements, prefix=""):
            writes = writes_in(statements)
            for node in statements:
                if not isinstance(node, (*FUNCTIONS, ast.ClassDef)) or writes[node.name] != 1:
                    continue
                if isinstance(node, ast.ClassDef):
                    if not prefix:
                        collect(node.body, node.name + ".")
                else:
                    start = min([node.lineno] + [item.lineno for item in node.decorator_list])
                    result[prefix + node.name] = dict(start=start, end=node.end_lineno)

        collect(tree.body)
        return result
    except (SyntaxError, ValueError, OverflowError, RecursionError, MemoryError):
        return {}


def inspect_method(method, names, instances, mutation_paths):
    names, instances = inspect_bindings(method, names, instances)
    references, calls = {}, {}
    pending = list(reversed(method.body))
    while pending:
        node = pending.pop()
        if isinstance(node, (*FUNCTIONS, ast.ClassDef, ast.Lambda)):
            continue
        pending.extend(reversed(list(ast.iter_child_nodes(node))))
        call = isinstance(node, ast.Call)
        expr = node.func if call else node
        item = imported(expr, names)
        if call and isinstance(expr, ast.Attribute):
            receiver = expr.value
            constructor = imported(receiver.func if isinstance(receiver, ast.Call) else receiver, names)
            if constructor:
                instance = (*constructor, 0)
            else:
                instance = instances.get(variable(receiver))
            if instance and instance[1] and instance[1][0].isupper() and node.lineno > instance[2]:
                module, cls, _ = instance
                item = module, f"{cls}.{expr.attr}"
                calls[node] = f"{module}:{item[1]}"
        if item and item[1] and (call or isinstance(getattr(node, "ctx", None), ast.Load)):
            # Keep different methods from the same module until the diff identifies which changed.
            rank = 2 if node in calls else int(call)
            if item not in references or rank > references[item][0]:
                references[item] = rank, dict(module=item[0], symbol=item[1], line=node.lineno,
                                              reason="call" if call else "import")
    paths = mutation_paths(method, calls) if mutation_paths else []
    return dict(references=[ref for _, ref in sorted(references.values(), key=lambda entry: -entry[0])], calls=paths)


def inspect_source(source, tests, mutations=False):
    mutation_paths = None
    if mutations:
        from suggest_mutations import mutation_paths
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", SyntaxWarning)
            tree = ast.parse(source)
        names = imports(tree)
        index = dict(methods(tree))
        fixtures = {}
        results = []
        for test in tests:
            _, cls, name = test.rsplit(".", 2)
            method = index.get((cls, name))
            if not method or not name.startswith("test"):
                results.append(dict(references=[], calls=[]))
                continue
            if cls not in fixtures:
                setup = index.get((cls, "setUp"))
                instances = inspect_bindings(setup, names, {})[1] if setup else {}
                fixtures[cls] = {k: (module, cls_name, 0) for k, (module, cls_name, _) in instances.items()
                                 if isinstance(k, tuple)}
            results.append(inspect_method(method, names, fixtures[cls], mutation_paths))
        return results
    except (SyntaxError, ValueError, OverflowError, RecursionError, MemoryError):
        return [dict(references=[], calls=[]) for _ in tests]


if __name__ == "__main__":
    request = json.loads(sys.stdin.buffer.read(16 * 1024 * 1024).decode("utf-8"))
    if "sources" in request:
        sources = request["sources"]
        if len(sources) > 2 or any(len(source.encode("utf-8")) > 1024 * 1024 for source in sources):
            sys.exit(1)
        print(json.dumps([function_ranges(source) for source in sources], separators=(",", ":")))
        sys.exit(0)
    if len(request["source"].encode("utf-8")) > 1024 * 1024 or len(request["tests"]) > 1000:
        sys.exit(1)
    print(json.dumps(inspect_source(request["source"], request["tests"], request.get("mutations") is True),
                     separators=(",", ":")))
