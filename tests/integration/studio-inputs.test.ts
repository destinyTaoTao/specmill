import { expect, it } from 'vitest';
import type { DevelopmentTask, Worker } from '../../src/shared/studio.js';
import { developmentBatch, inputProblem, previewPlan } from '../../src/shared/studio-inputs.js';
import { suggestPair, suggestSplit, pairTasks, focusedRepair } from '../../src/shared/studio-assignment.js';

it('proposes one current implementation and test without sending files or carrying old instructions', () => {
  const owner = 'src/main/java/a/Owner.java', tests = 'src/test/java/a/OwnerTests.java';
  const old = ['src/main/java/a/PetValidator.java', 'src/test/java/a/PetControllerTests.java'];
  const paths = [owner, tests, ...old, 'other/a/OwnerTests.java'];
  expect(suggestPair(paths, old, '')).toEqual({ code: old[0], test: old[1], source: 'delivery' });
  const pair = suggestPair(paths, old, 'Owner.getPet 查询')!;
  expect(pair).toEqual({ code: owner, test: tests, source: 'name' });
  expect(suggestPair(paths, old, '', owner)).toEqual(pair);
  expect(suggestPair(paths, [owner, tests, ...old], '')).toBeUndefined();
  expect(suggestPair(paths.slice(0, 3), old, '')).toBeUndefined();
  expect(suggestPair(paths, old, 'Owner.getPet 和 PetValidator')).toBeUndefined();
  expect(suggestPair(paths, [owner, tests], 'PetValidator.java 和 PetControllerTests.java')).toEqual({
    code: old[0], test: old[1], source: 'request',
  });
  expect(suggestPair(paths, [owner, tests], 'PetControllerTests.java')).toBeUndefined();
  expect(suggestPair([...paths, 'src/test/java/a/OwnerTest.java'], [], '', owner)).toBeUndefined();
  expect(suggestPair(['sum.cjs', 'sum.test.cjs'], [], '', 'sum.cjs')?.test).toBe('sum.test.cjs');
  expect(suggestPair(['sum.py', 'tests/test_sum.py'], [], '', 'sum.py')?.test).toBe('tests/test_sum.py');
  expect(suggestPair(['sum.py', 'test_sum.py', 'tests/test_sum.py'], [], '', 'sum.py')).toBeUndefined();
  const tasks = pairTasks(pair, { title: '保持这个标题', worker: 'manual', instructions: '保留本次输入', files: [owner] }, 'pi');
  expect(tasks).toMatchObject([
    { title: '保持这个标题', worker: 'manual', instructions: '保留本次输入', files: [owner], context: [tests] },
    { worker: 'pi', files: [tests], context: [owner] },
  ]);
  expect(inputProblem(tasks)).toBeUndefined();
  expect(focusedRepair(tasks, paths, 'code')).toEqual({
    title: '修正实现', worker: 'manual', files: [owner], context: [tests], instructions: '',
  });
  expect(focusedRepair(tasks, paths, 'test')).toMatchObject({ worker: 'pi', files: [tests], context: [owner] });
  expect(focusedRepair(tasks, [owner], 'test')).toBeUndefined();
  expect(focusedRepair([{ ...tasks[0], files: [owner, 'other.java'] }, tasks[1]], paths, 'test')).toBeUndefined();
});

