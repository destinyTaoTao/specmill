---
name: "SpecMill"
description: "个人开发续做工作台，以泳道串联规格、开发、测试、审阅与交接。"
colors:
  brand: "#185bc1"
  hover: "#11499f"
  focus: "#3276dd"
  warning: "#995311"
  working: "#275cbc"
  positive: "#0c745b"
  reviewing-dot: "#ac5c10"
  working-dot: "#275fc3"
  draft: "#526780"
  draft-dot: "#637b99"
  accepted-dot: "#14775e"
  lane-selected: "#f1f7ff"
  connector: "#d2e0f0"
  station-border: "#b4c7de"
  record-bg: "#e6efff"
  record-border: "#98b7e5"
  done-bg: "#e1f5ef"
  done-border: "#7cb9a9"
  error: "#99251f"
  error-bg: "#ffedeb"
  ink: "#142d55"
  text: "#213956"
  muted: "#506682"
  ground: "#eff4fa"
  surface: "#fff"
  line: "#d6e1ee"
  control: "#adbed2"
  nav-text: "#d3e1f6"
  nav-line: "#9ed3ff"
typography:
  project-title:
    fontFamily: "Segoe UI Variable Text, Segoe UI, Microsoft YaHei UI, Microsoft YaHei, sans-serif"
    fontSize: "2.35rem"
    fontWeight: 700
    lineHeight: 1.35
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Segoe UI Variable Text, Segoe UI, Microsoft YaHei UI, Microsoft YaHei, sans-serif"
    fontSize: "2.15rem"
    fontWeight: 700
    lineHeight: 1.35
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Segoe UI Variable Text, Segoe UI, Microsoft YaHei UI, Microsoft YaHei, sans-serif"
    fontSize: "1.35rem"
    fontWeight: 700
    lineHeight: 1.35
  station:
    fontFamily: "Segoe UI Variable Text, Segoe UI, Microsoft YaHei UI, Microsoft YaHei, sans-serif"
    fontSize: "0.85rem"
    fontWeight: 500
    lineHeight: 1.58
  body:
    fontFamily: "Segoe UI Variable Text, Segoe UI, Microsoft YaHei UI, Microsoft YaHei, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.58
  label:
    fontFamily: "Segoe UI Variable Text, Segoe UI, Microsoft YaHei UI, Microsoft YaHei, sans-serif"
    fontSize: "0.94rem"
    fontWeight: 600
    lineHeight: 1.58
  metadata:
    fontFamily: "Segoe UI Variable Text, Segoe UI, Microsoft YaHei UI, Microsoft YaHei, sans-serif"
    fontSize: "0.84rem"
    fontWeight: 400
    lineHeight: 1.58
  code:
    fontFamily: "Cascadia Mono, Consolas, monospace"
    fontSize: "0.92em"
    fontWeight: 400
    lineHeight: 1.55
rounded:
  notice: "0.45rem"
  control: "0.5rem"
  surface: "0.8rem"
spacing:
  field-label: "0.35rem"
  icon-label: "0.55rem"
  station-gap: "0.38rem"
  field-gap: "1rem"
  filter-gap: "0.25rem"
  section: "2rem"
components:
  button-primary:
    backgroundColor: "{colors.brand}"
    textColor: "{colors.surface}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "0.55rem 0.95rem"
  button-primary-hover:
    backgroundColor: "{colors.hover}"
  action-link:
    backgroundColor: "{colors.brand}"
    textColor: "{colors.surface}"
    rounded: "{rounded.control}"
    padding: "0.71rem 1.25rem"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "0.55rem 0.95rem"
  project-back:
    textColor: "{colors.muted}"
    backgroundColor: "{colors.surface}"
    padding: "0.6rem"
  button-back:
    textColor: "{colors.muted}"
    padding: "0.35rem 0"
  input-text:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "0.62rem 0.75rem"
    width: "100%"
  project-nav:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.nav-text}"
  project-nav-current:
    textColor: "{colors.surface}"
  workspace-strip:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.surface}"
    padding: "1.25rem 1.5rem"
  phase-filter:
    textColor: "{colors.muted}"
    padding: "0.47rem 0.8rem"
    rounded: "{rounded.control}"
  phase-filter-selected:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.surface}"
  swimlanes:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.surface}"
    width: "100%"
  lane-selected:
    backgroundColor: "{colors.lane-selected}"
  station:
    typography: "{typography.station}"
    textColor: "{colors.muted}"
    padding: "0.68rem 0.15rem"
  station-icon:
    size: "1.95rem"
    backgroundColor: "{colors.surface}"
  station-icon-record:
    backgroundColor: "{colors.record-bg}"
    textColor: "{colors.hover}"
  station-icon-done:
    backgroundColor: "{colors.done-bg}"
    textColor: "{colors.positive}"
  alert:
    backgroundColor: "{colors.error-bg}"
    textColor: "{colors.error}"
    rounded: "{rounded.notice}"
    padding: "0.7rem 0.9rem"
---

# Design System: SpecMill

## v0.2 默认控制台

控制台从项目切换和需求看板开始。侧栏显示当前项目、待处理数、文档和 Agent。看板卡片列出标题、下一步、优先级和参与者。窄屏首选列表。点进一条需求能看到五步进度，同一时间突出当前步骤的主要动作。测试、交付和原项目写入分开操作。高级细节留在代码差异、Markdown 和动态记录。

