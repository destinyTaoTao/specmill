// Conservative token comparison for formatter output, not a Java parser.
// Preserve comments, literals and compound operators byte for byte. Reject
// text blocks and escapes that can change token boundaries before lexing.
function tokens(source: string) {
  if (/"""|\\u+(?:000[ad]|002[27af]|005c)/i.test(source)) return;
  const rules = [
    /[ \t\f\r\n]+/y,
    /\/\/[^\r\n]*|\/\*[\s\S]*?\*\//y,
    /"(?:[^"\\\r\n]|\\[^\r\n])*"|'(?:[^'\\\r\n]|\\[^\r\n])*'/y,
    /(?:0[xX][\da-fA-F_.]+[pP]|[\d_.]+[Ee])[+-]?[\d_]+[fFdD]?/y,
    /(?:\d|\.\d)[\p{ID_Continue}$.]*/uy,
    /non-sealed(?![\p{ID_Continue}$])|[\p{ID_Start}_$][\p{ID_Continue}$]*/uy,
    />>>=?|>>=?|<<=?|\.\.\.|::|->|\+\+|--|&&|\|\||[=<>!+\-*/&|^%]=/y,
    /[(){}[\];,.@=><!~?:+\-*&|^%]|\/(?![/*])/y,
  ];
  const parts: string[] = [];
  for (let i = 0; i < source.length;) {
    const start = i;
    for (const rule of rules) {
      rule.lastIndex = i;
      const item = rule.exec(source);
      if (!item) continue;
      if (rule !== rules[0]) parts.push(item[0]);
      i = rule.lastIndex;
      break;
    }
    if (i === start) return;
  }
  return parts;
}

export function sameJavaTokens(before: string, after: string) {
  const left = tokens(before), right = tokens(after);
  return !!left?.length && left.length === right?.length && left.every((value, index) => right[index] === value);
}
