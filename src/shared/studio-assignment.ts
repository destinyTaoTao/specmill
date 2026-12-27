import type { Round, TaskPlan, Ticket, Worker } from './studio.js';
import { isMaven, javaMarkers, matchingCases } from './studio-checks.js';

export const filename = (path: string) => path.split('/').at(-1)!;
const extension = (path: string) => path.match(/\.(java|py|[cm]?[jt]sx?)$/)?.[1];
const stem = (path: string) => filename(path).replace(/\.[^.]+$/, '');
const isTest = (path: string) => /(?:^test_|_test$|[.-](?:test|spec)$|Tests?$)/.test(stem(path));
const editable = (path: string) => extension(path) && !/(?:^|\/)(?:node_modules|dist|target|build)\//.test(path);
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
  const usable = paths.filter(editable);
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

// Only split small, explicitly named sets. A test can refer to its subject
// (OwnerTests -> Owner). Multiple suites must have unambiguous ownership.
export function suggestSplit(paths: string[], request: string, changes: { criterion: number; text: string }[],
  implement: Worker, verify: Worker): TaskPlan[] | undefined {
  const text = [request, ...changes.map(c => c.text)].join('\n');
  if (!changes.length || /只读|参考|不(?:要|得)?(?:修改|改(?!变))|禁止|不变|read[ -]?only|do not (?:edit|modify)|unchanged/i.test(text)) return;
  if (/不(?:要|得)?改变[^。；\n]{0,80}\.[a-z]+/i.test(text)) return;
  const words = (text.match(/[\w$./-]+/g) ?? []).map(word => word.replace(/\.$/, ''));
  const named = new Set(words.filter(extension));
  if (named.size < 3 || named.size > 4) return;
  const other = new Set(words.filter(word => word.includes('.') && !named.has(word)));
  if (paths.some(p => other.has(p) || other.has(filename(p)))) return;
  const files: string[] = [];
  for (const name of named) {
    const found = paths.filter(p => p === name || filename(p) === name);
    if (found.length !== 1 || !editable(found[0]) || files.includes(found[0])) return;
    files.push(found[0]);
  }
  if (new Set(files.map(extension)).size !== 1 || new Set(files.map(stem)).size !== files.length) return;
  const sources = files.filter(p => !isTest(p)), tests = files.filter(isTest);
  if (!sources.length || !tests.length) return;
  const owners = new Map(files.map(file => [file, [] as number[]]));
  for (const { criterion, text } of changes) {
    const words = new Set(text.match(/[\w$-]+/g));
    for (const group of [sources, tests]) {
      const targets = group.length === 1 ? group : group.filter(path => {
        const name = stem(path);
        return words.has(name) || (isTest(path) && words.has(name.replace(/^test_|_test$|[.-](?:test|spec)$|Tests?$/g, '')));
      });
      if (!targets.length || (group === tests && targets.length > 1)) return;
      for (const file of targets) owners.get(file)!.push(criterion);
    }
  }
  if (files.some(file => !owners.get(file)!.length)) return;
  return [...sources, ...tests].map(file => {
    const test = isTest(file), checks = owners.get(file)!;
    const inputs = sources.filter(path => owners.get(path)!.some(n => checks.includes(n)));
    return { title: (test ? '补充测试 · ' : '实现 · ') + filename(file),
      worker: test ? verify : implement, files: [file], checks, ...(test ? { inputs } : {}),
      instructions: test ? '对照本轮实现，为负责的每条标准分别新增带对应编号的用例，核对真实结果，保留已有断言。' :
        '只在分配的文件内实现负责的标准，保留已有行为与接口，测试交给后续任务。' };
  });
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

// Logs are untrusted. Match a complete Spring Java Format failure against
// this checkout's changed task files. Never copy commands or paths from logs.
export function formattingRepair(round: Round): TaskPlan | undefined {
  const run = round.tests.at(-1);
  if (!run || !isMaven(run) || run.passed || run.report || run.unverified || round.baseline ||
    !round.directory || !round.target || run.target !== round.target) return;
  const lines = run.output.split(/\r?\n/);
  const heading = /^\[ERROR\] Failed to execute goal io\.spring\.javaformat:spring-javaformat-maven-plugin:[\w.-]+:validate .*: Formatting violations found in the following files:$/;
  const start = lines.findIndex(line => heading.test(line));
  if (start < 0 || lines.some((line, i) => i !== start && heading.test(line))) return;
  const root = round.directory.replaceAll('\\', '/') + '/';
  const changed = round.tasks.filter(t => t.status === 'done').flatMap(t => t.files)
    .filter(p => p.endsWith('.java') && round.files?.includes(p));
  const files: string[] = [];
  let i = start + 1;
  for (; i < lines.length; i++) {
    const path = lines[i].match(/^\[ERROR\]\s+\* (.+)$/)?.[1].replaceAll('\\', '/');
    if (!path) break;
    const file = changed.find(p => root + p === path);
    if (!file || files.includes(file) || files.length >= 16) return;
    files.push(file);
  }
  if (lines[i]?.trimEnd() === '[ERROR]') i++;
  if (!files.length || lines[i] !== '[ERROR] Run `spring-javaformat:apply` to fix.') return;
  return { worker: 'manual', title: '整理 Java 格式', files,
    instructions: '仅按 Spring Java Format 整理以下文件，保留代码逻辑和测试断言，改完重新运行 mvn test。\n' + files.join('\n') };
}

// Narrow a multi-task repair only when the failing suite, numbered check and
// actual dependency agree. The owner still chooses whether to use the draft.
export function failedImplementation(ticket: Ticket, paths: string[]): TaskPlan | undefined {
  const previous = ticket.rounds.at(-2), current = ticket.rounds.at(-1);
  if (!previous?.target || previous.target !== current?.parent || previous.revision !== current.revision ||
    previous.tasks.length < 3) return;
  return assertionRepair(ticket, previous, paths);
}

export function assertionRepair(ticket: Ticket, previous: Round, paths: string[]): TaskPlan | undefined {
  const run = previous.tests.at(-1);
  if (!run || run.target !== previous.target || !isMaven(run) || run.passed || run.report?.failed !== 1) return;
  const failures = run.report.cases?.filter(c => c.status === 'failed');
  if (failures?.length !== 1 || failures[0].failureKind !== 'assertion') return;
  const [failed] = failures;
  const n = javaMarkers(ticket).findIndex(prefix => failed.name.startsWith(prefix)) + 1;
  if (!n || !failed.suite || failed.suite.split(':').length > 2 || !/^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(failed.name) ||
    !matchingCases(ticket, run, n).includes(failed) ||
    run.report.cases!.some(c => c !== failed && c.name === failed.name && c.suite === failed.suite)) return;
  const [module, suite] = failed.suite.includes(':') ? failed.suite.split(':') : ['', failed.suite];
  const file = (module ? module + '/' : '') + 'src/test/java/' + suite.replaceAll('.', '/') + '.java';
  const test = previous.tasks.find(t => t.files.includes(file));
  if (test?.inputs?.length !== 1 || !test.checks?.includes(n)) return;
  const code = previous.tasks.find(t => t.files.includes(test.inputs![0]));
  if (!code?.checks?.includes(n) || isTest(code.files[0])) return;
  const fix = focusedRepair([code, test], paths, 'code');
  if (fix) return { ...fix, checks: [n] };
}
