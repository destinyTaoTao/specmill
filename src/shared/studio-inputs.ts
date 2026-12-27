import type { DevelopmentTask, TaskPlan } from './studio.js';

// Paths, not array positions, identify an input across edits to the plan.
// A plan already requires exactly one writer per file.
export function taskInputs(tasks: TaskPlan[], task: TaskPlan) {
  return (task.inputs ?? []).map(path => ({ path, from: tasks.findIndex(t => t.files.includes(path)) }));
}

export function inputsReady(tasks: DevelopmentTask[], task: DevelopmentTask) {
  return taskInputs(tasks, task).every(({ from }) => tasks[from]?.status === 'done' && tasks[from].commit);
}

export function overlappingFile(tasks: TaskPlan[]) {
  const outputs: string[] = [];
  for (const path of tasks.flatMap(t => t.files)) {
    const name = path.normalize('NFC').toLowerCase();
    if (outputs.some(p => p === name || name.startsWith(p + '/') || p.startsWith(name + '/'))) return path;
    outputs.push(name);
  }
}

function orderedSteps(edges: ReturnType<typeof taskInputs>[], first: number[] = []) {
  const resolved = new Set(first);
  while (resolved.size < edges.length) {
    const next = edges.findIndex((refs, i) => !resolved.has(i) && refs.every(r => resolved.has(r.from)));
    if (next < 0) break;
    resolved.add(next);
  }
  return [...resolved];
}

export function inputProblem(tasks: TaskPlan[]) {
  const edges = tasks.map(task => taskInputs(tasks, task));
  for (const [index, inputs] of edges.entries()) {
    const task = tasks[index];
    if ((task.context?.length ?? 0) + inputs.length > 16) return '任务 ' + (index + 1) + ' 最多参考 16 个文件。';
    const seen = new Set(task.files.map(path => path.normalize('NFC').toLowerCase()));
    for (const path of task.context ?? []) {
      const key = path.normalize('NFC').toLowerCase();
      if (seen.has(key)) return '任务 ' + (index + 1) + ' 重复选择了文件，请移除只读参考中的 ' + path + '。';
      seen.add(key);
    }
    for (const { path, from } of inputs) {
      if (from < 0) return '任务 ' + (index + 1) + ' 等待的文件已无人修改，请移除或重新选择 ' + path + '。';
      if (from === index) return '任务不能等待自己的修改，请移除 ' + path + '。';
      const key = path.normalize('NFC').toLowerCase();
      if (seen.has(key)) return '同一文件只能参考一个版本，请检查 ' + path + '。';
      seen.add(key);
    }
  }
  if (orderedSteps(edges).length !== tasks.length) return '任务之间在互相等待，请取消一处本轮结果的引用。';
}

// Topological order of work that can complete with this one authorization.
// Creating a manual worktree cannot authorize a later model call on its contents.
export function developmentBatch(tasks: DevelopmentTask[]) {
  const indexes = new Set<number>();
  for (;;) {
    const next = tasks.findIndex((task, i) => !indexes.has(i) &&
      (task.status === 'waiting' || task.status === 'running') &&
      taskInputs(tasks, task).every(({ from }) =>
        (tasks[from]?.status === 'done' && tasks[from].commit) || (indexes.has(from) && tasks[from].worker !== 'manual')));
    if (next < 0) return [...indexes];
    indexes.add(next);
  }
}

// A preview grants no permission. Use the execution batch for the call limit,
// but show independent starters together, even with out-of-order dependencies.
export function previewPlan(tasks: TaskPlan[], newCriteria: number[]) {
  const overlap = overlappingFile(tasks);
  const problem = overlap ? overlap + ' 与其他文件的修改范围重叠，请只交给一个任务。' : inputProblem(tasks);
  const batch = problem ? [] : developmentBatch(tasks.map(t => ({ ...t, status: 'waiting' })));
  const edges = tasks.map(task => taskInputs(tasks, task));
  const steps = problem ? [] : orderedSteps(edges, batch).map(index => ({
    index, after: [...new Set(edges[index].map(ref => ref.from))], authorized: batch.includes(index),
  })).sort((a, b) => Number(!!a.after.length) - Number(!!b.after.length));
  const unassigned = newCriteria.filter(n => !tasks.some(t => t.checks?.includes(n)));
  return { problem, batch, steps, unassigned };
}

export function batchSummary(tasks: TaskPlan[], indexes: number[]) {
  const calls = indexes.filter(i => tasks[i].worker !== 'manual').length;
  return '任务 ' + indexes.map(i => i + 1).join('、') + ' · ' +
    (calls ? '最多调用 Agent ' + calls + ' 次' : '只准备目录，不调用 Agent');
}
