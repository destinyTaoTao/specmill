import { expect, it } from 'vitest';
import type { DevelopmentTask, Worker } from '../../src/shared/studio.js';
import { developmentBatch, inputProblem } from '../../src/shared/studio-inputs.js';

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
      checkStates(tasks, deps);
    }
  }
  expect(valid).toBe(1 + 3 + 25 + 543);
}, 30000);
