import type { TaskPlan, Worker } from './studio.js';

export const filename = (path: string) => path.split('/').at(-1)!;
const extension = (path: string) => path.match(/\.(java|py|[cm]?[jt]sx?)$/)?.[1];
const stem = (path: string) => filename(path).replace(/\.[^.]+$/, '');
const isTest = (path: string) => /(?:^test_|_test$|[.-](?:test|spec)$|Tests?$)/.test(stem(path));
type Pair = { code: string; test: string; source: 'delivery' | 'name' | 'request' };

function companion(code: string, test: string) {
  if (extension(code) !== extension(test)) return false;
  const name = stem(code);
  const directory = code.slice(0, -filename(code).length);
  const folder = test.slice(0, -filename(test).length);
  if (extension(code) === 'java') {
    return (folder === directory.replace('src/main/java/', 'src/test/java/') || directory === folder) &&
      [name + 'Test', name + 'Tests'].includes(stem(test));
  }
  if (![directory, directory + 'test/', directory + 'tests/', directory.replace(/^src\//, 'tests/')].includes(folder)) return false;
  return [name + '.test', name + '.spec', 'test_' + name, name + '_test', name + '-test'].includes(stem(test));
}

// Only use paths still selectable at the chosen starting commit. Never invent
// a new path or let a partial catalog resolve an ambiguous filename.
export function suggestPair(paths: string[], prior: string[], request: string, selected?: string): Pair | undefined {
  const usable = paths.filter(path => extension(path) && !/(?:^|\/)(?:node_modules|dist|target|build)\//.test(path));
  const names = new Set(request.match(/[\w$-]+(?:\.(?:test|spec))?/g));
  const named = selected ? [selected] : usable.filter(path => names.has(stem(path)));
  const mentioned = named.filter(path => !isTest(path));
  if (mentioned.length > 1) return;
  const [code] = mentioned;
  if (code && !usable.includes(code)) return;
  const requested = named.filter(isTest);
  if (requested.length) {
    if (requested.length === 1 && code && extension(code) === extension(requested[0])) {
      return { code, test: requested[0], source: 'request' };
    }
    return;
  }
  if (prior.length === 2 && prior.every(path => usable.includes(path))) {
    const source = prior.find(path => !isTest(path));
    const test = prior.find(isTest);
    if (source && test && (!code || code === source) && extension(source) === extension(test)) {
      return { code: source, test, source: 'delivery' };
    }
  }
  if (!code) return;
  const tests = usable.filter(path => isTest(path) && companion(code, path));
  if (tests.length === 1) return { code, test: tests[0], source: 'name' };
}

export function pairTasks(pair: Pair, first: TaskPlan, worker: Worker): TaskPlan[] {
  return [
    { ...first, files: [pair.code], context: [pair.test] },
    { title: '补充回归测试', worker, files: [pair.test], context: [pair.code], instructions: '' },
  ];
}

export function focusedRepair(tasks: TaskPlan[], paths: string[], part: 'code' | 'test'): TaskPlan | undefined {
  if (tasks.length !== 2 || tasks.some(t => t.files.length !== 1)) return;
  const pair = suggestPair(paths, tasks.map(t => t.files[0]), '');
  if (!pair) return;
  const task = tasks.find(t => t.files[0] === pair[part])!;
  const other = part === 'code' ? pair.test : pair.code;
  // Do not discard additional references, or reinterpret a peer dependency.
  if (task.inputs?.length || task.context?.some(path => path !== other)) return;
  return { title: part === 'code' ? '修正实现' : '补强测试', worker: task.worker,
    files: [pair[part]], context: [other], instructions: '' };
}
