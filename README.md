# SpecMill

SpecMill 让一次开发交付有据可查。打开一张变更单，可以看到采用了哪版规格、测试覆盖了哪个提交、哪些条件仍有缺口，以及谁作出了验收决定。

**当前重点是本机规格驱动开发（SDD）与逐项验收。** 用冻结条件关联测试，从外部报告采集证据，在 Web 预览中定位未满足的条件。团队 Agent 编排暂停扩展，已有试点保留。[SDD 实例](docs/specs/review-gaps.md) · [团队试点使用说明](#团队试点) · [团队版设计](docs/05-团队工作流设计.md) · [同类开源项目对照](docs/06-开源项目对照.md)

## 现在能用它做什么

| 在工作中遇到的问题 | v0.1 的做法 |
| --- | --- |
| 开发过程中，需求文档变了 | 从仓库 Markdown 选择依据，冻结范围和验收条件。后续修订可显式采用 |
| 工具 A 做到一半，要交给工具 B | 保存当前工作区观察、已做事项、失败和下一步；从固定快照生成交接 Markdown，接手时核对实际工作区 |
| 测试全绿，却不清楚验的是哪一版 | 将外部执行记录、证据和附件关联到条件与实现目标。用户核对失败、补测和豁免后逐项或批量确认 |
| 改了文件，哪些测试要重跑，错误值能被发现吗 | [从 Git 差异找需要复核的条件](#从-git-差异找需要复核的条件)，按需对指定字段做变异测试 |
| 想在另一套环境继续 | 导出项目记录和受管理附件，在隔离位置恢复，再绑定另行准备的源码仓库 |

个人工作台面向同一台开发机上的一名开发者，工具共用本机 agent 凭据。团队试点使用独立的具名成员凭据，服务监听回环地址。个人工作台已完成 Codex 到 Pi 的两轮交接，以及默认容量下六组独立导出恢复。第一组由用户在 Web 亲自验收，完成后再核对已验收状态的恢复。[使用记录与验证范围](docs/04-首版使用与验证.md) · [K18](https://github.com/destinyTaoTao/specmill/issues/19)

## 快速开始

交接 Markdown 固定生成时的验收条件、已确认目标提交、未处理失败与证据引用。引用保留实际验证提交、执行记录和条件来源。历史快照沿用当时保存的内容。续做核对会列出原观察与所选工作区的路径、绑定版本和 HEAD；跨 worktree 或重新绑定后的差异只用于对照，要确认原目录中的后续修改，请核对原现场。

支持 Windows x64、Git 和 Node.js `>=24.22.3 <25`。已实测 Windows 11 x64 和 Node.js 24.22.3。在克隆后的仓库根目录执行：

```sh
npm ci
npm run build
npm start
```

打开终端打印的本机地址，使用同一终端的启动口令登录。默认数据目录为 Windows 的 `%LOCALAPPDATA%/SpecMill`。可用 `npm start -- --data-dir <目录> --port <端口>` 指定目录和端口；同一数据目录只允许一个服务实例。

**第一次试用**可以选一个已有 Git 仓库，其中包含一份写明预期行为的 Markdown。先在 Web 中登记项目和工作区，建立变更并冻结一个可测试条件。开始写会话，保存一个写明“接下来要验证什么”的保存点，然后生成交接快照。在另一个终端查看已登记的项目：

```sh
npm run cli -- project list --json
```

## 从规格到验收

在仓库中执行 `npm run verify:sdd` 可复现[最终验收缺口](docs/specs/review-gaps.md)。脚本把必要源码复制到独立临时 Git 仓库，建立样本提交，冻结十三项条件，运行 Vitest 与 Playwright，再用编译后的 CLI 采集两份报告、检查指定字段的断言并核对缺口。最后在独立浏览器会话中比较漏选和选齐的预览，确认没有写入验收决定后清理样本。需要安装依赖及浏览器，请与全套测试分开运行，避免测试端口冲突。

### 在自己的项目中关联测试

1. 在 Web 的验收条件中写入 `[test:review.partial] 漏选时仍能部分确认`。将相应测试标题写成 `[review.partial] 漏选时禁用最终验收`。标识必须位于用例自身标题开头，后接空格或行尾。标识区分大小写，使用 1 至 80 个英文字母、数字、点、下划线或连字符，首字符为字母或数字。每份报告中每个标识只出现一次。
2. 可以将同一份报告中必须同时通过的多个测试写作 `[test:ui.focus,ui.submit]`，最多十个。跨框架的检查请分成不同条件。冻结基线后，带标识的条件需要通过采集产生通过证据。其他条件仍可手工登记。
3. 在已授权的写会话中，运行项目现有测试，输出 Vitest 或 Playwright 的原生 JSON 报告。测试前记录基线、完整提交和 Git 状态，测试后复核版本与干净状态。以下示例使用 PowerShell，变量由调用方提供，`$exitCode` 为测试结束后立即保存的 `$LASTEXITCODE`，`$clean` 为 `true` 或 `false` 的小写字符串。

```powershell
specmill-cli evidence check --change $change --workspace $workspace --baseline $baseline `
  --grant-file $grant --request-id $requestId --report $report `
  --claimed-commit $commit --claimed-clean $clean --exit-status $exitCode
```

`evidence check` 先采集，再读取当前审阅状态，列出本次报告结果、版本是否匹配、未处置失败和每项缺口的处理办法。加 `--json` 可同时获取采集回执和 `summary`。退出 0 表示两步执行成功，即使报告有失败或验收仍有缺口也会返回 0。请分别检查 `collection.outcomes`、`summary.currentPasses`（本次执行匹配当前基线与目标的正式通过条件数）和 `summary.gaps`。命令不会处置失败、生成预览或确认验收。

每份报告用一个新请求编号。若返回 `COLLECTED_REVIEW_UNAVAILABLE`（退出 6），采集已落库，错误中保留执行编号、请求编号和报告摘要。用原授权、原编号和相同输入重试会重新核对，不会重复登记。也可以单独用 `review show --change $change --json` 查看最新状态。仅需采集时用同参数的 `evidence collect`。

源码目录可用 `npm run cli --` 代替已安装的 `specmill-cli`。自定义服务需同时传入 `--server` 和 `--data-dir`。执行与逐项证据在同一事务中保存。单份报告最多 16 MiB，最多 1,000 个带标识的用例。服务保存测试标识、文件名、结果、测试时的版本声明及报告 SHA-256，原始日志与报告由调用方保管。

### 给已有测试生成映射建议

用例没有标识时，先用已有报告生成建议。以下 PowerShell 示例把草稿放在仓库外，JUnit XML 另加 `--python $python`。已有映射可传 `--test-map` 一起核对。

```powershell
$draft = Join-Path ([IO.Path]::GetTempPath()) ("mapping-" + [guid]::NewGuid() + ".json")
specmill-cli evidence suggest --change $change --baseline $baseline --report $report --draft $draft --json
```

默认读取冻结条件和本地报告。要在冻结前准备映射，请把 `--baseline $baseline` 换成 `--draft-version $version`，传入当前已保存的变更版本。两者不能同时指定。先按标准化的完整名称匹配，再尝试标识末段的完整单词。已关联的标识显示为 `linked`，找不到候选为 `missing`，同名、多义或参数化候选为 `ambiguous`，原映射未命中为 `stale`。只有单一建议 `suggested` 才会追加到草稿，原映射保留。无新增时不创建文件，已有文件不会被覆盖。省略 `--draft` 可只看建议。

请打开草稿，核对候选的实际断言，修正失效映射，再给 `evidence compare`、`evidence check` 或 `evidence collect` 显式传入 `--test-map $draft`。Vitest 和 Playwright 的本地标识为 `文件名#标题@摘要`，摘要区分报告中的文件路径、套件和项目。切换目录或项目后如有失效，请重新核对。草稿可能含测试名称，请妥善保管。名称匹配无法判断覆盖是否充分。

### 核对测试是否真的检查了指定字段

新建或编辑草案时，在条件开头写一个 `[test:标识]`。例如 `[test:quote] 引文保留说话人角色和发生时间`。Web 会在“关键字段建议”中列出 `role`、`occurred_at` 和触发建议的原文。可以从 Markdown 规格预览中补充草案没有写到的字段。

1. 在规格预览中选取一行原文。如果有多条条件，选择“摘录对应的验收条件”。带有唯一 `[test:标识]` 的 Markdown 条件行也能按同名标识匹配。摘录会作为规格来源保存，冻结前请检查所选范围。
2. 逐个勾选需要检查的字段，查看加入后的完整条件。修改条件、摘录或对应关系会清空未确认的勾选。未勾选或未点击“确认加入草案”的建议不会写入条件。
3. 点击“确认加入草案”仅修改本页输入。可以继续编辑或删除字段。创建变更或保存草案后，再预览并确认规格基线。原 Markdown 和历史基线保持不变。

建议在浏览器本地生成，依据反引号标出的名称、JSON 键、下划线或小驼峰命名和少量中文短语。推测的字段名可能与实际接口不符。请核对返回值、输入参数和适用条件。手工条件、多用例条件和格式无效的标注不自动补字段。没有建议也可以手写。

#### 在确认字段前比对现有测试

先保存带 `[test:标识]` 的草案，取得该变更和工作区的写会话授权。无需先写 `[assert:]` 或冻结。请在登记的仓库根目录对干净的当前提交运行测试，保留报告和实际退出码。可先运行 `specmill-cli evidence suggest --change $change --draft-version $version --report $report --python $python --draft $draft`，核对映射文件中的具体用例。Vitest 标题已带标识时可以省略 `--test-map`。

```powershell
specmill-cli evidence compare --change $change --workspace $workspace --grant-file $grant `
  --report $report --test-map $draft --claimed-commit $commit --claimed-clean true `
  --exit-status $exitCode --python $python --test-source tests/test_memory.py
```

CLI 列出条件原文中的候选。重新打开项目，在编辑或规格预览中选择摘录，即可看到对应字段的比对结果。已打开的同版本页面可点“刷新覆盖”。按测试标识分别判断，同名字段不跨用例合并。加 `--json` 查看整次测试结果 `passed`、候选 `fields` 和报告摘要。退出 0 表示比对已完成，报告中的用例仍可能失败或跳过。

| 状态 | 如何处理 |
| --- | --- |
| 已覆盖 | 整次运行及该用例均通过，已找到直接断言。按文件和行号核对对象和预期值。 |
| 需补测 | 已定位用例，缺少直接断言，或只发现字段与自身比较、只核对写死的样本。展开“补测建议”后核对预期值来源。 |
| 待核对 | 只检查存在性、非空或真值时，请先核对规格是否还要求具体值。间接写法或定位不确定时，请查看源码。 |
| 未比对 | 缺映射、缺源码、失败、跳过或结果失效。检查提示后重新比对。 |

比对只把测试标识、结果、字段、文件名、行号及版本和摘要等信息暂存在本机服务内存中。每个变更保留最近一次成功提交的整份比对，最多八个变更。单个用例最多列出 128 个字段，超出的字段按待核对处理。比对请求最多 1 MiB。变更版本、工作区绑定或当前提交不符时不展示旧覆盖，服务重启后需重跑。测试时的干净状态、报告对应的提交仍由调用方声明。它不会自动勾选字段、改写草案或登记验收证据。

#### 按建议补测

在关键字段建议、冻结后的审阅或确认预览中展开“补测建议”。按测试标识、文件和行号找到用例。CLI 的 `evidence compare` 和 `evidence check` 也会列出建议。JSON 分别查看 `fields[].suggestion` 和 `summary.assertions[].suggestion`。没有可靠位置或运行未通过时，不根据这次结果生成补测代码。

例如，`expect(hit.start).toBe(hit.start)` 缺少独立预期。若规格要求引文按原文区间还原，可在固定原文里预先标出起点，再用 `expect(hit.start).toEqual(expected_start)` 核对。示例中的实际对象、访问方式和预期变量均需按项目替换。请在自己的仓库补测，提交后重新运行测试，用新报告重新比对。没有自动写回或执行示例的步骤。

| `issue` | 判断依据 |
| --- | --- |
| `self_comparison` | 正向等值比较的两侧指向同一静态访问路径。检查是否把实际值写到了预期一侧。 |
| `fixture_only` | 识别出仅检查固定字面量样本的写法。请改查被测函数的实际结果。 |
| `presence_only` | 只查字段存在或非空，值出错时仍可能通过。 |
| `truthiness_only` | 只查真假，通常不能区分两个同为真的值。 |

这些提醒使用静态规则。动态键、别名、属性读取的副作用和任意业务对象之间的对应关系无法普遍判定。不同对象的同名字段可能是合法比较。另有直接值检查时优先展示该检查。历史报告沿用采集时的结果，重新分析请使用新请求编号。提醒保留在字段核对中，不改变测试报告、验收门禁和人工决定。

#### 冻结后核对已声明的字段

在冻结前把关键字段写在用例标识后，例如 `[test:excerpt] [assert:role,occurred_at] 节选保留说话人角色和发生时间`。每条条件指定一个用例、1–16 个不同的字段名，同一用例最多 32 个字段。只支持由英文字母、数字和下划线组成、非数字开头的名称，最长 64 个字符。没有字段声明的条件沿用原流程。

从测试仓库根目录运行。在上面的采集命令中加上测试源码相对路径。Python 的映射使用完整的 `模块.类.方法`，例如 `tests.test_memory.MemoryTests.test_excerpt` 对应 `tests/test_memory.py`。从测试仓库根目录按模块执行，或用 `discover -s tests -t .` 保留模块前缀。JUnit 用例若还带有 `file`，路径必须与指定源码一致。

```powershell
specmill-cli evidence check --change $change --workspace $workspace --baseline $baseline `
  --grant-file $grant --request-id $requestId --report $report --test-map $draft `
  --claimed-commit $commit --claimed-clean true --exit-status $exitCode `
  --python $python --test-source tests/test_memory.py
```

Vitest JSON 使用 `--typescript $ts --test-source tests/excerpt.test.ts` 替代最后一行，`$ts` 是你信任的 TypeScript 解析器 `lib/typescript.js` 的绝对路径。CLI 会加载该模块，请勿使用未知来源的解析器。支持静态标题的普通 `it`、`test` 和 `describe`，按报告路径、套件和标题定位。Playwright、pytest 和其他 JUnit 方言仍按原方式采集，无对应的字段检查器。

仅在测试时工作区干净且报告对应所声明的提交时使用。`--test-source` 可重复，最多 16 个 Git 普通文件，每个不超过 1 MiB，使用 UTF-8。每个指定文件须能匹配报告中的关联用例。CLI 读取提交中的文件并静态解析，不运行测试源码。新增记录仅含源码文件名、SHA-256、字段结果和可定位行号。没有源码参数时仍可采集。

打开审阅中的变更，先看“验收下一步”。未处置的失败需要单独处理，补测通过后仍需亲自确认。字段提醒独立显示，对应 `summary.assertions`，只看当前基线和目标上最近一条合格通过证据。`missing` 表示未找到直接断言，行号指向用例入口。`unknown` 有 `issue` 时按上表提示，无 `issue` 时表示写法或定位不确定。`unchecked` 表示当前没有可用的检查。`direct` 给出直接断言的行号，请核对比较对象和预期值是否符合规格。同名字段、辅助函数和运行分支都可能影响判断。提示不证明实际执行、业务语义或报告来源，不会改变验收门禁或替用户做决定。

### Python 与 JUnit XML

Python 项目可以直接采集 JUnit XML。CLI 只在传入 `--python` 时用指定解释器的标准库读取报告，按隔离模式禁用项目导入和 site 初始化。测试仍由你在项目环境中运行，服务端无需 Python。已验证 Python 3.11 和 3.14 的 unittest 输出，pytest 验证使用 9.2.0。

例如冻结条件为 `[test:profile.limit] 最新 40 条可见记录按时间倒序`。保留现有测试名称，在项目中维护一份 UTF-8 的 `test-map.json`，建议与测试一起做版本管理。

```json
[
  { "key": "profile.limit", "test": "test_profile.ProfileTest.test_recent" }
]
```

`test` 必须与 XML 的 `classname` 和 `name` 用点连接后的全文一致。没有类名时只填用例名。pytest 可能带上 `tests.` 前缀和参数后缀，请按报告核对。每个标识和完整名称只能映射一次。映射不超过 1 MiB、1,000 项。若 XML 用例名已经以 `[profile.limit]` 开头，可省略映射文件及参数。服务只保存原报告和映射的摘要、已关联标识、文件名与结果。完整映射由调用方保管，确认时仍需核对它是否指向正确的断言。

在目标仓库根目录执行。以下命令假定已全局安装 SpecMill，并使用项目虚拟环境的 Python。请沿用上节的会话、基线、提交及干净状态参数，报告放在仓库外，每次运行用新路径和新请求标识。

```powershell
$python = (Resolve-Path .venv/Scripts/python.exe).Path
$report = Join-Path ([IO.Path]::GetTempPath()) ("tests-" + [guid]::NewGuid() + ".xml")
$runner = Join-Path (npm root -g) "specmill/python/specmill_unittest.py"
& $python -B $runner $report discover -s tests -p "test_*.py"
$exitCode = $LASTEXITCODE
if (-not (Test-Path -LiteralPath $report)) { throw "本轮没有生成报告" }
specmill-cli evidence collect --change $change --workspace $workspace --baseline $baseline `
  --grant-file $grant --request-id $requestId --report $report --python $python `
  --test-map ./test-map.json --claimed-commit $commit --claimed-clean $clean --exit-status $exitCode --json
```

- 从源码使用时，`$runner` 指向 SpecMill 仓库的 `python/specmill_unittest.py`。脚本不覆盖已有报告。失败或错误保留失败结果，子测试按父用例合并，预期失败记为跳过，意外成功记为失败。零用例或中断时不生成可采集报告。
- pytest 项目可将运行测试的一行换成 `& $python -B -m pytest -o xfail_strict=true --junitxml $report`。仍要立即记录退出码。请检查显式非严格 xfail、重试等选项，报告未保留的历史无法还原。
- 支持常见的 `testsuites` 或 `testsuite` 根节点，单套件须提供 `tests`。用例结果按 `failure`、`error`、`skipped` 区分。拒绝 DTD、不支持的状态或属性、同一标识多次出现等含糊报告。套件计数或状态矛盾时查看 `collection.warning`，整轮不产生通过证据。实测 pytest 9.2.0 运行含 `subTest` 的 unittest 时，汇总可能包含子测试而明细只列父项，此时可用随包 unittest 脚本复验。
- 运行集成测试和安装包检查时，可将 `SPECMILL_TEST_PYTHON` 设为解释器绝对路径以启用 Python 相关用例。输出器本身的测试用 `& $python -B -m unittest discover -s tests/python`。

### 从 Git 差异找需要复核的条件

在已登记的仓库根目录，用两个本地提交找出值得重跑的测试。下面用上一个提交作为起点，也可以换成你选定的完整提交号。只比较两棵提交树，不包含暂存区、工作区和未跟踪文件。不会运行测试。

```powershell
$base = git rev-parse HEAD^
specmill-cli evidence impact --change $change --workspace $workspace --base $base `
  --test-map ./test-map.json --impact-map ./impact-map.json
```

两份映射都可省略。使用上节的测试映射时，按 Python 的 `模块.类.方法` 反推文件，Vitest 只在两版文件树中能唯一定位同名文件时推断归属。树清单超过 4 MiB 时跳过 Vitest 文件名推断。要覆盖实现文件或消除歧义，可在 `impact-map.json` 中为每个测试标识列出具体路径。

```json
[{"key":"profile.limit","paths":["src/profiles.py","test_profile.py"]}]
```

- 路径相对仓库根，精确匹配，重命名同时核对新旧路径。每个显式标识只写一次，须出现在本次条件里。每个输入文件最多 1 MiB，最多分析 500 个变动文件。
- 有冻结版就按冻结条件分析，否则用已保存的草案。任一关联测试受影响时，建议重跑同一条件的全部测试。冻结规格文件发生变化时复核所有条件。未归属文件单列，请手工核对间接依赖。未匹配到条件也不能据此跳过 CI。
- 加 `--json` 可读取 `affected`、`rerunKeys`、`unmapped` 和文件明细。默认仅输出到终端。加 `--grant-file $grant` 才发布到变更卡的“影响范围”。刷新时核对变更版本、绑定和 HEAD。预览只在本机服务内存里保留，重启或淘汰后需重新生成。

#### 可选的 Python unittest 字段变异

想检查某个错误值能不能被现有断言发现时，先选择可信的测试和返回字典的同步类方法。下面的 `mutation-plan.json` 表示把 `profiles.Reader.recent` 返回的 `items` 列表中的 `rank` 逐项改值，观察 `test_recent` 是否发现。根字典使用空路径 `[]`。请按实际代码替换样例。

```json
[{"key":"profile.limit","test":"test_profile.ProfileTest.test_recent","target":"profiles:Reader.recent","path":["items","*"],"fields":["rank"]}]
```

确认计划和映射后，在干净的仓库根目录显式执行。报告写到仓库外的新文件。计划和映射可放仓库外或随项目提交。

```powershell
$mutator = Join-Path (npm root -g) "specmill/python/specmill_mutate.py"
$result = Join-Path ([IO.Path]::GetTempPath()) ("mutations-" + [guid]::NewGuid() + ".json")
& $python -I -B $mutator --plan ./mutation-plan.json --report $result
if ($LASTEXITCODE) { throw "未生成变异报告" }
specmill-cli evidence impact --change $change --workspace $workspace --base $base `
  --test-map ./test-map.json --impact-map ./impact-map.json --mutations $result --grant-file $grant
```

运行器从 HEAD 提取普通文件，依次在独立临时副本和 Python 子进程中跑原用例和单字段变异。若改值后出现测试断言失败，还会保留相同的包装与复制步骤、保持原值复跑，排除包装本身引起的失败。支持布尔值、整数和非空字符串。计划上限 128 KiB、64 个变异，每次运行默认超时 30 秒，可用 `--timeout` 指定 1 至 300 秒。仓库最多 50,000 个文件、256 MiB，不支持符号链接和子模块。子进程会导入项目代码，临时副本无法阻止测试访问网络、用户目录或外部服务。只对可信且可独立运行的测试使用。

| 结果 | 该怎么处理 |
| --- | --- |
| 存活 `survived` | 改值后测试仍通过。核对该字段是否属于需求，必要时用独立预期值补测 |
| 无法判断 `inconclusive` | 先处理原测试失败、跳过、超时、异常或未命中等问题 |
| 已检出 `killed` | 这次改值触发了测试断言。核对断言是否对应预期语义，不代表全部分支都正确 |

CLI 仅导入与 HEAD、当前条件和 `--test-map` 中完整用例名相符的 `specmill-mutations-v1` 报告。结果来自外部测试，不能证明来源可信。Web 和 CLI 均不自动执行计划，不改规格、证据、失败处置或验收决定。

### 如何看缺口

创建、编辑草案和冻结预览时可展开“规格自查”。它按中文关键词提示边界、异常和权限场景，并指出没有预期结果、未关联测试或同一测试被多条条件共用等情况。这些建议不会修改条件或新增门禁。已标注但语法无效的关联仍需修正。

切换已确认的目标或基线后，Web 审阅页的“版本复验清单”和 `review show` 的 `rechecks` 按本周期同一条件核对合格的历史证据。可查看实际提交、目标提交、原基线与所需测试。待复验为 `required`，已有当前版本证据为 `current`，用户已明确确认复用为 `reused`。未采纳的 HEAD 变化不会切换目标。没有历史证据的条件请看缺口列表。当前版本有通过证据仍可能有未处理失败或缺少人工决定。

采集按单份报告判断。缺测、跳过、报告整体失败或进程非零退出均不生成通过依据。命中的失败会单独登记，后续补测不会自动处置。测试时工作树不干净或提交无法核对时，通过记录仅作参考。工具负责如实报告执行环境，建议关闭重试，特别是 Vitest 的 JSON 不一定保留重试历史。报告摘要可用于核对文件，不能证明断言充分或执行环境可信。

进入 Web 审阅页默认“仅看缺口”，按已保存的决定筛选条件和版本复验清单。切换到“全部条件”可以核对已通过和已豁免项。切换筛选会保留当前选择、复用理由和预览。即使缺口为零，仍需本人确认最终验收。

`review show` 和确认预览均返回 `gate.canComplete` 与逐项 `gate.gaps`。前者展示已保存的决定，预览还计入用户本次选择。Web 中可从缺口返回相应条件，核对当前或历史证据、处理失败，或只确认选中的部分。预览过期后需要重新核对。最终验收和风险豁免始终由用户明确操作。

## 试用内置 Agent 工作流

试点使用合成订单表，任务是编写“查询指定日期范围内的已付款订单 ID”的 SQL。它只在传入 `--pilot-agent` 时启用。以下为 Windows x64、npm 全局安装 Codex CLI 的示例。先完成上面的构建，并用 `codex login status` 确认本机已登录；本次实测使用 Codex CLI 0.169.0。

```powershell
$pilotAgent = Join-Path (npm root -g) '@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'
$pilotData = Join-Path $env:LOCALAPPDATA 'SpecMill-Pilot'
npm start -- --pilot-agent "$pilotAgent" --data-dir "$pilotData" --port 43128
```

如果使用其他方式安装 Codex，传入对应的原生可执行文件绝对路径。Worker 通过只读、临时的 Codex 会话提交固定样例和返工意见，关闭 shell 和外部工具集成，并忽略用户 CLI 配置。需要可用的模型服务和登录凭据，真实调用消耗相应额度。

1. 在浏览器登录，进入 **团队工作流试点**，创建试运行。核对合成调研来源、业务日期口径和三个验收条件，勾选确认并冻结。冻结说明只留在本机。
2. 等待 Worker 在独立 Git 仓库提交 `orders.sql`。工作台会展示测试所用的完整提交、SQL 及每项检查的预期与实际 ID。
3. 选择 **退回返工**，输入需要修改的具体理由，例如将日期范围改写为两个显式比较。Worker 会获得上一次的 SQL 和这条意见，生成新的提交并复测。两次尝试都保留。
4. 对当前目标核对三项证据，填写验收理由并确认。点击 **下载验收归档（JSON）**，即可带走规格、摘要、SQL、提交标识、断点和全部决定。

试点每次只派发一个 Worker。异常退出或服务重启后，调度器记录旧尝试中断并重新派发，每次运行最多自动重试两次、完成人工审阅的执行轮次最多三轮。试点台账和样例仓库位于指定数据目录的 `pilot/`。单次 JSON 归档供独立查阅；完整保留试点现场需停服备份该目录，v0.1 的项目恢复包仅覆盖原工作台项目。

**2026-11-21 实机演练。** 正常运行、人工退回重做、真实 Worker 被强制终止后重派，三个目标均经用户确认并生成归档。返工将 `BETWEEN` 改为 `>=`、`<=`；中断发生时 Codex 正在执行，旧 Agent 和守护进程均已退出。最终将三个目标分别从 Git 提交读回，在含退款订单的测试数据上核对，实际 ID 均为 `[10,20]`、`[30]`、`[2,5,9]`。身份仍为本机 owner，当前试点只对固定 SQL 样例提供执行能力。[Worker 与样例](src/server/pilot) · [故障恢复测试](tests/integration/pilot-api.test.ts) · [浏览器验收流程](tests/e2e/pilot.spec.ts)

## 团队试点

团队试点沿用上面的 Windows、Node、Git 和 Codex CLI 环境。使用独立数据目录启动，在浏览器中打开 `http://127.0.0.1:43129/?team`。

```powershell
$teamAgent = Join-Path (npm root -g) '@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'
$teamData = Join-Path $env:LOCALAPPDATA 'SpecMill-Team'
npm start -- --team-agent "$teamAgent" --data-dir "$teamData" --port 43129
```

也可以选择 **Pi Coding Agent**。安装 Pi CLI 后，先在当前机器确认 `pi auth check --model deepseek/deepseek-flash` 返回 `ready`。下面使用 npm 全局安装的 Pi 1.5.2 和 DeepSeek Flash，凭据由 Pi 从本机登录配置或服务进程的 `DEEPSEEK_API_KEY` 取得。[Pi CLI 文档](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/cli.md)

```powershell
$piAgent = Join-Path (npm root -g) '@earendil-works/pi-coding-agent/dist/bundle/cli.js'
npm start -- --team-agent "$piAgent" --team-executor pi --team-model deepseek/deepseek-flash --data-dir "$teamData" --port 43129
```

每次启动选择一种执行器，`--team-executor` 默认 `codex`。Worker 禁用模型工具和会话持久化，由 SpecMill 生成提交并复核证据。任务证据记录执行器、协议版本、耗时及 CLI 提供的用量。Pi 还记录实际模型和 CLI 估算费用。

管理员在团队入口创建项目和两个具名成员，分别授予项目开发、审阅权限。签发时显示成员凭据，账本保存凭据摘要。两位成员用各自凭据登录。

### 真实仓库单文件试点

管理员先按上面的命令启动并创建项目，再准备一份仓库授权 JSON。授权文件放在 Git 仓库之外，填写管理员入口中的项目 ID、已批准的仓库绝对路径、完整基线 SHA-1 和目标文件。

```json
{
  "projectId": "实际项目ID",
  "source": "C:/repos/specmill",
  "spec": {
    "kind": "repository-v1",
    "title": "补齐合并复核说明",
    "requirement": "在文末增加合并前复核小节，说明如何在实际集成提交上复跑检查、记录提交 SHA 和结果，保留原有决定。",
    "baseCommit": "9f0cac25f8427d618580b836998f8b46871bd6c8",
    "path": "docs/adr/0006-project-capacity-and-independent-changes.md",
    "checks": [
      { "name": "复核小节", "text": "## 合并前复核", "present": true },
      { "name": "保留独立验收决定", "text": "**Q18：不同变更独立冻结与验收。**", "present": true }
    ]
  }
}
```

停止服务后沿用原数据目录和团队启动参数，添加 `--team-repository "<授权 JSON 的绝对路径>"`。服务为授权文件指定的一个项目显示仓库规格。普通本机 Git 仓库和裸仓库均可作为来源。目标必须是基线提交里的普通 UTF-8 文本文件，单文件上限 4 KiB，审计 Git 包上限 16 MiB。数据目录和临时目录位于来源仓库之外。

1. 实施成员核对规格摘要和基线，冻结并派工。Agent 接收授权目标文件、冻结要求和检查项，返工时同时接收上次候选内容和退回理由。
2. Worker 在独立浅仓库生成候选提交。服务端重建提交，回读目标文件并执行区分大小写的字面检查。试点使用字面检查作为复测，仓库脚本由团队在既有测试环境运行。
3. 审阅成员核对当前版本、提交和差异。填写理由可退回，下一代 Worker 从同一基线重新派工。全部冻结检查通过后，审阅成员仍需核对实际退回项，填写理由并签署。
4. 下载验收归档 JSON。每轮 Git 工件在 `<数据目录>/team/workspaces/<repositoryArtifact>`，目录名记录在归档的 `attempts` 中。签署前服务复核所有已产出工件。完整备份需停服并复制 `team/`，其中包含具名授权、台账和 Git 工件。

```mermaid
flowchart LR
    S["实施成员 · 冻结 Git 基线和规格"] --> W["Worker · 生成单文件提交"]
    W --> V["服务端 · 重建提交、复跑字面检查"]
    V --> R{"独立审阅成员复核"}
    R -->|"具名退回 · 同一基线"| W
    R -->|"签署 · 核验各轮 Git 工件"| A["JSON 归档与独立 Git 工件"]
```

**ADR-0006 自动化演练。** 使用两个测试身份与确定性的 Pi 协议替身，在 SpecMill 自己仓库的固定基线复验五项规格。首轮 `1525f5b0` 通过 4 项，缺少集成提交复测说明，签署被拒绝。具名退回后，第二轮 `801fed09` 通过全部 5 项，签署绑定第二轮版本及提交。两份 Git 工件均从对象独立读回，归档在重启后保持一致。另一次真实 Pi 返工通过五项字面检查，但遗漏退回要求新增的示例，该运行留在待复核。双真人试点仍作为独立验收事项。[仓库 Worker 与工件测试](tests/integration/team-repository.test.ts) · [团队 API 测试](tests/integration/team-api.test.ts) · [浏览器复核流程](tests/e2e/team-repository.spec.ts)

### 并行订单样例

未配置仓库规格的团队项目使用固定订单样例。实施成员冻结并派工，Worker 分别生成日期筛选和付款状态谓词。审阅成员核对集成提交、两个父提交、组合后的 SQL 和三个条件的预期及实际结果，填写理由并签署。

```mermaid
flowchart TD
    E["执行器 · Codex 或 Pi"] -. SQL 谓词 .-> D
    E -. SQL 谓词 .-> P
    S["实施成员确认规格摘要"] --> D["日期 Worker · dates.sql"]
    S --> P["付款状态 Worker · paid.sql"]
    D --> I["双父集成提交 · orders.sql"]
    P --> I
    I --> V["从目标提交回读并测试"]
    V --> R["服务端在干净目录重建提交并复测"]
    R --> A["独立审阅成员验收并归档"]
```

项目角色支持开发、审阅或兼任。兼任者仍须回避本人负责的运行。授权撤销对下一次请求和幂等重试立即生效，失效代次的 Worker 不能推进任务。每个项目最多有 16 个排队或运行中的变更，且最多同时运行 2 个任务。团队按项目轮转派发，`--team-workers` 可设置全局并发 1 至 8，默认 2。集成证据不合格时，运行进入阻断状态，保留失败原因供核对。

**切片 B 实机验证（2026-11-21）。** 两个独立演练账号完成分工与验收，两个原生 Codex 进程重叠运行 5.284 秒。集成提交 `26d4d03c` 的父提交为 `b3ca7517` 和 `21b380ad`。从集成提交回读的 SQL 得到 `[10,20]`、`[30]`、`[2,5,9]`。跨项目读写与下载、撤权后审批、实现人自签和旧代次写回均被拒绝。[授权与恢复测试](tests/integration/team-api.test.ts) · [迟到写回测试](tests/integration/team-ledger.test.ts) · [Git 对象复核测试](tests/integration/team-proof.test.ts)

**切片 C 实机验证（2026-11-21）。** Codex 与 Pi 均通过同一套真实执行器契约，从冻结派工走到集成复测和归档。10 项目、预置 1 万条运行的账本长测中，活跃索引把吞吐从 13.5 提到 693.0 ops/s，领取 p95 从 1.31 秒降到 18.33 ms。回环 HTTP 持续试验中，100 个轮询客户端与 6 个 Worker 在 4 个逻辑处理器、8 GiB 进程树限制下完成 539 个归档。完整数据和复现命令见报告。[共享契约测试](tests/integration/team-executor-contract.test.ts) · [切片 C 验证与性能](docs/07-切片C验证与性能.md)

**第二轮性能复测。** 账本 15 分钟实测平均接近 1,000 ops/s。批量 Git 对象写入和回读让 Worker 集成 p95 从 1.50 秒降到 579 ms，服务端独立重建复测 p95 从 1.51 秒降到 266 ms。30 组对照的提交和验收结果一致。回环 HTTP 使用相同资源上限及负载参数，归档吞吐从 0.573 提到 1.621 个/s，最长首次排队从 46.64 秒降到 16.10 秒。[第二轮性能复测](docs/07-切片C验证与性能.md#第二轮性能复测)

团队入口使用回环地址和同机服务。团队数据及工件应按项目私有数据保管。并行样例已验证将整个 `team/` 复制到干净数据目录并重启后，成员授权和已验收归档仍可读取。

## 架构

### 本机版 · 已实现

```mermaid
flowchart LR
    Web["React 工作台"] --> API["本机 Fastify 服务"]
    CLI["薄 CLI"] --> API
    Repo["Git 工作区与 Markdown"] -->|观察与冻结| API
    API --> DB[("SQLite · 变更、证据、决定")]
    API --> Files["受管理附件"]
    API --> Handoff["固定交接快照 → Markdown"]
    API --> Bundle["项目恢复包"]
```

代码编辑和测试在开发者选择的工具中完成。Web 与 CLI 通过同一服务写记录；正式验收绑定冻结基线和具体提交。写会话保护工作台内的写回，源码由 Git 和开发者管理。[服务入口](src/server/app.ts) · [首版详细设计](docs/02-首版详细设计.md)

### 团队版 · 拟议工作流

```mermaid
flowchart TD
    Research["调研与澄清"] --> Spec["分析 · 人工冻结规格"]
    Spec --> Plan["拆解任务 · 明确条件与依赖"]
    Plan --> Dev["内置引擎派发 Agent 任务"]
    Dev --> Test["集成提交 · 脚本测试与独立评审"]
    Test --> Gate{"验收人逐项核对"}
    Gate -->|退回并记录原因| Dev
    Gate -->|通过或显式豁免| Archive["归档证据、决定与可复用规格"]
```

切片 A 已实现单任务返工。切片 B 已实现固定任务图、按项目授权的并行派工和独立验收。切片 C 增加第二个执行器和实测负载指标。真实仓库试点覆盖单文件的具名退回、重新派发和归档。设计还规划了可配置工作流与跨机 Worker。[设计、取舍及试点](docs/05-团队工作流设计.md)

## 开发与验证

| 命令 | 检查内容 |
| --- | --- |
| `npm test` | 工作区、基线、写会话、审阅、恢复等集成测试 |
| `npm run lint` / `npm run typecheck` | 静态规则与类型检查 |
| `npm run build` | 编译服务、CLI 和 Web |
| `npm run verify:sdd` | 在临时仓库冻结规格、实跑测试、采集报告并核对验收缺口 |
| `npm run test:e2e` | 浏览器流程；需安装 Playwright Chromium 或设置 `SPECMILL_TEST_CHROME` 指向本机 Chrome |
| `npm run verify:package` | 在隔离目录验证打包、安装、启动、CLI 与最小续做流程 |

<details>
<summary>CLI 写授权、审阅预览和请求回执</summary>

构建后可通过 `npm run cli -- project list --json` 查看项目，再使用 `workspace list --project <项目ID>`、`change list --project <项目ID>`、`change show --change <变更ID>`、`checkpoint list --change <变更ID>`、`handoff show --snapshot <快照ID>` 查询交接材料。`handoff create`、`attachment add`、`review preview`、`review disposition-preview`、`run add`、`evidence add`、`evidence collect`、`evidence check`、`target add` 和 `proposal submit` 需要传入当前写会话的 `--grant-file <授权文件>`；附件上传的会话必须属于目标项目，审阅阶段也可以开始或接管写会话。`target add` 不指定工作区时使用授权会话绑定的工作区。CLI 的会话、观察、保存点、回执命令及其当前限制见交接文档。CLI 只访问本机服务；新服务写出的 CLI 凭据绑定其监听端口，数据目录与 `--server` 端口不一致时会在发送请求前拒绝。旧格式凭据仍可读取，但没有端口绑定；请同时更新服务与 CLI。端口绑定不能认证占用该端口的进程。Windows 下凭据及 CLI 的标准输入暂存使用当前 Windows 用户的系统加密。

CLI 生成审阅预览前，可先把 `review show --change <变更ID> --json` 的输出保存为文件，再以 `review preview --change <变更ID> --grant-file <授权文件> --file <选择文件> --review-file <审阅状态文件> --request-id <请求ID>` 提交。服务会核对保存的审阅快照；状态变化时须重新查看并生成预览。`--review-file` 可以省略，但无法获得此跨请求校验；写操作仍需 `--grant-file`。审阅状态文件可能包含工作区路径和证据内容，应按本地工作台数据保护。

`receipt show --request-id <请求标识>` 可查询附件、交接、执行、证据、目标候选、验收建议和审阅操作的通用回执；目标确认返回确认时间，导出返回操作标识及当前状态。导出操作状态只在本机保留，不进入恢复包。这不代替读取当前审阅状态。恢复操作提交后可在工作台查询持久回执；同一请求标识和相同包可安全重放，旧版已完成的恢复没有追溯回执。

</details>

<details>
<summary>容量边界、旧数据兼容与恢复</summary>

旧数据中有多个已确认目标时，无法可靠还原确认先后，工作台要求用户重新生成候选并确认。历史失败处置若未保存目标，仍可查看，但不会解除当前目标下的失败阻塞，须重新处置。写会话保护工作台内的进度和工具记录，不是文件系统锁，不能阻止外部进程直接修改源码。多个本机工具共用服务的 agent 凭据：它不提供工具之间的身份隔离，持有该凭据者仍能读取工作台数据，并可在无活跃会话时按规则申请新会话。

每项目支持 20 MiB 累计容量，计入工作台记录、去重后的附件内容和活跃写会话预留。达到 80% 时预警，超额写入返回 HTTP 413；已保存内容仍可读取和完整导出。单个附件最多 5 MiB。每个项目最多新增 9,998 个不同内容的受管理附件；同一内容去重，历史数据不删除，超限历史项目不能再增加不同附件。恢复兼容最多 65,535 个 ZIP 文件项的历史包，仍受包体 64 MiB、本地项目预算及格式校验限制；旧版本可能无法恢复超过其文件项限制的包。

数据库由 v16 或 v17 升级到 v18 前，服务会在数据目录的 `backups` 下备份升级前数据库；该文件只包含数据库，不包含附件。本版接收包格式 v1、记录结构 v16、v17 或 v18。激活前校验结构、引用、长度、摘要及迁移后的本地项目用量；旧版不能读取 v18 数据库或恢复包。回退需停机并使用升级前的应用及配套数据库／附件备份，升级后产生的新记录不会自动合并到旧备份。

保存点提交结果未知时，浏览器会把未决正文保存在当前标签页的会话存储中（关闭标签页即清除，刷新后仍可恢复），并在站点存储中保留不含正文的请求标识用于核对回执；这些副本**不在工作台数据目录或恢复包中**。确认保存结果后只清理自身请求的记录；同一变更的多个标签页互不覆盖彼此的未决请求。不要把敏感信息放入进度正文，详见交接文档。

服务被强制终止后，确认旧进程已退出，等待单实例锁释放再启动。

</details>

<details>
<summary>本地安装包</summary>

`npm run build && npm pack` 生成 `specmill-<版本>.tgz`，内容仅含编译后的服务（dist-server）、静态页面（dist）、CLI（dist-cli）与 README；不含个人数据库、凭据、附件、测试产物或源码。`npm run verify:package` 输出实际安装的 tgz 的 SHA-256，在隔离目录完成打包内容检查、安装（先严格离线，失败后允许联网并记录结果）、从安装产物启动服务、登录/项目/会话/保存/交接最小闭环与静态页面验证。

安装使用：在目标目录 `npm install <tgz>` 后，`npx specmill --data-dir <目录> --port <端口>` 启动服务（登录口令打印在终端），`npx specmill-cli <命令> --data-dir <目录> --server http://127.0.0.1:<端口>` 调用 CLI。启动前需 Node.js `>=24.22.3 <25` 与 Git；better-sqlite3 为原生模块，安装时可能需要网络下载预编译产物。停止服务直接结束进程（Ctrl+C）；重启后口令与浏览器会话失效、活跃写会话标记中断，数据目录与单实例锁约定与开发运行一致。恢复包仅含工作台记录与受管理附件，不含源码。

</details>

## 项目文档

- [团队工作流设计、现状复盘与验收标准](docs/05-团队工作流设计.md)
- [开源项目的具体做法与取舍](docs/06-开源项目对照.md)
- [首版愿景](docs/01-项目愿景与方案总览.md) · [技术选型](docs/03-首版技术选型.md) · [设计决定](docs/adr)
- [领域词汇表](GLOSSARY.md) · [首版实施计划](docs/superpowers/plans/2026-11-14-v0.1-minimum-loop.md) · [实施交接](docs/agents/2026-11-15-mvp-handoff.md)
