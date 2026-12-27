import { expect, it } from 'vitest';
import { sameJavaTokens } from '../../src/server/studio/java-format.js';

it('accepts only whitespace between identical Java tokens, keeping escapes, comments and quotes intact', () => {
  const source = 'if(x!=-1&&x<.5f){f("a b\\"c",\'\\u2011\');/* a */ // hi\r\nx++;}';
  const formatted = 'if (x != -1 && x < .5f) {\n\tf("a b\\"c", \'\\u2011\'); /* a */ // hi\n\tx++;\n}';
  expect(sameJavaTokens(source, formatted)).toBe(true);
  expect(sameJavaTokens('while(余量>0){余量--;}', 'while (余量 > 0) { 余量--; }')).toBe(true);
});

it.each([
  ['"a b"', '"ab"'], ['char a = \' \';', 'char a = \'\';'], ['x++;', 'x+ +;'],
  ['x -= 1;', 'x - = 1;'], ['x > > 2', 'x >> 2'], ['x = 1e-3;', 'x = 1e - 3;'],
  ['x = 3 . 1;', 'x = 3.1;'], ['int a;', 'inta;'], ['non-sealed', 'non - sealed'],
  ['x// y\nz', 'x// yz'], ['/*abc*/', '/*a bc*/'], ['x / *a* / y', 'x /*a*/ y'],
  ['f("1")', 'g("1")'], ['"""a b"""', '"""ab"""'], ['"\\u0022 a b"', '"\\u0022 ab"'],
  ['String s = "oops', 'String s="oops'], ['\\u0061 + 2', '\\u0061+2'], ['x->x', 'x - > x'],
])('rejects token changes and unsupported Java syntax: %s', (before, after) => {
  expect(sameJavaTokens(before, after)).toBe(false);
});
