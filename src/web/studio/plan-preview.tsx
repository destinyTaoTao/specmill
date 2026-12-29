import type { TaskPlan } from '../../shared/studio';
import { workerNames } from '../../shared/studio';
import { testCommands, type TestRunner } from '../../shared/studio-checks';
import type { previewPlan } from '../../shared/studio-inputs';
import type { Catalog } from './api';
import { Avatar, Btn } from './ui';

export function CheckChoices({ task, index, criteria, newCriteria, set }: {
  task: TaskPlan; index: number; criteria: string[]; newCriteria: number[]; set: (checks: number[]) => void;
}) {
  const selected = task.checks ?? [];
  const retained = criteria.map((_, n) => n + 1).filter(n => !newCriteria.includes(n));
  const option = (n: number) => <label key={n}>
    <input type="checkbox" aria-label={'任务 ' + (index + 1) + ' 负责标准 ' + n} checked={selected.includes(n)}
      onChange={e => set(e.target.checked ? [...selected, n].sort((a, b) => a - b) : selected.filter(k => k !== n))}/>
    <span>{n}. {criteria[n - 1]}</span>
  </label>;
  return <details className="plan-checks">
    <summary>负责标准{selected.length ? ' · ' + selected.join('、') : ''}</summary>
    <p className="hint">同一标准可以分给实现和测试。分工后仍须验证。</p>
    {newCriteria.map(option)}
    {!!retained.length && <details>
      <summary>沿用的 {retained.length} 条标准</summary>
      <p className="hint">测试时会逐条核对。只需勾选本次要改的部分。</p>
      {retained.map(option)}
    </details>}
  </details>;
}

export function PlanPreview({ tasks, plan, criteria, retained, catalog, edit, disabled, local, baseline, flow }: {
  tasks: TaskPlan[]; plan: ReturnType<typeof previewPlan>; criteria: string[]; retained: number;
  catalog: Catalog; edit: () => void; disabled: boolean; local: boolean; baseline?: () => void;
  flow?: { runner: TestRunner; active: boolean; set: (enabled: boolean) => void };
}) {
  const first = plan.steps.filter(s => !s.after.length).length;
  const calls = plan.batch.filter(i => tasks[i].worker !== 'manual').length;
  const maven = flow?.runner === 'maven';
  // Two reviewers, two votes, one retry and optionally one implementation fix.
  const total = calls + (maven ? 6 : 5);
  return <section className="plan-preview" aria-label="执行计划">
    <div className="row spread">
      <h2>执行计划{local && <span className="hint"> · 本机拆分</span>}</h2>
      <Btn small disabled={disabled} onClick={edit}>调整分工</Btn>
    </div>
    <p>{tasks.length} 项任务{first > 1 && ' · ' + first + ' 项可同时开始'} · {flow?.active ? '全程最多调用 Agent ' + total + ' 次' :
      calls ? '开发最多调用 Agent ' + calls + ' 次' : '仅创建手动目录'}</p>
    {!!retained && <p className="hint">另有 {retained} 条沿用标准，测试时核对原用例。</p>}
    {!!plan.unassigned.length && <details className="plan-gaps">
      <summary>{plan.unassigned.length === 1 ? '标准 ' + plan.unassigned[0] : plan.unassigned.length + ' 条标准'} 尚未分配</summary>
      {plan.unassigned.map(n => <p key={n}>{n}. {criteria[n - 1]}</p>)}
      <p>可在「调整分工」中指定负责的任务。验收时仍需逐条核对。</p>
    </details>}
    {flow && <div className="flow-option">
      <label className="check">
        <input type="checkbox" aria-describedby="flow-scope" disabled={disabled} checked={flow.active}
          onChange={e => flow.set(e.target.checked)}/>
        <b>连续执行到待交付</b>
      </label>
      <div id="flow-scope">
        <p className="hint">独立合并，运行 <code>{testCommands[flow.runner]}</code>{maven && ' 完整回归。旧版优先对照相关测试类，无法确定时跑全量'}。
          将需求、差异和测试摘要交给 Codex 和 Pi 评审。</p>
        {flow.active && <>
          <p className="hint">会执行项目代码，可能下载依赖。无效回复可重试一次。交付与写回由你确认。</p>
          {maven && <p className="hint">允许离线整理格式（<code>mvn -o spring-javaformat:apply</code>）和定向修复单项断言涉及的实现，各一次。复测后由你核对。</p>}
        </>}
      </div>
    </div>}
    <ol>
      {plan.steps.map(({ index, after, authorized }) => {
        const t = tasks[index];
        const wait = after.length ? '等任务 ' + after.map(i => i + 1).join('、') + ' 完成' : '先开始';
        return <li key={index} value={index + 1}>
          <span className="task-index">{index + 1}</span>
          <div>
            <div className="row spread"><h3>{t.title}</h3>
              <span className="plan-owner"><Avatar worker={t.worker} size={19}/>{workerNames[t.worker]}</span>
            </div>
            <p className="plan-timing">{wait}{!authorized && '，需再次确认'}{!!t.checks?.length && ' · 标准 ' + t.checks.join('、')}</p>
            {t.files.map(path => <p key={path} className="plan-path">
              {catalog.paths.includes(path) ? '修改' : catalog.limited ? '写入' : '新建'} <code>{path}</code>
            </p>)}
            <details>
              <summary>说明与参考文件</summary>
              {t.instructions && <p>{t.instructions}</p>}
              {t.checks?.map(n => <p key={n}>标准 {n} · {criteria[n - 1]}</p>)}
              {t.context?.map(path => <p key={path}>只读起点 · <code>{path}</code></p>)}
              {t.inputs?.map(path => <p key={path}>只读本轮结果 · <code>{path}</code></p>)}
              {!t.context?.length && !t.inputs?.length && <p>无额外参考文件。</p>}
            </details>
          </div>
        </li>;
      })}
    </ol>
    {baseline && <Btn small kind="link" disabled={disabled} onClick={baseline}>核验已有功能</Btn>}
  </section>;
}
