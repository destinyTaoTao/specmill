import type TS from 'typescript';
import { locateVitestCases } from './vitest-assertions.js';
import type { SourceReference, FunctionRange } from './source-suggestions.js';

// No re-exports or indirect aliases. A class and its individual methods have different scopes.
export function vitestFunctionRanges(ts: typeof TS, source: string, path: string) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest);
  const ranges = new Map<string, FunctionRange | undefined>();
  if ((file as TS.SourceFile & { parseDiagnostics?: TS.Diagnostic[] }).parseDiagnostics?.length !== 0) return ranges;
  const line = (pos: number) => file.getLineAndCharacterOfPosition(pos).line + 1;
  function record(name: string, node: TS.Node) {
    ranges.set(name, ranges.has(name) ? undefined : { start: line(node.getStart(file)), end: line(node.end - 1) });
  }
  for (const stmt of file.statements) {
    const modifiers = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) : undefined;
    if (!modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    const isDefault = modifiers.some(m => m.kind === ts.SyntaxKind.DefaultKeyword);
    if (ts.isFunctionDeclaration(stmt) && stmt.body) {
      if (isDefault || stmt.name) record(isDefault ? 'default' : stmt.name!.text, stmt);
    } else if (ts.isClassDeclaration(stmt)) {
      const name = isDefault ? 'default' : stmt.name?.text;
      if (!name) continue;
      // Keep construction separate from calls to same-named functions and static members.
      const constructors = stmt.members.filter(ts.isConstructorDeclaration).filter(member => !!member.body);
      const ctor = constructors[0];
      if (constructors.length === 1 && !modifiers.some(m => m.kind === ts.SyntaxKind.AbstractKeyword) &&
          !ctor.modifiers?.some(m => m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword)) {
        record('new ' + name, ctor);
      } else ranges.set('new ' + name, undefined);
      for (const member of stmt.members) {
        if (ts.isMethodDeclaration(member) && member.body && ts.isIdentifier(member.name) &&
            member.modifiers?.some(m => m.kind === ts.SyntaxKind.StaticKeyword)) {
          record(name + '.' + member.name.text, member);
        }
      }
    } else if (ts.isVariableStatement(stmt) && stmt.declarationList.flags & ts.NodeFlags.Const) {
      for (const declaration of stmt.declarationList.declarations) {
        const init = declaration.initializer;
        if (ts.isIdentifier(declaration.name) && init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
          record(declaration.name.text, declaration);
        }
      }
    }
  }
  return ranges;
}

// Bind identifiers inside just this test. Never consult tsconfig, plugins, packages or the working tree.
export function vitestReferences(ts: typeof TS, source: string, path: string, tests: {title: string; ancestors?: string[]}[]) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const cases = locateVitestCases(ts, file, tests);
  const program = ts.createProgram([path], { noLib: true, noResolve: true, types: [], allowJs: true }, {
    getSourceFile: name => name === path ? file : undefined, getDefaultLibFileName: () => '',
    getCurrentDirectory: () => '', getCanonicalFileName: name => name, useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n', fileExists: () => false, readFile: () => undefined,
    writeFile: () => { throw new Error('Unexpected TypeScript write'); },
  });
  const checker = program.getTypeChecker();
  const imports = new Map<TS.Symbol, {module: string; name?: string; defaultImport: boolean}>();
  for (const stmt of file.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const clause = stmt.importClause;
    if (!clause || clause.isTypeOnly) continue;
    const module = stmt.moduleSpecifier.text;
    function bind(id: TS.Identifier, name?: string) {
      const key = checker.getSymbolAtLocation(id);
      if (key?.declarations?.length === 1) imports.set(key, { module, name, defaultImport: id === clause?.name });
    }
    if (clause.name) bind(clause.name, clause.name.text);
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) bind(bindings.name);
    else if (bindings) for (const spec of bindings.elements) {
      if (!spec.isTypeOnly) bind(spec.name, spec.propertyName?.text ?? spec.name.text);
    }
  }
  return cases.map(test => {
    const references: SourceReference[] = [];
    function visit(node: TS.Node) {
      if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const expr = node.expression;
        const id = ts.isPropertyAccessExpression(expr) ? expr.expression : expr;
        if (ts.isIdentifier(id)) {
          const key = checker.getSymbolAtLocation(id);
          const item = key && imports.get(key);
          if (item) {
            const symbol = ts.isPropertyAccessExpression(expr) ? [item.name, expr.name.text].filter(Boolean).join('.') : item.name;
            const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
            if (symbol) {
              const lookup = item.defaultImport ? 'default' + symbol.slice(item.name!.length) : symbol;
              const construct = ts.isNewExpression(node);
              references.push({ module: item.module, reason: 'call', line,
                symbol: construct && !symbol.includes('.') ? symbol + '.constructor' : symbol,
                lookup: construct ? 'new ' + lookup : lookup });
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    if (test?.body) visit(test.body);
    return references;
  });
}
