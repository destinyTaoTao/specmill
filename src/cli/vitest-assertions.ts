import type TS from 'typescript';
import { fieldPattern, type AssertionIssue, type FieldCheck } from '../shared/assertions.js';
import type { AssertionInventory } from '../shared/field-coverage.js';

type TestLocation = { title: string; ancestors?: string[] };
type Requested = TestLocation & { fields: string[] };
type Definition = { ancestors: string[]; line: number; body?: TS.ConciseBody };
type CheckedField = AssertionInventory['fields'][number];
type Scan = { line: number; checks: Map<string, CheckedField>; incomplete: boolean };

const unary = new Set(['toBeNull', 'toBeTruthy', 'toBeFalsy', 'toBeDefined', 'toBeUndefined', 'toBeNaN']);
const equality = new Set(['toEqual', 'toStrictEqual', 'toMatchObject']);
const binary = new Set(['toBe', 'toContain', 'toMatch', 'toHaveLength', 'toBeGreaterThan', 'toBeLessThan',
  'toBeGreaterThanOrEqual', 'toBeLessThanOrEqual', 'toBeCloseTo', 'toBeInstanceOf', 'toHaveProperty', ...equality]);
const reserved = new Set(['it', 'test', 'describe', 'expect']);

// A local binding may give a familiar name completely different semantics.
function shadowsVitest(ts: typeof TS, statements: readonly TS.Statement[]) {
  function shadows(name: TS.BindingName): boolean {
    return ts.isIdentifier(name) ? reserved.has(name.text) :
      name.elements.some(item => ts.isBindingElement(item) && shadows(item.name));
  }
  return statements.some(statement => {
    if (ts.isVariableStatement(statement)) return statement.declarationList.declarations.some(d => shadows(d.name));
    if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) return statement.name && shadows(statement.name);
    if (!ts.isImportDeclaration(statement) || !statement.importClause) return false;
    const { name, namedBindings } = statement.importClause;
    if (name && shadows(name)) return true;
    if (!namedBindings) return false;
    if (ts.isNamespaceImport(namedBindings)) return shadows(namedBindings.name);
    const vitest = ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === 'vitest';
    return namedBindings.elements.some(item => shadows(item.name) && (!vitest || !!item.propertyName));
  });
}

function unwrap(ts: typeof TS, value: TS.Expression) {
  while (ts.isParenthesizedExpression(value) || ts.isAsExpression(value) || ts.isNonNullExpression(value) ||
    ts.isTypeAssertionExpression(value) || ts.isSatisfiesExpression(value)) value = value.expression;
  return value;
}

// Keep segments separate: obj['a.b'] is different from obj.a.b. Never equate two calls, aliases or dynamic keys.
function reference(ts: typeof TS, expression: TS.Expression) {
  let base = unwrap(ts, expression);
  const leaf = base;
  const parts: string[] = [];
  let stable = true;
  let field: string | undefined;
  while (ts.isPropertyAccessExpression(base) || ts.isElementAccessExpression(base)) {
    const name = ts.isPropertyAccessExpression(base) ? base.name.text :
      ts.isStringLiteralLike(base.argumentExpression) ? base.argumentExpression.text : undefined;
    if (name !== undefined) {
      if (base === leaf) field = name;
      parts.push(name);
    } else if (ts.isElementAccessExpression(base) && ts.isNumericLiteral(base.argumentExpression)) parts.push(base.argumentExpression.text);
    else stable = false;
    base = unwrap(ts, base.expression);
  }
  const path = stable && ts.isIdentifier(base) ? [base.text, ...parts.reverse()] : undefined;
  return { base, field, path };
}

function literalData(ts: typeof TS, value: TS.Expression): boolean {
  const node = unwrap(ts, value);
  if (ts.isObjectLiteralExpression(node)) return node.properties.every(property => ts.isPropertyAssignment(property) &&
    !ts.isComputedPropertyName(property.name) && literalData(ts, property.initializer));
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(item => literalData(ts, item));
  if (ts.isPrefixUnaryExpression(node)) return (node.operator === ts.SyntaxKind.MinusToken ||
    node.operator === ts.SyntaxKind.PlusToken) && (ts.isNumericLiteral(node.operand) || ts.isBigIntLiteral(node.operand));
  return ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) || ts.isBigIntLiteral(node) ||
    node.kind === ts.SyntaxKind.NullKeyword || node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword;
}

function fixtureName(ts: typeof TS, statement: TS.VariableStatement) {
  const list = statement.declarationList;
  if (!(list.flags & ts.NodeFlags.Const) || list.declarations.length !== 1) return;
  const [declaration] = list.declarations;
  if (!ts.isIdentifier(declaration.name) || !declaration.initializer) return;
  const value = unwrap(ts, declaration.initializer);
  if ((ts.isObjectLiteralExpression(value) || ts.isArrayLiteralExpression(value)) && literalData(ts, value)) {
    return declaration.name.text;
  }
}