it('splits explicit files by new checks and only passes the implementation results needed by each test', () => {
  const owner = 'src/main/java/a/Owner.java', unit = 'src/test/java/a/OwnerTests.java';
  const mvc = 'src/test/java/a/PetControllerTests.java', validator = 'src/main/java/a/PetValidator.java';
  const paths = [unit, mvc, owner, validator, 'README.md'];
  const scope = '只改 Owner.java、OwnerTests.java 和 PetControllerTests.java。';
  const checks = [{ criterion: 16, text: 'Owner.getPet 按规范化名字查找。' }, { criterion: 17, text: 'PetController 新增拒绝重名。' }];
  const split = (files = paths, request = scope, assigned = checks) => suggestSplit(files, request, assigned, 'codex', 'pi');
  const tasks = split()!;
  expect(tasks).toMatchObject([
    { worker: 'codex', files: [owner], checks: [16, 17] },
    { worker: 'pi', files: [unit], checks: [16], inputs: [owner] },
    { worker: 'pi', files: [mvc], checks: [17], inputs: [owner] },
  ]);
  expect(tasks.every(t => t.title && t.instructions && !t.context?.length)).toBe(true);
  expect(inputProblem(tasks)).toBeUndefined();
  const four = split(paths, scope + '还有 PetValidator.java', [checks[0], { criterion: 17, text: 'PetController 验证 PetValidator 的错误码' }]);
  expect(four).toMatchObject([
    { files: [owner], checks: [16] }, { files: [validator], checks: [17] },
    { files: [unit], inputs: [owner] }, { files: [mvc], inputs: [validator] },
  ]);
  expect(suggestSplit(['src/order.ts', 'src/price.ts', 'tests/order.spec.ts'], 'order.ts price.ts order.spec.ts',
    [{ criterion: 2, text: 'order 调用 price' }], 'pi', 'pi')).toMatchObject([
    { files: ['src/order.ts'] }, { files: ['src/price.ts'] }, { inputs: ['src/order.ts', 'src/price.ts'] },
  ]);
  expect(split([...paths, 'other/Owner.java'])).toBeUndefined();
  expect(split([...paths, 'other/Owner.java'], owner + ' 和 other/Owner.java 和 OwnerTests.java', [checks[0]])).toBeUndefined();
  expect(split(paths, scope + ' 保持 Owner.java 不变')).toBeUndefined();
  expect(split(paths, scope + ' 不改变 Owner.java')).toBeUndefined();
  expect(split(paths, scope + ' 还需更新 README.md')).toBeUndefined();
  expect(split(paths, scope + ' 不改变原始名称。')).toEqual(tasks);
  expect(split(paths, scope + ' Ghost.java')).toBeUndefined();
  expect(split(paths, scope + ' 只读参考 Owner.java')).toBeUndefined();
  expect(split(paths, scope, [checks[1]])).toBeUndefined();
  expect(split(paths, scope, [...checks, { criterion: 18, text: '有两个可能的用例' }])).toBeUndefined();
  expect(split(paths, 'Owner.java OwnerTests.java')).toBeUndefined();
  expect(split(paths, 'Owner.java,OwnerTests.java,PetControllerTests.java', [])).toBeUndefined();
});

it('previews immediate work, exact prerequisites and the manual stop without inventing a global barrier', () => {
  const tasks = [
    { title: '表单测试', worker: 'pi', files: ['form.test.js'], inputs: ['form.js', 'price.js', 'fee.js'], checks: [2] },
    { title: '价格', worker: 'codex', files: ['price.js', 'fee.js'], checks: [2] },
    { title: '价格测试', worker: 'pi', files: ['price.test.js'], inputs: ['price.js'], checks: [2] },
    { title: '表单', worker: 'manual', files: ['form.js'] },
  ].map(t => ({ ...t, worker: t.worker as Worker, instructions: '' }));
  const plan = previewPlan(tasks, [2, 3]);
  expect(plan.batch).toEqual([1, 2, 3]);
  expect(plan.steps).toEqual([
    { index: 1, after: [], authorized: true }, { index: 3, after: [], authorized: true },
    { index: 2, after: [1], authorized: true }, { index: 0, after: [3, 1], authorized: false },
  ]);
  expect(plan.unassigned).toEqual([3]);
  tasks[3].worker = 'codex';
  expect(previewPlan(tasks, [2]).steps.at(-1)).toEqual({ index: 0, after: [3, 1], authorized: true });
  tasks[1].inputs = ['form.test.js'];
  expect(previewPlan(tasks, [2]).problem).toContain('互相等待');
  expect(previewPlan(tasks, [2]).steps).toEqual([]);
  expect(previewPlan(tasks, [2]).batch).toEqual([]);
});