默认控制台的样式见 `src/web/studio/style.css`、`shell.css` 与 `details.css`。使用白色阅读区、浅灰导航、靛蓝主操作及带文字的阶段图标。支持键盘操作、动态字号下的长路径换行和减少动画。顶部快捷键为 Ctrl+K 搜索、C 新建需求。

以下泳道设计和文件头的设计标记保留给 `/?classic`。

## Overview

**Creative North Star: "地铁导视"**

午夜蓝通栏提供固定的视觉参照。雾蓝底上，白色内容区依靠留白和细线分组。每项变更占一条泳道，五个节点横向连接。顺着一行查看同一变更的记录，沿同一列比较多项变更。

变更名称旁标明阶段、周期和版本。窄屏把行标题移到节点上方，五个入口仍按相同顺序排列。长名称和路径可以换行。

**Key Characteristics:**

- 深色导航与浅色工作区共用左右边界。
- 状态筛选显示数量，行标题显示变更阶段。
- 各节点提供独立入口，状态说明紧跟图标。

## Colors

### Primary

操作蓝用于主按钮、链接和当前泳道的变更标题，悬停时主按钮转深蓝。键盘焦点在浅底上用亮蓝外框，在深色导航内用白框。

### Secondary

阶段文字、圆点和未选筛选项的数量按状态着色。草案与已取消用灰蓝，开发中用钴蓝，审阅中用琥珀色，已验收用绿色。接近容量上限时用琥珀色提示，错误用浅红底配深红字。

**The Status Label Rule.** 用文字说明阶段和记录，去掉颜色后仍能区分状态。

### Neutral

午夜蓝用于通栏和标题，正文用深蓝，周期、版本和次要说明用灰蓝。白色内容区以浅蓝细线分隔，输入框的描边更深。

## Typography

界面使用 Segoe UI 系列，中文回退到微软雅黑系列。项目名和页面标题略收紧字距，变更标题加粗，周期、版本和节点说明以较小字号显示。正文和表单保留较宽的行距，数字使用等宽数字样式。

**The Path Rule.** 工作区概览用等宽字显示路径，绑定版本另用界面字体标注。路径过长时折行，保留原文。

## Layout

- 宽屏内容居中（宽度 90%，上限 84rem）。泳道首列占 26%，其余宽度由五个节点平分。详情与主要编辑区收至 65rem。变更表单从 48rem 起将范围与非目标并排。
- 宽度不超过 74rem 时，节点的补充信息另起一行。到 64rem 时，内容宽度改为 93%。
- 宽度不超过 60rem 时，筛选控件移到下一行，变更标题横跨五列。表头在视觉上隐藏，各节点显示双字简称，保留完整的无障碍名称。
- 宽度不超过 48rem 时，两侧各留 1rem。导航独占第二行，工作区路径和绑定版本排在管理入口下方，项目标题缩至 1.6rem。
- 宽度不超过 37rem 时，筛选控件排成三列，详情导航仅显示文字。

## Elevation & Depth

常态、悬停和选中均无阴影。白底和细边界区分内容层次。当前泳道以浅蓝整行标记。详情中的变更标题、状态、返回入口和流程导航一起吸附到顶部，窗口高度不超过 27rem 时随内容滚动。键盘焦点另加轮廓线（3px，默认外移 3px）。

## Shapes

大块内容与泳道表格共用较大圆角，普通按钮和输入框共用较小圆角。阶段名前放实心圆点，节点用圆形图标框，浅蓝连线（2px）止于首尾节点中心。功能图标使用圆角端点的线描 SVG，跟随文字颜色，尺寸随字号缩放（1.2em）。

## Components

### Buttons

表单提交用蓝底白字。新建变更使用更宽的蓝色链接，定位到表单。次要操作用白底描边按钮。项目名左侧的圆形箭头返回项目列表，详情内的“返回看板”用无底色的图文按钮。禁用控件降低不透明度（58%）。

### Inputs / Fields

标签置于控件上方。输入框占满可用宽度，多行文本框允许纵向调整。失败信息靠近对应操作，以文字说明结果。

### Navigation

通栏中的当前项与悬停项使用白字和浅蓝底线。工作区概览把目录和绑定版本放在同一个链接中，管理入口靠右。

### Change Swimlanes

状态筛选以午夜蓝底白字标记当前选项。“全部”计入已取消项，将其单独折叠。刷新失败时保留上次进度并显示重试提示。

从左到右依次为规格基线、开发续做、测试证据、审阅验收、交接快照。白底表示普通入口，浅蓝表示已有记录，阶段色实底突出当前操作。绿色对勾分别表示规格已冻结或变更已验收。执行、证据和快照跨周期累计，交接可随时生成。

点击行标题聚焦详情，点击节点聚焦对应区块。切换变更保留已打开的编辑内容。“返回看板”将焦点移回该变更的行标题。筛选条件与阶段不符时切回“全部”，必要时展开已取消项。

仅有一项变更时自动打开详情。若该项正在审阅，保留紧凑泳道，隐藏筛选、统计说明和详情流程导航。在窄屏（不超过 37rem）下，这种紧凑泳道还隐藏节点说明和行标题下的阶段、周期与版本。

悬停或键盘聚焦时，节点图标放大至 1.1 倍（150ms，ease-out），边框变蓝。开启减少动态效果后，保留描边并取消缩放和过渡。

## Do's and Don'ts

### Do:

- **Do** 让五个节点与同一变更的行标题保持对应。
- **Do** 为键盘操作保留清晰的焦点轮廓和返回位置。

### Don't:

- **Don't** 用颜色或图标代替阶段名称。
- **Don't** 把执行次数、证据数量或交接快照当成验收通过。