// Only trust a called matcher and its actual value. Its message and expected values can mention unrelated fields.
function assertedFields(ts: typeof TS, call: TS.CallExpression, fixtures: Set<string>): { field: string; issue?: AssertionIssue }[] | undefined {
  if (!ts.isPropertyAccessExpression(call.expression) || call.flags & ts.NodeFlags.OptionalChain) return;
  const matcher = call.expression.name.text;
  const [expected] = call.arguments;
  if (!(unary.has(matcher) || (binary.has(matcher) && expected && !ts.isSpreadElement(expected)))) return;
  let check = call.expression.expression;
  let negated = false;
  let asyncValue = false;
  while (ts.isPropertyAccessExpression(check) && ['not', 'resolves', 'rejects'].includes(check.name.text)) {
    if (check.name.text === 'not') negated = true;
    else asyncValue = true;
    check = check.expression;
  }
  if (!ts.isCallExpression(check) || !ts.isIdentifier(check.expression) || check.expression.text !== 'expect') return;
  const [actual] = check.arguments;
  if (!actual || ts.isSpreadElement(actual)) return;
  const { base, field, path } = reference(ts, actual);
  const literal = ts.isObjectLiteralExpression(base) || ts.isArrayLiteralExpression(base);
  if (literal && !literalData(ts, base)) return;
  const fixture = (literal || (path && fixtures.has(path[0]))) &&
    (check.arguments.length === 1 || (check.arguments.length === 2 && ts.isStringLiteralLike(check.arguments[1]))) &&
    call.arguments.every(arg => literalData(ts, arg));
  if (literal && !fixture) return;
  const compare = matcher === 'toBe' || equality.has(matcher);
  const hasProperty = matcher === 'toHaveProperty';
  function issue(value?: TS.Expression, property?: string): AssertionIssue | undefined {
    if (fixture) return 'fixture_only';
    if (matcher === 'toBeTruthy' || matcher === 'toBeFalsy') return 'truthiness_only';
    if (negated) {
      if (value) value = unwrap(ts, value);
      if (matcher === 'toBeNull' || matcher === 'toBeUndefined' || (compare && value &&
        (value.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(value) && value.text === 'undefined')))) return 'presence_only';
      return;
    }
    if (matcher === 'toBeDefined' || (hasProperty && !value)) return 'presence_only';
    const reflexive = compare || hasProperty || matcher === 'toBeCloseTo' ||
      matcher === 'toBeGreaterThanOrEqual' || matcher === 'toBeLessThanOrEqual';
    if (!path || !value || asyncValue || !reflexive) return;
    const other = reference(ts, value).path;
    if (other && other.length === path.length + Number(property !== undefined) &&
        (property === undefined || property === other.at(-1)) && path.every((part, i) => other[i] === part)) return 'self_comparison';
  }
  const keys: { field: string; issue?: AssertionIssue }[] = [];
  if (hasProperty) {
    const value = call.arguments[1];
    if (!ts.isStringLiteralLike(expected) || (value && ts.isSpreadElement(value))) return;
    keys.push({ field: expected.text, issue: issue(value, expected.text) });
  } else if (equality.has(matcher) && ts.isObjectLiteralExpression(expected)) {
    for (const property of expected.properties) {
      if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) return;
      if (!ts.isIdentifier(property.name) && !ts.isStringLiteralLike(property.name)) return;
      const name = property.name.text;
      keys.push({ field: name, issue: issue(ts.isPropertyAssignment(property) ? property.initializer : property.name, name) });
    }
  }
  if (field !== undefined) {
    const reason = keys.length ? (keys.every(key => key.issue) ? keys[0].issue : undefined) : issue(expected);
    keys.unshift({ field, issue: reason });
  }
  return keys.length ? keys : undefined;
}