it('lists the producer first even when several tasks follow a manual handoff in reverse order', () => {
  const tasks = [
    { title: '测试', worker: 'pi', files: ['form.test.js'], inputs: ['form.js'] },
    { title: '表单', worker: 'codex', files: ['form.js'], inputs: ['fees.js'] },
    { title: '费用', worker: 'manual', files: ['fees.js'] },
  ].map(t => ({ ...t, worker: t.worker as Worker, instructions: '' }));
  const plan = previewPlan(tasks, []);
  expect(plan.batch).toEqual([2]);
  expect(plan.steps).toEqual([
    { index: 2, after: [], authorized: true },
    { index: 1, after: [2], authorized: false },
    { index: 0, after: [1], authorized: false },
  ]);
});

const states: [Worker, DevelopmentTask['status'], string?][] = [
  ['codex', 'waiting'], ['manual', 'waiting'], ['pi', 'running'], ['pi', 'error'],
  ['manual', 'manual'], ['codex', 'done', 'saved'], ['manual', 'done', 'saved'], ['pi', 'done'],
];

// Replay a proposed batch as a sequence of individual grants. Preparing a
// manual directory cannot unlock a consumer. Only a saved result can do that.
function checkBatch(tasks: DevelopmentTask[], dependencies: number[][]) {
  const available = tasks.map(t => t.status === 'done' && !!t.commit);
  const remaining = tasks.map(t => t.status === 'waiting' || t.status === 'running');
  const ready = (i: number) => remaining[i] && dependencies[i].every(j => available[j]);
  const batch = developmentBatch(tasks);
  for (const i of batch) {
    if (!ready(i)) throw Error('Unauthorized or repeated work: ' + JSON.stringify({ tasks, batch, i }));
    remaining[i] = false;
    available[i] = tasks[i].worker !== 'manual';
  }
  if (tasks.some((_, i) => ready(i))) throw Error('Skipped ready work: ' + JSON.stringify({ tasks, batch }));
}

function checkStates(tasks: DevelopmentTask[], dependencies: number[][], index = 0): void {
  if (index === tasks.length) return checkBatch(tasks, dependencies);
  const task = tasks[index];
  for (const [worker, status, commit] of states) {
    task.worker = worker;
    task.status = status;
    task.commit = commit;
    checkStates(tasks, dependencies, index + 1);
  }
}

it('validates every dependency graph up to four tasks and every combination of execution states', () => {
  let valid = 0;
  for (let n = 1; n <= 4; n++) {
    const ids = Array.from({ length: n }, (_, i) => i);
    const edges = ids.flatMap(i => ids.filter(j => j !== i).map(j => [i, j]));
    const file = (i: number) => 'src/任务' + i + '.ts';
    for (let mask = 0; mask < 2 ** edges.length; mask++) {
      const deps = ids.map((): number[] => []);
      edges.forEach(([i, j], bit) => { if (mask & (1 << bit)) deps[i].push(j); });
      const tasks: DevelopmentTask[] = ids.map(i => ({ title: file(i), instructions: '', files: [file(i)],
        inputs: deps[i].map(file), worker: 'pi', status: 'waiting' }));
      // Detect cycles independently via transitive closure.
      const reach = ids.map(i => ids.map(j => deps[i].includes(j)));
      for (const k of ids) for (const i of ids) for (const j of ids) {
        if (reach[i][k] && reach[k][j]) reach[i][j] = true;
      }
      const cyclic = ids.some(i => reach[i][i]);
      expect(!!inputProblem(tasks)).toBe(cyclic);
      if (cyclic) continue;
      valid++;
      for (let manual = 0; manual < 1 << n; manual++) {
        for (const i of ids) tasks[i].worker = manual & (1 << i) ? 'manual' : 'pi';
        const { steps } = previewPlan(tasks, []);
        const order = steps.map(step => step.index);
        if (new Set(order).size !== n || steps.some(({ index: i, authorized }) =>
          deps[i].some(j => order.indexOf(j) >= order.indexOf(i)) ||
          authorized !== !ids.some(j => reach[i][j] && tasks[j].worker === 'manual'))) {
          throw Error('Invalid preview: ' + JSON.stringify({ tasks, steps }));
        }
      }
      checkStates(tasks, deps);
    }
  }
  expect(valid).toBe(1 + 3 + 25 + 543);
}, 30000);
