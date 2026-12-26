import { specQualityHints, type SpecDraft } from '../shared/spec-quality';

export function SpecQualityHints({ draft }: { draft: SpecDraft }) {
  const hints = specQualityHints(draft);
  if (!hints.length) return null;
  return <details aria-label="规格自查">
    <summary>规格自查 · {hints.length} 条提示{hints.some(hint => hint.kind === 'invalid') && ' · 请修正测试标识'}{hints.some(hint => hint.kind === 'invalidAssertion') && ' · 请修正断言声明'}</summary>
    <small>根据测试标识和中文关键词提示。请按实际需求取舍，仍需核对测试覆盖情况。</small>
    <ul>{hints.map(({ kind, conditions, advice, example }) => <li key={[kind, conditions, advice].join('-')}>
      {conditions.length ? `条件 ${conditions.join('、')}` : '目标或范围'} · {advice}
      {example && <div><small>可试场景 · {example}</small></div>}
    </li>)}</ul>
  </details>;
}
