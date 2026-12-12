export const testKeyPattern = '[A-Za-z0-9][A-Za-z0-9._-]{0,79}';
const testTitle = new RegExp(`^\\[(${testKeyPattern})\\](?:\\s|$)`);
const validKey = new RegExp(`^${testKeyPattern}$`);

export function testKeyFromTitle(title: string) {
  return testTitle.exec(title)?.[1];
}

// 普通条件返回空列表，显式但不合法的关联返回 null，不能静默降级为手工条件。
export function linkedTests(text: string) {
  const line = text.trimStart();
  if (!line.startsWith('[test:')) return [];
  const keys = /^\[test:([^\]]+)\](?:\s|$)/.exec(line)?.[1].split(',').map(key => key.trim());
  if (!keys || keys.length > 10 || new Set(keys).size !== keys.length || !keys.every(key => validKey.test(key))) return null;
  return keys;
}
