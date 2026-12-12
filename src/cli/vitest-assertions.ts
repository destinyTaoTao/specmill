import type TS from 'typescript';
import { fieldPattern, type FieldCheck } from '../shared/assertions.js';
import type { AssertionInventory } from '../shared/field-coverage.js';

type TestLocation = { title: string; ancestors?: string[] };
type Requested = TestLocation & { fields: string[] };
type Definition = { ancestors: string[]; line: number; body?: TS.ConciseBody };
type Scan = { line: number; direct: Map<string, number>; incomplete: boolean };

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

// Only trust a called matcher and its actual value. Its message and expected values can mention unrelated fields.
function assertedFields(ts: typeof TS, call: TS.CallExpression): string[] | undefined {
  if (!ts.isPropertyAccessExpression(call.expression) || call.flags & ts.NodeFlags.OptionalChain) return;
  const matcher = call.expression.name.text;
  const [expected] = call.arguments;
  if (!(unary.has(matcher) || (binary.has(matcher) && expected && !ts.isSpreadElement(expected)))) return;
  let check = call.expression.expression;
  while (ts.isPropertyAccessExpression(check) && ['not', 'resolves', 'rejects'].includes(check.name.text)) {
    check = check.expression;
  }
  if (!ts.isCallExpression(check) || !ts.isIdentifier(check.expression) || check.expression.text !== 'expect') return;
  const [actual] = check.arguments;
  if (!actual || ts.isSpreadElement(actual)) return;
  let base = actual;
  while (ts.isPropertyAccessExpression(base) || ts.isElementAccessExpression(base) || ts.isParenthesizedExpression(base)) {
    base = base.expression;
  }
  if (ts.isObjectLiteralExpression(base)) return;
  const keys: string[] = [];
  if (ts.isPropertyAccessExpression(actual)) keys.push(actual.name.text);
  if (ts.isElementAccessExpression(actual) && ts.isStringLiteralLike(actual.argumentExpression)) {
    keys.push(actual.argumentExpression.text);
  }
  if (matcher === 'toHaveProperty') return ts.isStringLiteralLike(expected) ? [...keys, expected.text] : undefined;
  if (equality.has(matcher) && ts.isObjectLiteralExpression(expected)) {
    for (const property of expected.properties) {
      if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) return;
      if (!ts.isIdentifier(property.name) && !ts.isStringLiteralLike(property.name)) return;
      keys.push(property.name.text);
    }
  }
  return keys.length ? keys : undefined;
}

function inspectFile(ts: typeof TS, source: string, tests: TestLocation[]): (Scan | undefined)[] {
  const file = ts.createSourceFile('test.ts', source, ts.ScriptTarget.Latest);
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

  function containsExpect(node: TS.Node): boolean {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'expect') return true;
    return !!ts.forEachChild(node, containsExpect);
  }

  function scan(body: TS.ConciseBody) {
    const direct = new Map<string, number>();
    if (ts.isBlock(body) && shadowsVitest(ts, body.statements)) return { direct, incomplete: true };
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
      if (ts.isVariableStatement(call) || ts.isPropertyAccessExpression(call) || ts.isElementAccessExpression(call)) {
        incomplete ||= containsExpect(call);
        continue;
      }
      const keys = ts.isCallExpression(call) && assertedFields(ts, call);
      if (keys) {
        for (const key of keys) if (!direct.has(key)) direct.set(key, line(call));
      } else {
        // An opaque helper or conditional can check any field. Keep known direct checks but defer the rest.
        incomplete = true;
      }
    }
    return { direct, incomplete };
  }

  // The parser can recover plausible-looking calls even from a truncated test.
  const diagnostics = (file as TS.SourceFile & { parseDiagnostics?: readonly TS.Diagnostic[] }).parseDiagnostics;
  if (diagnostics?.length === 0 && !shadowsVitest(ts, file.statements)) index(file.statements, []);
  const scanned = new Map<Definition, Scan>();
  return tests.map(({ title, ancestors }) => {
    const candidates = definitions.get(title) ?? [];
    const matches = ancestors ? candidates.filter(test =>
      test.ancestors.length === ancestors.length && ancestors.every((part, i) => part === test.ancestors[i])) : candidates;
    const [match] = matches;
    if (matches.length !== 1 || !match.body) return;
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
    return fields.map(field => test.direct.has(field)
      ? { field, status: 'direct', line: test.direct.get(field) }
      : { field, status: test.incomplete ? 'unknown' : 'missing', line: test.line });
  });
}

export function inventoryVitest(ts: typeof TS, source: string, tests: TestLocation[]): AssertionInventory[] {
  const fieldName = new RegExp(fieldPattern);
  return scanVitest(ts, source, tests).map(test => {
    if (!test) return { complete: false, fields: [] };
    const fields: AssertionInventory['fields'] = [];
    for (const [field, line] of test.direct) {
      if (fieldName.test(field)) fields.push({ field, status: 'direct', line });
      if (fields.length === 128) break;
    }
    // Indirect assertions can refer to any field. Only a complete inventory proves absence.
    return { line: test.line, complete: !test.incomplete && fields.length === test.direct.size, fields };
  });
}
