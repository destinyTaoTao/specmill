# SpecMill

SpecMill 0.10 帮你在本机把一条需求从想法推进到可交付的代码。确认需求后，先[看执行计划](#先看执行计划)，再让 Codex 和 Pi 分工开发、互相评审。也可以随时手动接手。看板显示每条需求的下一步，**待我处理** 集中显示需要你决定的事项。

已经有代码和测试？可以直接[核验已有功能](#接入已有项目)，再沿用交付过的需求。工作台会检查原用例在新提交上是否确实通过。[Java Maven 返修](#java-项目怎么测试和返修)支持识别失败的 JUnit 用例并逐一核对补测。

## 先体验一遍

1. Windows x64 解压整个文件夹，双击 **Open-Workbench.cmd**，保持启动窗口打开。浏览器会自动打开。若登录失败，访问 [本机工作台](http://127.0.0.1:43147/)，使用窗口里的本次口令。
2. 点击 **打开示例项目**。从「测试」列开始，查看差异，运行测试，再发起评审。示例使用独立的本地 Git 仓库，不会改动你的项目或自动调用模型。
3. 创建自己的项目，写下第一条需求。可以先梳理需求，开始开发前再选一个有提交记录的本机 Git 仓库。开发和示例需要本机 Git。Windows 包自带 Node.js。

| 工作阶段 | 你要做的事 | 留下的记录 |
| --- | --- | --- |
| 需求澄清 | 输入目标、范围和验收标准，回答待定问题。可请 Agent 帮忙梳理 | 原始描述、每次确认的需求版本、问答和变更原因 |
| 开发 | 核验已有功能，或预览并确认 1–4 项任务 | Git 起点、每项任务的负责标准、可改文件、依赖和改动 |
| 测试 | 在独立目录核对代码并运行测试，也可手动记录验证过程 | 提交号、测试方式、结果、输出和回归用例 |
| 评审 | 安排 2–4 个角色并行检查所选文件或代码差异，然后互相核对意见 | 每份独立意见、每轮讨论、每人的待修清单和理由 |
| 返修或交付 | 有分歧时补充依据。清单一致且非空时自动回到开发，修改后重新测试和评审。全员同意通过后由你确认 | 修复要求、历次结果、交付清单和可下载的补丁 |

**不会自动改原仓库。** 每条需求从一次 Git 提交开始，未提交的改动留在原处。确认交付后，可下载补丁，或明确选择把改动写回处于原始提交且干净的项目。写回的代码由你自行提交。若项目已前进，先在合适的分支上人工检查补丁。

## 接入已有项目

1. 创建项目时填入本机 Git 目录，核对自动填入的项目名。为已有功能新建一条需求，写清它现在应该满足的标准，确认需求。
2. 在分工页点 **核验已有功能**，选中实现和测试文件，点 **准备测试**。工作台从当前提交准备独立副本，原项目未提交的改动留在原处。即使已有分工建议，也可以在开始开发前切换。
3. 检查提交并运行可信的项目测试。已有用例没有自动关联时，点 **核对已有测试**，按类名或用例名搜索，给每条标准选择相应的通过用例。再发起评审，核对后确认交付。这一步记录已有行为，无需生成或应用补丁。

已有 JUnit 测试带 SpecMill 编号时，如果所有标准和本次通过的带编号用例按序号一一对应，可点 **按编号填入**。编号可能来自别的需求，请逐项核对名称和实际断言，必要时改选，再点 **保存依据**。工作台不会凭旧编号自动认定标准通过。

## 沿用历史需求

在 **新建需求** 中输入标题和描述。本机根据关键词、文件名或编号推荐同一项目的一条相关交付，并显示匹配原因。点 **沿用 S-…** 接受建议，也可从 **沿用已交付需求** 手选，或保持独立创建。已打开原卡片时可直接点 **发起后续变更**。

新卡片保留原范围和标准，默认只填 **新增验收标准**。需要重排、删除或改写时点 **编辑全部标准**。确认前核对保留、新增和移除的条数。要修改尚未交付的需求，在 **需求操作** 中点 **变更需求**，写明原因再确认。

原文保留的标准会沿用上次明确关联的自动化用例，调换顺序也能识别。运行原测试后，工作台核对当前提交的最新结果。用例缺失、跳过、重名或改名时，即使整套测试显示通过，仍需 **补齐回归用例**。可退回开发修复，也可核对测试方式再重跑。改写标准后需要重新关联依据，请检查变更是否符合预期。

上次的通过结果、评审和人工判断只供查阅。手动验证、仅写文字依据或没有可唯一识别的用例时，需要为新提交重新提供依据。用例同名也无法保证断言没有被削弱，交付前请检查实际改动。

后续开发会比对上次交付涉及的文件与原项目最新提交。连续沿用交付时一起核对更早的文件，防止只应用最后一份补丁就漏掉前置改动。本次补丁仍只包含本次差异。明确选择从原项目开始会重设这些核对路径。如果内容不同，可以从上次交付的独立副本继续、明确使用原项目提交，或先在原项目提交后重新检查。从交付副本继续时，写回前要求原项目干净、已提交且整棵文件树与起点一致。

测试失败会留在卡片上。用相同方式重新验证后，点 **核对补测** 对照两次结果。能识别用例名时，原失败用例必须在新结果中逐一通过。跳过、删除或重名无法确认的用例会列出。只识别到汇总数字时，需要自行核对输出。换用其他测试或手动写一条「通过」不会消除失败。若确实不适用或愿意接受风险，请填写依据。只有当前版本有通过结果、最近一次测试通过且失败全部处理后才能评审。

## 先看执行计划

例如，需求里点名 `Owner.java`、`OwnerTests.java` 和 `PetControllerTests.java`，两条新标准分别描述 `Owner` 的查询和 `PetController` 的新增表单。确认需求后，工作台可以直接列出三项任务。先改查询逻辑，两个测试各自读取这份改动后同时开始。

1. **看计划**。明确点名 3–4 个现有实现和测试文件，且新增标准能对应到任务时，工作台在本机拆分，不调用模型。使用同一种语言的 Java、Python、JavaScript 或 TypeScript 文件，同名冲突等情况会留给你处理。没有现成分工时，可选 **生成计划**，让 Agent 读需求、返修意见和最多 600 个文件名，优先提供点名的文件。这一步调用一次模型，不发送文件内容。
2. **看范围**。预览列出执行者、可修改或新建的文件、前后关系和本次开发调用上限。展开说明可核对只读参考和负责的标准。初次分工默认只分配新增标准，有遗漏会提示你。沿用的回归用例仍要在测试时核验。要重做某一条，在 **调整分工** 的 **负责标准** 里展开沿用项。分工本身不能证明需求已满足。
3. **按计划开始**。要改动时，点 **调整分工**，改完可再次预览。仅查看或保存分工不会创建开发目录。开始前若项目提交变了，先核对文件并确认新起点。手动任务的后续调用、合并、测试、评审和写回仍需分别确认。

模型同时引用同一路径的旧文件和上游改动时，计划会等上游交付再读取。建议无效时保留原计划，已有 CLI 回执的调用仍计入用量。

### 连续执行到待交付

在 **预览计划** 中勾选 **连续执行到待交付**，看清测试命令和调用范围后点 **连续执行**。适用于已识别测试方式、已配置 Codex 和 Pi、全部由 Agent 执行的计划。默认仍可只开始开发。

工作台按分工开发，在独立副本合并并运行测试。Maven 有可对照的新增用例时，还会在旧版上运行新测试。测试会执行项目代码和插件，可能下载依赖，请只授权可信项目。依据齐备后，Codex 和 Pi 会收到需求、差异和测试摘要，各自评审再核对。原项目保持不变，交付和写回由你决定。

可以关闭页面，保持本机服务运行。测试方式变化、缺少依据、对照存疑或评审出现分歧时会停下。点击 **停止** 可中断后续工作。已完成的提交、测试和评审记录仍可查看。

服务重启不会自动发起新调用。打开暂停的需求，点 **继续执行**，工作台只补未完成的任务或评审回复。中断的调用可能已经计费。未收集的目录如有改动，需先核对。要更换执行者、调整分工或接手时，点 **分步处理**。

连续执行只为无效回复预留一次自动重试，所有开发和评审任务共用。只在收到回复、格式或修改片段等校验未通过、工作目录仍干净时使用，重启不会重置次数。超时、结果未知、越界写入请求和本地改动均需核对。已收到的 CLI 用量按次计入，包括被拒绝的回复。

### 分步处理返修

有多项任务时，如果 Maven 只有一个新编号的用例断言失败，测试类、标准编号和依赖都能唯一指向一项实现，可用 **只修实现** 填好返修分工。先判断问题出在实现还是测试，再决定是否采用。之前的测试文件只读保留。

如果 Maven 在运行测试前被 Spring Java Format 拦下，点 **退回开发**。工作台会用完整的报错清单核对本轮改过的 Java 文件。保留自动填写的原因，可直接创建手动工作目录。你仍可修改原因或分工，工作台不会自动运行格式化命令。整理后收集改动、合并，再跑完整测试。

## 两个文件怎么分工

工作台优先看需求里点名的实现和测试、上次交付的一对文件，或所选实现旁的同名测试。点 **带入分工** 会填好两个任务，彼此只读参考起点文件。核对路径和执行者后再开始。带入、撤销和编辑都在本机完成，点 **请 Agent 分工** 则会先说明要发送的内容。

两项分工简单且文件仍存在时，测试失败后可选 **只修实现**，新旧版本都通过后可选 **只补测试**。这只起草一项任务，不沿用旧指令或执行许可。需要看对方这轮的新代码时，请用下面的依赖分工。

## 让 Pi 根据 Codex 的实现写测试

1. 把实现文件分给 Codex，把测试文件分给 Pi。同一轮里每个文件只能交给一个任务修改。
2. 在 Pi 那项展开 **参考本轮结果**，勾选需要的实现文件。核对分工、执行者和调用次数，点 **按分工开发**。Pi 会等 Codex 完成，只读使用选中文件的提交版本。其他文件仍以本轮起点为准。想只参考原版时，使用 **任务说明与参考文件**。
3. 如果其中一项需要手动接手，完成后点 **收集改动**。后续任务就绪时点 **继续开发**。单项重试和收集只处理选中的那一项。服务重启后，从 **待我处理** 继续。

每次确认只运行页面列出的任务，每项至多调用一次开发 Agent。只保存分工不会调用模型。调用上限按工作台发起的次数计算，无法限制供应商的实际账单。概览累计已记录的成功调用及其用时，包含并行任务。

返修时可以 **沿用上轮分工**，删掉无需重跑的任务，核对说明后再开始。如果只补测试，删除实现任务后点 **改用起点文件**，让 Pi 参考上轮已合并的实现。每轮返修都要重新确认，不会自动重复调用、执行测试或写回项目。

## 新测试能发现旧问题吗

当一次需求同时改动 Maven 项目标准目录下的 Java 实现和测试，先在新版跑通测试，关联新增标准的用例。评审前点 **用旧版验证**，检查范围，确认信任旧代码和当前测试后再运行。普通开发可以直接发起评审。已通过的多条回归可点 **本轮回归** 展开。

工作台从这条需求最初的 Git 提交另建副本，仅带入各模块 `src/test/java` 下的 Java 文件改动。旧版沿用自己的构建配置与资源，在本机运行一次完整的 `mvn test`，会执行插件并可能下载依赖。这个副本不会写回项目。

- **新版通过、旧版断言失败** 时，检查失败是否符合预期。模块、类、方法都须唯一匹配。判断依据是 Surefire 标明的常见 JUnit 断言类型，仍要评审断言本身。
- **两版都通过** 时，点 **退回开发** 补上能发现旧问题的场景。确认本来就需要两版都通过时，可以说明原因再评审。
- **无法核实** 时，展开详情查看旧版日志。比如测试引用了新版才有的接口，旧版无法编译。编译失败、运行异常、跳过、缺失、重名和无关失败都不能证明修复有效。

对照单独记录，不改变新版测试结果。发起后，同一需求版本的返修或补测需要重新核对。旧版结果和说明可在交接文档查看，模型只收到按标准汇总的数量和状态。起点已出现的同编号 Java 测试可能来自其他工作台，请在 **核对已有测试** 里手动选定。

## 选择测试方式

工作台检查待测 Git 提交，优先提示失败复测和沿用标准要求的命令。根目录的 `pom.xml`、`package.json` 中的 test 脚本、常规 Node 测试文件和可发现的 Python unittest 测试都能提供线索。多个构建入口会参考本轮文件，无法确定时请手选。这里只推荐内置命令，不安装依赖，也不会运行脚本来探测。

首次运行先查看差异并勾选信任。同一需求版本已经运行过，或沿用的标准要求同一自动测试命令时，核对当前提交，点 **信任并运行** 即可。每次只授权当前执行，评审、风险处理、交付和写回仍单独确认。

## Java 项目怎么测试和返修

1. 在测试页核对 **Java · Maven** 后执行。工作台调用本机安装的 Maven 和 JDK 11 以上版本，执行 `mvn test`，可能下载依赖和执行插件。最长 10 分钟，可中途停止。请确保构建产物目录已由项目忽略。
2. 用例失败时点 **返修失败用例**。检查自动填入的方法名，按需补充预期结果。确认退回后分配需要修改的文件。仅在你发起分工或开发时才会发送返修说明，原始日志留在本机。
3. 重新合并、测试，点 **核对补测**。工作台会逐项比对原失败用例所属的模块、类和方法。确认解决后再评审。原用例改名、删除、跳过或重名时，请先核对缺口。确认仅对核对过的代码版本和本次 Maven 结果有效。

**让 JUnit 测试直接关联标准。** 例如在 S-001 第 1 版，用 `@Test void s001v1c2_rejectDuplicateName()` 验证第 2 条标准。方法名前缀见需求文档。若 XML 已使用显示名，也可用下文的方括号编号。普通方法名仍能参加测试和补测，可在 **核对已有测试** 中补充关联依据。

为防止 Maven 运行上次编译的代码，0.6.1 起，工作台发现根项目或子模块已有 `target` 时，会从同一提交新建验证目录。旧目录保留，位置可在 **全部动态** 查看。若将 `target/classes` 或 `target/test-classes` 中的 `.class` 文件提交进 Git，请先移除这些产物并从新提交开始，或手动验证。

工作台在命令中加入本次运行的报告标记，读取各模块 `target/surefire-reports` 下的 Surefire XML 并核对 Maven 汇总。无可核实的通过用例时，即使命令成功也不能直接进入评审。使用自定义目录、静默输出、仅有 Maven Wrapper 或复杂重试报告的项目，可在验证目录执行自己的命令，选择 **手动测试或使用其他命令** 记录结果。

**实测示例**　在 Spring Petclinic 中查找宠物名时忽略两端空白。Pi 先加了 3 个 JUnit 测试，原实现下 80 个通过、3 个失败。Codex 只修改了 `Owner.getPet`，复测 83 个通过。两次均有 4 个依赖 Docker 的测试跳过。评审发现测试没有证明遇到空名字后会继续查找，补上断言并重跑后，两个 Agent 一致通过。浏览器脚本在临时副本中完成交付和写回核对。

**接着迭代**　0.7 在同一项目接入这 3 条标准，随后由 Codex 和 Pi 处理不换行空格、重音字符和表单校验。演练中只改了一个旧测试的方法名，Maven 仍有 84 个通过，工作台提示缺少原用例并暂停评审。恢复用例后继续交付，最后一轮 5 条回归和 3 条新增标准都有本轮依据，Maven 共 88 个通过、4 个跳过。确认和写回只在隔离副本里按测试场景执行。

## 验收标准和测试依据

每条标准都需要本轮集成提交上的通过依据。评审可以提前找问题，交付前必须逐项有依据。点开一条标准可查看关联用例或人工核对说明。

- **匹配用例**。Node 测试名或 Python unittest 方法的文档字符串首行使用标准原文，或以 `02-澄清.md` 中的编号和一个空格开头。例如 `[S-001.V2.C1] 低于门槛收取运费` 关联 S-001 第 2 版第一条标准。只对完整识别、名称明确且已通过的用例自动关联。请继续核对断言是否检查了目标行为。
- **手动验证**。记录实际步骤和结果，选择通过后，勾选确实验证的标准。未勾选的标准仍需要依据。
- **核对已有测试**。已有通过的测试但标题不匹配时，选择报告中的具体用例，或勾选对应标准并写明依据。不能用同次结果中的跳过用例代替通过。相同来源和命令只采用本轮最近一次测试。
- **补充测试**。同一提交上继续验证。已经开始的评审转入历史，补测完重新评审。需要修改代码或用例时选择 **退回开发**，下一轮需重新测试。

## 换一个 Agent 继续

手动开发时点 **复制任务**，只带上这一项分工的目录、允许修改的文件、只读参考和返修要求。测试时点 **复制测试任务**，带上提交、目录、验证入口和缺口。外部评审用对应角色的 **复制评审任务**，独立意见和本轮投票分别收齐后才共享。交接前仍需检查内容是否适合发送。

在 **项目文档 → 当前规格** 查找现在有效的规则，可按关键词、需求编号或文件搜索。首次交付默认沿用需求标题。点 **调整规则** 可改主题、补充已有规则或仅交付，之后再加入规格。后续变更会对照原规则列出移除和新增的标准，核对后才能替代。补充会保留两组规则。只修改草案、退回开发或归档卡片都不会改写已确认的规则。

`PROJECT.md` 汇总当前标准。每组规则对应稳定的 `requirements/S-编号-R轮次.md`，记录生效条件、决定、交付依据和版本变化。旧版本仍可追溯。确认规则不会自动向原仓库写入代码。

分工时根据计划修改的文件提示关联规则，合并后只看实际交付差异。点开 **建议回归**，可以看原验收标准、涉及的文件和测试编号。替代链保留历史文件关联。文件重叠只提示回归范围，不能发现所有跨文件依赖。核对现行规则后再确认交付。选择替代时一次确认即可，其他关联规则同时列出。手动复制的交接内容含相关标准，自动模型调用不会因此额外读取其他需求。

进入 **当前规格** 或点 **重新核对** 时，会读取原仓库的 Git 提交，逐条比对交付文件的内容和模式。**交付文件一致** 只适用于页面标出的提交，不证明合并历史、未提交的改动或业务行为。**有差异** 时展开交付依据可见文件名。项目目录无法读取时仍可查阅规则。生成文档里的核对结果也以标出的提交为准。

在需求页选择 **复制交接**，或把对应的 `NEXT.md` 交给下一位 Agent。项目索引是 `PROJECT.md`，每条需求都有独立文档目录。随进度生成 `01-需求.md`、`02-澄清.md`、`03-开发.md`、`04-测试.md`、`05-评审.md`、`06-变更记录.md` 和 `07-交付.md`。`history/` 保存各次交接快照。请通过 Web 或 CLI 更新进度，直接编辑生成文档会被覆盖。

在 Windows 包目录打开 PowerShell，服务运行时按需求编号查找对应任务。下面以示例需求 S-004 为例。去掉最后一行的注释前，请把进展换成你实际完成的内容。请求结果不确定时原样重试。

```powershell
$board = .\specmill-cli.cmd task list --json | ConvertFrom-Json
$task = $board.issues | Where-Object { $_.number -eq 4 }
.\specmill-cli.cmd task show --id $task.id
# .\specmill-cli.cmd task note --id $task.id --version $task.version --message "已完成接口，请接着补边界测试"
```

外部 Agent 可用「手动接手」进入某个任务的独立目录，只改分配给它的文件。完成后回工作台点 **收集改动**。评审也能手动录入，来源会保留。手动条目由操作人负责，工作台无法核实实际参与者身份。

## 操作没有完成时

- 任务选错了文件，可以 **重新分工**。如果只有一个 Agent 失败，重试该任务即可，其他任务的改动保留。
- 验证目录被改动时，打开 **需求操作 → 新建验证目录**。工作台从同一个提交创建干净的副本，旧目录保留在原处。测试需要的依赖应在新目录单独准备。
- 评审调用中断时只重试未完成的部分，也可改为手动接手。补充讨论依据后，所有评审人再各自判断一次。
- 服务重启不会自动重发模型请求。文档写入失败时，在修好目录权限或磁盘空间后，打开 **Markdown → 重新生成**。

## 模型、执行和数据

- 默认查找本机已安装的 Codex 和 Pi。可在启动前设置 `SPECMILL_CODEX_BIN`（Windows 原生 exe 绝对路径）、`SPECMILL_PI_BIN`（Pi CLI 的 js 入口绝对路径）和 `SPECMILL_PI_MODEL`（供应商/模型）。存在 `DEEPSEEK_API_KEY` 且未指定 Pi 模型时使用 `deepseek/deepseek-flash`。程序可检测不代表已登录或有额度。
- 选择模型会向对应提供方发送本步材料并可能计费。梳理和拆分可包含项目文件名，开发读取所选文件，评审包含需求、测试摘要、返修说明和讨论记录。开发评审发送完整差异，核验已有功能时发送所选文件在该提交中的内容（1–16 个 UTF-8 文本文件，合计最多 128 KiB）。请先检查敏感信息。内置 Agent 通过受限 CLI 返回结构化文本修改。开发输入单个文件上限 96 KiB，集成差异上限 256 KiB。大需求建议拆分。
- 只关联可信项目。运行测试会在本机以你的权限执行项目代码。Node 测试、`npm test` 和 Python unittest 最长运行 3 分钟，`mvn test` 最长 10 分钟。npm、Python、Maven、JDK 和项目依赖需自行准备。自动测试要求退出码为零、无失败且有实际通过的用例。只跳过、仅预期失败或不能识别结果时标为待核实。支持常见的 Node、Vitest、Jest、Mocha 汇总格式和标准 Surefire XML。其他命令和人工体验可在集成目录验证后手动记录。测试输出只保留末尾 16,000 个字符。
- 双击启动使用 `%LOCALAPPDATA%\SpecMill-Studio`，只监听本机。按 Ctrl+C 停止服务。换版本前停服，保留工作台目录和原仓库，恢复时使用原路径。当前版不自动迁移 0.1 记录。旧入口保留在 `/?classic`，须使用对应的数据目录。
- 不要分享启动窗口、含登录参数的链接或整个数据目录。交接给第三方前检查文件、路径和测试日志。

## 从源代码运行

需要 Node.js `>=24.22.3 <25`、npm 和 Git。在仓库外选择一个数据目录。

```powershell
npm ci
npm run build
npm start -- --data-dir "$env:LOCALAPPDATA\SpecMill-Studio" --port 43147 --open
```

开发验证使用 `npm run lint`、`npm test`、`npm run test:e2e` 和 `python -B -m unittest discover -s tests/python`。完整单元和集成测试需要 JDK 11 或更高版本来读取 Surefire 样本。安装包验证使用 `npm run verify:package -- --browser --out-dir <新目录>`。Windows 构建使用 `npm run package:windows -- <已验证的tgz> <SHA-256> <新目录>`，需要本机已缓存生产依赖和原生模块。用 `npm run verify:windows -- <ZIP路径>` 解压校验并在隔离目录检查浏览器、CLI 和测试执行器。需先腾出本机 43147 端口。

在配置好 Codex、Pi 和模型后，设置 `SPECMILL_REAL_REPAIR=1` 并运行 `npm test -- tests/integration/studio-live.test.ts`，可对临时算术项目执行真实的发现缺陷、返修、复测和复审。这条流程会核对两轮评审，验证算术结果，在临时仓库写回和提交，再检查后续变更的起点。

要复验 Java 流程，请在隔离环境准备 [Spring Petclinic 的指定提交](https://github.com/spring-projects/spring-petclinic/tree/3be767b4d6ebde5e331302c546d31a3e6884737c)、JDK 21、Maven 和项目依赖。本例按无 Docker 环境的 4 个跳过用例核对。先执行 `npm run build`，将 `SPECMILL_PETCLINIC` 设为上述仓库的绝对路径，设置 `SPECMILL_REAL_PETCLINIC=1` 后执行 `npm run test:e2e -- tests/e2e/studio-maven-live.spec.ts`。脚本会复制指定提交，向两个模型发送所选公开文件与任务，运行 Maven，并在临时副本内模拟确认交付、写回和提交。模型调用可能计费，意见不一致或评审要求继续修改时不会自动放行。

复验 0.7 的连续迭代时，在上一步设置 `SPECMILL_STUDIO_CAPTURES` 指向仓库外的空目录，保留 `petclinic.patch`。在指定提交的干净副本上检查该补丁，只应用并提交一次，确认仅涉及 `Owner.java` 和 `OwnerTests.java`。将 `SPECMILL_PETCLINIC_BASE` 设为这个本地副本的绝对路径，设置 `SPECMILL_REAL_ITERATIONS=1`，运行 `npm run test:e2e -- tests/e2e/studio-iterations-live.spec.ts`。脚本在隔离仓库中接入已有功能，再验证不换行空白、重音名字和新增/编辑表单。流程包括一次真实测试失败和一次只改旧用例名称的反例，最后检查四次交付、评审结论和写回后的文件树。

复验 0.8 时，把 `SPECMILL_PETCLINIC_07` 指向上轮保留的 Spring Petclinic 干净副本，设置 `SPECMILL_REAL_COMPARISON=1`，运行 `npm run test:e2e -- tests/e2e/studio-comparison-live.spec.ts`。起点需要包含指定上游提交、0.6 的交付和 0.7 的三次迭代。脚本先校验文件范围及内容，再接入 8 条已有标准，演练两个后续需求、两版都通过时的返修、旧版断言失败和最终写回。

复验 0.9 时，将 `SPECMILL_PETCLINIC_08` 指向包含前六次交付的干净副本，设置 `SPECMILL_REAL_ASSISTANCE=1`，运行 `npm run test:e2e -- tests/e2e/studio-assistance-live.spec.ts`。脚本会核对已检查的 0.8 文件树，从 11 条已有标准开始，验证推荐来源、本地分工、失败返修、回归和旧版对照。

复验 0.10 时，将 `SPECMILL_PETCLINIC_09` 指向包含前九次交付的干净副本，设置 `SPECMILL_REAL_PLANNING=1`，运行 `npm run test:e2e -- tests/e2e/studio-planning-live.spec.ts`。脚本从 15 条已有标准开始，核对自动拆分、计划预览和提交依赖，验证宠物名查询、编辑防重与表单校验。

这些迭代测试只适用于已检查的公开样本，会多次调用真实模型并按场景预设执行确认。默认清理临时工作台。若需本机回看，可将 `SPECMILL_ITERATIONS_HOME` 指向仓库外已存在的私人目录，成功后保留生成的副本和 `data` 目录。同时设置 `SPECMILL_TRIAL_DIAGNOSTICS=1` 时，失败的副本也会保留，便于排查。服务停止后可用 `npm start -- --data-dir "<保留目录>\data" --port 43465 --open` 打开，0.8 的对照场景用端口 43486，0.9 用 43509，0.10 用 43520。勿移动生成目录或提交其中的工作台数据。

要验证真实 Web 流程，先运行 `npm run build`，然后仅在本次测试的终端设置 `SPECMILL_REAL_STUDIO_WEB=1`，运行 `npm run test:e2e -- tests/e2e/studio-live.spec.ts`。通过 `SPECMILL_TEST_PACKAGE_DIR` 可以指定已安装的 specmill 模块目录。操作和确认使用临时项目中的预设决定，真实检查都会调用模型并可能计费。常规测试默认跳过。设计边界见 [ADR-0007](docs/adr/0007-project-console-and-parallel-review.md)。

<details>
<summary>旧版 0.1 工作台、规格验收与团队试点（兼容入口 /?classic）</summary>

以下是旧版使用说明和历史范围。新版的项目、需求、评审和交接记录独立存放。

SpecMill 让一次开发交付有据可查。打开一张变更单，可以看到采用了哪版规格、测试覆盖了哪个提交、哪些条件仍有缺口，以及谁作出了验收决定。

**当前重点是本机规格驱动开发（SDD）与逐项验收。** 用冻结条件关联测试，在 CLI 显式运行测试或从已有报告采集证据，在 Web 预览中定位未满足的条件。团队 Agent 编排暂停扩展，已有试点保留。[SDD 实例](docs/specs/review-gaps.md) · [团队试点使用说明](#团队试点) · [团队版设计](docs/05-团队工作流设计.md) · [同类开源项目对照](docs/06-开源项目对照.md)

## 现在能用它做什么

| 在工作中遇到的问题 | v0.1 的做法 |
| --- | --- |
| 开发过程中，需求文档变了 | 从仓库 Markdown 选择依据，冻结范围和验收条件。后续修订可显式采用 |
| 工具 A 做到一半，要交给工具 B | 保存当前工作区观察、已做事项、失败和下一步；从固定快照生成交接 Markdown，接手时核对实际工作区 |
| 测试全绿，却不清楚验的是哪一版 | 将外部执行记录、证据和附件关联到条件与实现目标。用户核对失败、补测和豁免后逐项或批量确认 |
| 改了文件，哪些测试要重跑，错误值能被发现吗 | [从 Git 差异找需要复核的条件](#从-git-差异找需要复核的条件)，按需对指定字段做变异测试 |
| 想在另一套环境继续 | 导出项目记录和受管理附件，在隔离位置恢复，再绑定另行准备的源码仓库 |

个人工作台面向同一台开发机上的一名开发者，工具共用本机 agent 凭据。团队试点使用独立的具名成员凭据，服务监听回环地址。`0.1.0` 采用 Windows x64 本机安装包，发布状态和验收结果见下方记录。此前的 Codex 到 Pi 交接和六组恢复样本有单独记录。第一组的用户验收及其已验收状态恢复由 [#19](https://github.com/destinyTaoTao/specmill/issues/19) 跟踪。[使用记录与验证范围](docs/04-首版使用与验证.md)

## 快速开始

交接 Markdown 固定生成时的验收条件、已确认目标提交、未处理失败与证据引用。引用保留实际验证提交、执行记录和条件来源。历史快照沿用当时保存的内容。续做核对会列出原观察与所选工作区的路径、绑定版本和 HEAD；跨 worktree 或重新绑定后的差异只用于对照，要确认原目录中的后续修改，请核对原现场。

支持 Windows x64、Git 和 Node.js `>=24.22.3 <25`。已实测 Windows 11 x64 和 Node.js 24.22.3。拿到本地 tgz 后，可在一个空目录用 PowerShell 安装试用。以下示例会单独存放试用数据。安装依赖可能需要联网。

```powershell
npm install --no-save --no-audit --no-fund .\specmill-0.1.0.tgz
$env:Path = "$PWD\node_modules\.bin;$env:Path"
$data = Join-Path $env:LOCALAPPDATA 'SpecMill-Trials\0.1.0'
specmill --data-dir $data --port 43139
```

保持服务窗口打开，访问 http://127.0.0.1:43139，输入服务窗口显示的本次登录口令。停止时在该窗口按 Ctrl+C。下次启动沿用相同数据目录即可继续工作，登录口令会更新。

在另一个 PowerShell 终端进入同一安装目录，配置 CLI 并核对连接。执行外部测试前切换到已登记的 Git 工作区根目录。后续示例中的 `specmill-cli` 默认连接 43127，试用时请在每条命令的选项中加 `--data-dir $data --server $server`。这些选项要写在测试程序的分隔符 `--` 前。

```powershell
$env:Path = "$PWD\node_modules\.bin;$env:Path"
$data = Join-Path $env:LOCALAPPDATA 'SpecMill-Trials\0.1.0'
$server = 'http://127.0.0.1:43139'
specmill-cli project list --data-dir $data --server $server --json
```

从源码启动时，在克隆后的仓库根目录执行以下命令。

```sh
npm ci
npm run build
npm start
```

打开终端打印的本机地址，使用同一终端的启动口令登录。默认数据目录为 Windows 的 `%LOCALAPPDATA%/SpecMill`。可用 `npm start -- --data-dir <目录> --port <端口>` 指定目录和端口；同一数据目录只允许一个服务实例。同一浏览器可同时登录不同端口的本机工作台。整页重新加载后需再次登录。默认端口保留原会话 Cookie 名称，其他端口使用带端口号的名称。自定义客户端请按响应中的 `Set-Cookie` 保存会话。

打开项目后，先核对工作区路径和绑定版本。点路径可以查看目录变化或调整绑定。恢复包中的路径仅供参考，标有“需要重新绑定”的目录要先重新绑定，才能用于观察和续做。下方的开发流程图每行对应一项变更，可按状态筛选，已取消的变更默认折叠。

点变更标题打开详情，也可以直接点泳道上的节点。**规格基线**用于核对并冻结条件，**开发续做**用于管理写会话和保存点，**测试证据**列出影响分析、执行记录和证据，**审阅验收**用于提交建议或核对冻结版本。**交接快照**可以随时生成，不要求先验收。点击节点只会定位，写入和确认都要单独操作。

执行、证据和快照的数量按全部周期累计。判断当前提交能否验收，请查看审阅中的有效证据与缺口。CLI 写入后点“刷新进度”更新泳道和当前变更，切回其他已打开的变更时再读取其详情。点“返回看板”回到原变更。同一项目内切换泳道会保留未保存的编辑内容，离开项目或重新加载网页前请先保存。只有一项变更时会自动展开详情。

“草案已更新”表示有新的草案修订，保存点、影响分析和验收仍沿用冻结基线。跨页面更换实现目标后，提交豁免或预览失败处置前须重新核对。验收预览和确认会检查已绑定仓库中是否仍有冻结提交，当前 HEAD 可以不同。已验收的变更会标明本周期豁免数，重新打开时须确认沿用基线。

有保存点的泳道可以展开**上次进度**，查看下一步、已完成事项、未验证项、失败和阻塞。按 Esc 收起并回到原入口。若已进入新周期或规格有变化，先点“核对规格”查看当前依据。

点**核对当前文件**后才会读取工作区。比对基准是保存点引用的那次观察，观察时间可能早于保存时间。发现差异时请先核对来源，未发现差异也可能仍有未提交的修改。变更版本、保存点或原工作区绑定发生变化时，需要刷新进度后再核对。要对照其他目录，可以在“交接与续做”中手动选择工作区。

**第一次试用**可以选一个已有 Git 仓库，其中包含一份写明预期行为的 Markdown。先在 Web 中登记项目和工作区，建立变更并冻结一个可测试条件。开始写会话，保存一个写明“接下来要验证什么”的保存点，然后生成交接快照。在另一个终端查看已登记的项目：

```sh
npm run cli -- project list --json
```

## 从规格到验收

在仓库中执行 `npm run verify:sdd` 可复现[最终验收缺口](docs/specs/review-gaps.md)。脚本把必要源码复制到独立临时 Git 仓库，建立样本提交，冻结 20 项条件，用编译后的 CLI 运行 Vitest，单独运行 Playwright 并导入报告，核对指定字段的断言和验收缺口。最后在独立浏览器会话中比较漏选和选齐的预览，确认没有写入验收决定后清理样本。需要安装依赖及浏览器，请与全套测试分开运行，避免测试端口冲突。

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

### 在本机运行并采集测试

`test run` 用于自己信任的本地项目和命令。请在登记的 Git 工作区根目录执行。先在 Web 核对并冻结带 `[test:...]` 的条件，通过 CLI 申请写会话。已有授权文件时可沿用当前授权。以下命令以默认服务为例，变量来自 `change show` 和 `workspace list`，授权文件放在仓库外。

```powershell
$grant = Join-Path $env:TEMP ("specmill-" + [guid]::NewGuid() + ".grant")
specmill-cli session start --change $change --version $version --workspace $workspace --binding-version $bindingVersion --tool local --grant-file $grant --request-id ([guid]::NewGuid())
$requestId = [guid]::NewGuid()
specmill-cli test run --change $change --grant-file $grant --request-id $requestId --baseline $baseline --json -- node node_modules/vitest/vitest.mjs run --retry=0 --reporter=json '--outputFile={report}'
```

- `--workspace` 与 `--baseline` 可以省略，默认使用当前写会话绑定的工作区和当前冻结基线。提供这两项可防止误用另一工作区或新基线。缺少基线、授权过期、没有可关联测试或工作区未提交干净时不启动测试。
- 测试程序只由终端上的显式命令启动。服务和 Web 不接受待运行命令。测试会以当前用户身份运行，可读写本机文件，使用前请核对项目脚本和依赖。SpecMill 不会为测试提交或还原工作区。把测试产物输出到仓库外或项目已忽略的目录。
- 每次生成一个新的临时报告路径。参数里的 `{report}` 会替换为这个路径，测试也可从 `SPECMILL_REPORT` 读取。Playwright 用 `-- node node_modules/@playwright/test/cli.js test --reporter=json`，CLI 设置 `PLAYWRIGHT_JSON_OUTPUT_FILE`。JUnit XML 需在分隔符前加 `--python $python`，例如配合 `--test-map $map -- $python -I -B $runner '{report}' test_example`。可与 `--test-source` 及 `--typescript` 一起核对断言。
- CLI 核对运行前后同一写会话、干净工作区、完整 HEAD 和基线。命令超时（默认 10 分钟，`--timeout-ms` 最多 3600000）、执行中断、缺少报告或运行后提交变化时不写入通过证据。服务保存命令参数数组的 SHA-256、程序类别、平台、CLI 的 Node 版本、耗时、报告摘要和两次观察。原命令和进程日志不随采集保存。临时报告在采集后删除，如需保留原件请用 `evidence check` 导入自有报告。
- 退出 0 表示测试和采集成功，仍需查看缺测、跳过及验收缺口。测试或套件失败且已采集返回 1。其他错误按参数、版本冲突、授权、报告和服务分别返回 2 至 6。结果不明时用 `specmill-cli receipt show --request-id $requestId` 查执行回执。已有启动记录的编号不会再次执行，明确重跑时换新编号。未传请求编号时 CLI 自动生成，失败输出含 `testRequestId`。
- 运行前后的观察不能排除中途修改又还原、忽略文件、缓存或自制报告。始终需要人工判断命令、环境与断言是否合适。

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

打开审阅中的变更，先看“验收下一步”。未处置的失败需要单独处理，补测通过后仍需亲自确认。概览和 `summary.assertions` 查看当前周期、基线和目标上最近登记的合格通过证据。条件明细、确认预览和已确认决定按所选或实际引用的证据显示字段核对，见 `criteria[].evidence[].assertions`。旧基线的字段声明可能不同，显示为未检查。`missing` 表示未找到直接断言，行号指向用例入口。`unknown` 有 `issue` 时按上表提示，无 `issue` 时表示写法或定位不确定。`unchecked` 表示当前没有可用的检查。`direct` 给出直接断言的行号，请核对比较对象和预期值是否符合规格。同名字段、辅助函数和运行分支都可能影响判断。提示不证明实际执行、业务语义或报告来源，不会改变验收门禁或替用户做决定。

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

#### 一次审查改动、字段缺口和变异结果

在 `evidence impact` 的 `--test-map` 后加 `--python $python` 或 `--typescript $typescript` 即可建议源码关联。请指定可信的 Python 解释器或 TypeScript 编译器模块的绝对路径。CLI 从目标提交读取源码做静态分析，列出候选文件、对应条件、用例行号和调用或引用的符号。无需先手写 `--impact-map`。

- Python 支持仓库根或 `src/` 下能唯一定位的模块。Vitest 使用唯一文件名、静态用例标题和相对导入的直接调用。提供报告时还会核对完整用例 ID 和所属测试组，避免把同名用例关联到错误实现。准备样本的代码也可能被列入，动态调用和间接依赖仍需人工核对。
- 查看每条建议的 `functionImpact`。CLI 将 Git 改动行与函数定义区间比对，`hit` 显示目标版本或起始版本的命中行，纯删除可定位到旧版。`miss` 表示改动在该函数之外，仍可能影响调用结果。`unknown` 表示定位有歧义、超限或缺少可比较的定义。每组标识和文件保留一条建议，优先显示命中的函数。这些结果无法证明测试实际经过该行。
- `suggestions` 和额外候选测试 `candidateKeys` 只供核对，不改变 `affected`、`rerunKeys` 或 `unmapped`。Web 默认不勾选任何关联。下载所选项后，可作为新的 `--impact-map` 使用。有旧映射时请按标识合并路径，下载文件只含所选项。
- 源码建议仅解析有对应语言的实现文件改动、且仍需补充关联的测试，最多分析 16 个测试文件，每个 1 MiB，Git 文件树清单上限 4 MiB，最多 256 条建议。函数定位最多检查 16 个实现文件，每个版本的文件上限 1 MiB。字段比对最多 1,000 项。

要同时检查断言，加入报告和测试时记录的 `$commit`、`$clean`、`$exitCode`。测试时须为干净工作区，报告对应的提交须等于当前 HEAD。下面的示例将计划另存到仓库外的新文件，省略 `--mutation-plan` 时仍可在 Web 查看和下载。

```powershell
$plan = Join-Path ([IO.Path]::GetTempPath()) ("plan-" + [guid]::NewGuid() + ".json")
$reviewArgs = @("evidence", "impact", "--change", $change, "--workspace", $workspace,
  "--base", $base, "--test-map", "./test-map.json", "--python", $python,
  "--report", $report, "--claimed-commit", $commit,
  "--claimed-clean", $clean, "--exit-status", $exitCode, "--grant-file", $grant)
specmill-cli @reviewArgs --mutation-plan $plan
```

仅 `evidence impact` 在同时提供 `--test-map` 和 `--report` 时支持省略 `--test-source`。CLI 只为当前条件、映射、报告都匹配的用例从目标提交定位测试文件，在 `inferredTestSources` 中列出所用路径。文件重名、路径冲突或无法定位时请显式指定 `--test-source`。显式指定后不会自动追加文件。用例标题已带标识且只需字段比对时，可以提供 `--test-source` 并省略 `--test-map`。

在变更卡展开“影响范围 · 字段与变异审查”。`fields` 同时列出 `[assert:]` 已声明的字段和条件原文中尚未确认的候选。没有字段描述的短条件可能没有任何建议。未通过、跳过或缺少对应源码的用例会标明未比对。审查范围覆盖本次条件中的字段，包含文件尚未归属的条件。Vitest 报告使用 `--typescript` 替换 `--python`，去掉 `--mutation-plan`。

Python unittest 用例有显式测试映射且整轮通过时，自动为需补测或待核对的字段推导同步类方法和返回路径。优先采用字段的实际读取位置。已读字段的路径不明确或断言信息不完整时，跳过该字段并提示人工指定。仅对确实缺测的字段推断路径。存在多个候选路径时，只有同一条件中其他字段能指向唯一位置才建议该路径。每次最多核对 16 个实现模块并规划 64 个变异。路径不明或超限的项见 `mutationPlan.skipped`。没有可生成项时不写文件。计划中的路径仍可能不命中数据。

**先打开计划核对完整提交、用例、目标方法和字段。** 生成计划不会执行测试。仅在信任项目及测试、确认允许其副作用后，另行运行以下命令。`$commit` 必须是刚才审阅的完整提交号。确认值与计划或当前 HEAD 不符时，运行器会拒绝执行。

```powershell
$mutator = Join-Path (npm root -g) "specmill/python/specmill_mutate.py"
$result = Join-Path ([IO.Path]::GetTempPath()) ("mutations-" + [guid]::NewGuid() + ".json")
& $python -I -B $mutator --plan $plan --confirm-commit $commit --report $result
if ($LASTEXITCODE) { throw "未生成变异报告" }
specmill-cli @reviewArgs --mutations $result
```

每次发布替换整个预览，不拼接旧报告或草案编辑器的 `evidence compare` 结果。请保留原报告参数再导入变异结果。手写计划可能针对不同路径，应核对实际报告中的方法及路径。页面下载前会重新核对预览，已下载的文件不会跟随工作台自动更新。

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

创建、编辑草案和冻结预览时可展开“规格自查”。CLI 运行 `specmill-cli spec check --change $change --json` 检查已保存的草案，加 `--draft-version $version` 可防止读到新版本，改用 `--baseline $baseline` 可核对当前冻结基线。两者互斥。提示包含对应条件号和可尝试的测试场景，按操作、限额和中文关键词识别缺口。只有标签、笼统的结果、重复正文、字段语法有误和多项共用测试都会提示。相同措辞下的相反授权或不同限额会列出关联的条件号，不推断同义词或换算单位。自查不修改规格，不增加验收门禁，语法无效的显式声明仍要修正。

重新预览规格时，内容完全一致且在新旧两版都唯一的条件会预填历史关联。请核对新建、保留、修改、移除及重新关联的条件和受影响的证据。证据数量变化后需重新预览。同周期保留同一条件 ID 时，即使重新冻结，未处置的失败仍会阻塞验收。移除条件仅保留历史，重新关联时再次核对。处置和豁免只对当时的基线和目标生效。

切换已确认的目标或基线后，Web 审阅页的“版本复验清单”和 `review show` 的 `rechecks` 按同一条件核对合格的历史证据。可查看实际提交、目标提交、原基线、历史周期与所需测试。待复验为 `required`，已有当前版本证据为 `current`，用户已明确确认复用为 `reused`。未采纳的 HEAD 变化不会切换目标。没有历史证据的条件请看缺口列表。当前版本有通过证据仍可能有未处理失败或缺少人工决定。 重新打开后，即使提交和基线相同，也需说明复用上一周期证据的理由，不能把旧执行挂成本周期的新验证。

补测须在失败登记后开始，针对当前基线和已确认的提交。CLI 本机运行以开始前的观察为准，外部报告和手工执行以登记时已知的失败为准。反复导入相同摘要的旧报告、换请求编号或重新引用旧执行都不会扩大其可处置的失败范围。新旧报告内容完全相同时，可用 `test run` 显式重新执行。旧记录若缺少可核对的顺序，仍保留历史，需要重新运行才能用作新的补测。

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

也可以选择 **Pi Coding Agent**。安装 Pi CLI 后，先在当前机器确认 `pi auth check --model deepseek/deepseek-flash` 返回 `ready`。下面使用 npm 全局安装的 Pi 1.8.0 和 DeepSeek Flash，凭据由 Pi 从本机登录配置或服务进程的 `DEEPSEEK_API_KEY` 取得。[Pi CLI 文档](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/cli.md)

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
| `npm run verify:package` | 先重新构建，再在隔离目录验证打包、安装、启动、CLI 与最小续做流程 |
| `npm run verify:package -- --browser --out-dir <空目录>` | 从同一份安装包运行完整浏览器测试，全部通过后才保留 tgz |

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

`npm run build && npm pack` 生成 `specmill-<版本>.tgz`，内含编译后的服务（dist-server）、静态页面和前端依赖的许可文本（`dist/THIRD-PARTY-NOTICES.md`）、CLI（dist-cli）、`java/Surefire.java`、Python 标准库脚本、package.json 与 README。不含个人数据库、凭据、附件、测试产物或工作台 TypeScript 源码。`npm run verify:package` 输出实际安装的 tgz 的 SHA-256，在隔离目录完成打包内容检查、安装（先严格离线，失败后允许联网并记录结果）、从安装产物启动服务、登录/项目/会话/保存/交接最小闭环与静态页面验证。需要保留验证过的原文件时执行 `npm run verify:package -- --out-dir <目录>`。只在成功后写入，不覆盖同名文件。设置 `SPECMILL_TEST_PYTHON` 为本机 Python 的绝对路径，可以一并检验安装包中的 Python 采集、字段核对和变异测试。

在源码目录执行 `--browser` 检查前，请准备 Playwright Chromium 或把 `SPECMILL_TEST_CHROME` 指向已安装的 Chrome。该检查使用刚安装的服务、CLI 和静态页面，测试工具来自开发依赖。默认不调用模型。需要实际运行 Codex 和 Pi 时请参阅[真实执行器和交接复验](docs/04-首版使用与验证.md)，这会发送合成任务并消耗模型额度。

从 Web 下载恢复包后，可在已构建的源码目录执行下面的独立检查。它会在临时工作台中恢复并重新绑定指定仓库，核对冻结提交、验收决定、失败处置、附件和交接内容。源码需另行准备。

```powershell
node scripts/verify-review-restore.mjs $archive $change $commit $repo
```

默认要求已经完成验收，且每项都有当前基线和目标上的直接通过证据。涉及历史复用或豁免时需要人工复核。对尚在审阅、目标已确认且没有阻塞失败的样本，可加 `--preflight` 检查验收预览。该模式不会确认任何决定。

安装使用：在目标目录 `npm install <tgz>` 后，`npx specmill --data-dir <目录> --port <端口>` 启动服务（登录口令打印在终端），`npx specmill-cli <命令> --data-dir <目录> --server http://127.0.0.1:<端口>` 调用 CLI。启动前需 Node.js `>=24.22.3 <25` 与 Git；better-sqlite3 为原生模块，安装时可能需要网络下载预编译产物。停止服务直接结束进程（Ctrl+C）；重启后口令与浏览器会话失效、活跃写会话标记中断，数据目录与单实例锁约定与开发运行一致。恢复包仅含工作台记录与受管理附件，不含源码。

</details>

</details>

## 项目文档

- [团队工作流设计、现状复盘与验收标准](docs/05-团队工作流设计.md)
- [开源项目的具体做法与取舍](docs/06-开源项目对照.md)
- [首版愿景](docs/01-项目愿景与方案总览.md) · [技术选型](docs/03-首版技术选型.md) · [设计决定](docs/adr)
- [领域词汇表](GLOSSARY.md) · [首版实施计划](docs/superpowers/plans/2026-11-14-v0.1-minimum-loop.md) · [实施交接](docs/agents/2026-11-15-mvp-handoff.md)