export function locateVitestCases(ts: typeof TS, file: TS.SourceFile, tests: TestLocation[]) {
  const line = (node: TS.Node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  const titles = new Set(tests.map(test => test.title));
  const definitions = new Map<string, Definition[]>();

  function index(statements: TS.NodeArray<TS.Statement>, ancestors: string[]) {
    for (const statement of statements) {
      if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue;
      const call = statement.expression;
      const [title, fn] = call.arguments;
      if (!ts.isIdentifier(call.expression) || !title || !ts.isStringLiteralLike(title)) continue;
      const body = fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && !fn.parameters.length &&
        !fn.asteriskToken && !(fn.name && reserved.has(fn.name.text)) ? fn.body : undefined;
      const name = call.expression.text;
      if (name === 'describe' && body && ts.isBlock(body) && !shadowsVitest(ts, body.statements)) {
        index(body.statements, [...ancestors, title.text]);
      }
      if ((name === 'test' || name === 'it') && titles.has(title.text)) {
        const cases = definitions.get(title.text) ?? [];
        cases.push({ ancestors, line: line(call), body });
        definitions.set(title.text, cases);
      }
    }
  }

  // The parser can recover plausible-looking calls even from a truncated test.
  const diagnostics = (file as TS.SourceFile & { parseDiagnostics?: readonly TS.Diagnostic[] }).parseDiagnostics;
  if (diagnostics?.length === 0 && !shadowsVitest(ts, file.statements)) index(file.statements, []);
  return tests.map(({ title, ancestors }) => {
    const candidates = definitions.get(title) ?? [];
    const matches = ancestors ? candidates.filter(test =>
      test.ancestors.length === ancestors.length && ancestors.every((part, i) => part === test.ancestors[i])) : candidates;
    return matches.length === 1 ? matches[0] : undefined;
  });
}

function inspectFile(ts: typeof TS, source: string, tests: TestLocation[]): (Scan | undefined)[] {
  const file = ts.createSourceFile('test.ts', source, ts.ScriptTarget.Latest);
  const line = (node: TS.Node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  function containsExpect(node: TS.Node): boolean {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'expect') return true;
    return !!ts.forEachChild(node, containsExpect);
  }

  function scan(body: TS.ConciseBody) {
    const checks = new Map<string, CheckedField>();
    const fixtures = new Set<string>();
    if (ts.isBlock(body) && shadowsVitest(ts, body.statements)) return { checks, incomplete: true };
    let incomplete = false;
    const statements = ts.isBlock(body) ? body.statements : [body];
    for (const statement of statements) {
      if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) {
        incomplete = true;
        break;
      }
      let call = ts.isExpressionStatement(statement) ? statement.expression : statement;
      if (ts.isAwaitExpression(call)) call = call.expression;
      if (ts.isEmptyStatement(call)) continue;
      // Keep only consecutive constant records and literal assertions. A call, alias or mutation may change them.
      if (ts.isVariableStatement(call) || ts.isPropertyAccessExpression(call) || ts.isElementAccessExpression(call)) {
        const fixture = ts.isVariableStatement(call) && fixtureName(ts, call);
        if (fixture) fixtures.add(fixture);
        else fixtures.clear();
        incomplete ||= containsExpect(call);
        continue;
      }
      const keys = ts.isCallExpression(call) && assertedFields(ts, call, fixtures);
      if (!keys || keys.some(key => key.issue !== 'fixture_only')) fixtures.clear();
      if (keys) {
        const at = line(call);
        for (const { field, issue } of keys) {
          const previous = checks.get(field);
          if (!previous || (previous.issue && !issue)) checks.set(field, issue
            ? { field, status: 'unknown', issue, line: at }
            : { field, status: 'direct', line: at });
        }
      } else {
        // An opaque helper or conditional can check any field. Keep known direct checks but defer the rest.
        incomplete = true;
      }
    }
    return { checks, incomplete };
  }

  const scanned = new Map<Definition, Scan>();
  return locateVitestCases(ts, file, tests).map(match => {
    if (!match?.body) return;
    const result = scanned.get(match) ?? { line: match.line, ...scan(match.body) };
    scanned.set(match, result);
    return result;
  });
}

function scanVitest(ts: typeof TS, source: string, tests: TestLocation[]) {
  try {
    return inspectFile(ts, source, tests);
  } catch (error) {
    // A syntactically valid expression can exceed TypeScript's parser stack even in a small file.
    if (!(error instanceof RangeError)) throw error;
    return tests.map(() => undefined);
  }
}

export function inspectVitest(ts: typeof TS, source: string, tests: Requested[]): FieldCheck[][] {
  return scanVitest(ts, source, tests).map((test, index) => {
    const { fields } = tests[index];
    if (!test) return fields.map(field => ({ field, status: 'unknown' }));
    return fields.map(field => test.checks.get(field) ??
      { field, status: test.incomplete ? 'unknown' : 'missing', line: test.line });
  });
}

export function inventoryVitest(ts: typeof TS, source: string, tests: TestLocation[]): AssertionInventory[] {
  const fieldName = new RegExp(fieldPattern);
  return scanVitest(ts, source, tests).map(test => {
    if (!test) return { complete: false, fields: [] };
    const fields: AssertionInventory['fields'] = [];
    for (const status of ['direct', 'unknown']) {
      for (const check of test.checks.values()) {
        if (fields.length === 128) break;
        if (check.status === status && fieldName.test(check.field)) fields.push(check);
      }
    }
    // Indirect assertions can refer to any field. Only a complete inventory proves absence.
    return { line: test.line, complete: !test.incomplete && fields.length === test.checks.size, fields };
  });
}
