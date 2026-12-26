# Web 最终验收缺口

用户处理了排序失败并核对了补测，但只选择了两项条件中的一项。预览应提前指出漏选的条件，用户仍可只确认本次选择。失败处置、证据采集、人工决定各自独立。团队编排不在本次范围内。

## 冻结条件

每行是一条可直接用于工作台的条件。方括号中的测试标识对应下表用例标题开头的标识。

- [test:review.partial] 默认只展示已保存的验收缺口，切换全部条件时保留选择、复用理由和确认预览。漏选时显示缺口数量、条件名称和处理入口，禁止最终验收，允许仅确认所选条件。
- [test:review.complete] 有效决定、显式豁免和本次合格选择覆盖全部条件，且无阻塞失败时，允许用户完成最终验收。
- [test:review.failure] 未处置失败阻塞验收，补测不自动消除失败，用户处置后仍须确认条件。
- [test:review.stale] 预览后相关数据变化，拒绝过期确认，不写入本批决定或完成快照。
- [test:review.rebaseline,review.cycle] 同一周期重新冻结规格时，保留条件的未处置失败继续阻塞验收。交接保留失败出处，新周期沿用历史证据要说明复用理由。
- [test:review.retest,review.retest-restore,review.report-replay] 失败前的通过、重导的相同报告和事后补挂的旧执行不能用于补测。时钟变化或恢复工作台后仍按执行与失败的先后核对。
- [test:review.retest-ui] 切换失败时重新筛选可用补测。明细、预览和决定显示实际引用的断言。条件重排预填唯一关联，采纳前重新核对证据变化。
- [test:spec.expected,spec.paths,spec.conflict] 测试标识和断言不能代替预期结果。自查按操作和限额提示缺口，并指出同一场景下相反的授权或不同限额，区分不可核对的措辞与字段错误。
- [test:test.run,test.run-order,test.run-npm] 本机明确指定命令后才运行，支持通过 npm 采集 Playwright 原生报告，核对同一提交、写会话和基线。同一运行编号只能启动一次，执行中登记的失败不能被本次结果解除。
- [test:test.run-worktree,test.run-failure,test.run-invalid] 工作区变化、超时、报告异常时拒收通过证据。失败报告保留对应失败，不记录命令参数和日志。
- [test:spec.draft] 草案和冻结预览可自查边界、异常、权限与测试关联。提示不代替验证，也不禁止保留手工条件。
- [test:review.recheck] 切换冻结目标时，列明需复验的条件与实际验证版本。预览不会复用旧证据，用户明确确认后才能记为复用。
- [test:mapping.suggest] 根据指定版本的草案或冻结条件与报告建议测试映射，标出缺测和失效映射。可另存草案供人工核对，不覆盖已有文件，不写入证据。
- [test:evidence.check] 一条命令采集显式关联的结果并核对当前验收缺口。目标未确认时保留全部缺口，重试同一请求时重新核对且不重复登记执行。
- [test:assertions.review] [assert:evidenceCount,decisionCount] 按测试提交检查指定用例的字段断言。区分无效断言、只检查存在或真值和缺失断言，给出位置及独立预期值建议。重复请求不增加证据，不产生验收决定。
- [test:fields.suggest] 在草案和选定的规格摘录上给出字段建议，默认不勾选。只把用户确认的字段加入当前编辑内容。保存草案后重新预览，另行确认冻结。
- [test:fields.compare] 在草案和规格摘录中区分直接断言、需补测和不确定项。自比较和只检查非空不能算已覆盖。展开补测示例不勾选字段、不修改规格、不登记证据。跳过、失败或版本失效时不展示旧建议。
- [test:impact.diff] 用指定 Git 提交到 HEAD 的文件变化核对受影响的冻结条件和未归属文件。只有显式授权才发布预览，规格文件改动须复核全部条件，提交变化后拒绝旧变异报告。
- [test:impact.review] 在同一组已保存条件和提交上核对改动及报告。源码建议与现有归属分开，区分改动命中函数、未命中和无法定位。仅在测试映射与报告能确定测试源码时允许自动定位，显式路径优先。未通过的报告不支持字段结论。按字段缺口建议的 Python 变异计划需另行核对和确认执行。
- [test:impact.preview] 展开影响范围后才能读取预览，优先展示存活变异，区分未提供报告、无法判断与已检出。仅下载勾选的关联或待确认计划，下载前复核快照。版本不符或刷新失败时清除旧结果，查看不产生写入。

| 测试标识 | 验证入口 |
| --- | --- |
| `[review.partial]` | [Playwright 审阅操作](../../tests/e2e/review.spec.ts) |
| `[review.complete]`、`[review.failure]`、`[review.stale]` | [审阅 API 与事务](../../tests/integration/review.test.ts) |
| `[spec.draft]` | [草案和冻结提示](../../tests/e2e/project.spec.ts) |
| `[review.recheck]` | [历史证据与复验](../../tests/integration/review.test.ts) |
| `[review.rebaseline]`、`[review.cycle]`、`[review.retest]`、`[review.retest-restore]`、`[review.report-replay]`、`[review.retest-ui]` | [跨基线失败与补测](../../tests/integration/review.test.ts)、[浏览器核对](../../tests/e2e/retest.spec.ts) |
| `[spec.expected]`、`[spec.paths]`、`[spec.conflict]` | [条件正文、异常、边界和冲突](../../tests/integration/spec-quality.test.ts) |
| `[test.run]`、`[test.run-npm]`、`[test.run-order]`、`[test.run-worktree]`、`[test.run-failure]`、`[test.run-invalid]` | [本机命令与证据采集](../../tests/integration/evidence.test.ts) |
| `[mapping.suggest]`、`[evidence.check]` | [映射建议与采集核对](../../tests/integration/evidence.test.ts) |
| `[assertions.review]` | [按提交采集与字段核对](../../tests/integration/evidence.test.ts)、[Vitest 语法边界](../../tests/integration/vitest-assertions.test.ts)、[unittest 语法边界](../../tests/python/test_check_assertions.py) |
| `[fields.suggest]` | [字段识别与条件归属](../../tests/integration/field-suggestions.test.ts)、[确认、保存与冻结](../../tests/e2e/project.spec.ts) |
| `[fields.compare]` | [覆盖判定](../../tests/integration/field-coverage.test.ts)、[作用域和授权](../../tests/integration/field-coverage-api.test.ts)、[CLI 与 Web 比对](../../tests/e2e/project.spec.ts) |
| `[impact.diff]` | [提交与冻结条件](../../tests/integration/evidence.test.ts)、[路径归属](../../tests/integration/impact.test.ts)、[变异报告](../../tests/integration/mutation-report.test.ts)、[独立运行器](../../tests/python/test_mutate.py) |
| `[impact.preview]` | [Web 只读预览](../../tests/e2e/impact.spec.ts) |
| `[impact.review]` | [报告与源码关联](../../tests/integration/evidence.test.ts)、[变异计划](../../tests/integration/mutation-plan.test.ts)、[计划执行确认](../../tests/python/test_mutate.py) |

## 交付约束

仅采集明确关联的外部测试结果。缺测、跳过、失败、历史版本与尚未选择须能区分。采集记录保留实际测试版本与来源，不能替用户处置失败、复用历史、豁免或验收。未标注的旧条件继续支持手动登记。
