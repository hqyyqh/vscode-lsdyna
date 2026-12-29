# DynaSense (LS-DYNA Studio)

<div align="center">
  <img src="images/extension-icon.png" width="120" height="120" alt="DynaSense 图标">
  <h3>专为 LS-DYNA 仿真工程师打造的 VS Code 关键字文件增强工具</h3>
  <p>LS-DYNA (.k) 关键字文件辅助编辑，官方手册与参数说明快捷查询。</p>

[![VS Code Marketplace](https://img.shields.io/badge/VS%20Code%20Marketplace-Available-blue?logo=visual-studio-code)](https://marketplace.visualstudio.com/items?itemName=hqyyqh.dynasense)
[![Open VSX](https://img.shields.io/open-vsx/dt/hqyyqh/dynasense?label=Open%20VSX&logo=eclipse-ide)](https://open-vsx.org/extension/hqyyqh/dynasense)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPLv3-blue.svg)](https://opensource.org/licenses/GPL-3.0)

</div>

[English Version](README.md) | [中文说明](README_zh.md) | [产品介绍](https://pencilq.com/dynasense/)

---

![DynaSense 概览：项目工具、编辑区字段提示、关键字管理器与手册](./images/overview-zh-cn.png)

## 快速上手

### 3 步开始使用

1. **安装插件**：在 VS Code 插件市场搜索 DynaSense 并安装。
2. **打开模型文件**。支持 .k、.key、.dyna、.asc、.dyn、.dynain 和无扩展名的 dynain 文件。可在“文件与图标”中关联其他文件类型或切换图标风格。默认图标基于 Seti，已手动选择的文件图标主题保持不变。
3. **开始高效编辑**：
   - 输入 `*` 快速补全关键字及其卡片格式；
   - 鼠标悬停在字段上直接查看参数释义；
   - 在侧边栏的 **LS-DYNA 项目工具** 中一键扫描模型层级。

![在编辑器中查看字段说明](./images/field-help-zh-cn.png)
### 常用快捷键速查

| 快捷键 | 功能 | 说明 |
| :--- | :--- | :--- |
| Tab / Shift+Tab | 字段跳格 | 像 Excel 一样在卡片字段间快速切换 |
| Delete / Backspace | 防串位清空 | 清空已选中的受支持字段并补齐空格，保持后续字段位置 |
| `$` 或 `$#` | 生成注释头 | 一键补全卡片的字段名注释头 |
| Ctrl + / | 切换行注释 | 快速为当前行添加或去除 LS-DYNA 的 `$` 注释符 |
| Ctrl + Alt + Up/Down | 跳转关键字 | 快速跳到上一个 / 下一个关键字 |
| F2 | 重命名参数 | 重命名当前文件或整个工程中的参数（跨文件时先预览确认；含 50 MiB 以上大文件时直接保存并支持撤销）。 |

在引用文件树中扫描主文件后，可在支持的数值字段中输入 `&` 补全参数。支持“转到定义”、“查看定义”和“查找引用”在已扫描的引用文件树中导航参数。

---

## 核心功能特色

### 1. 定宽卡片编辑：按字段跳转与清空

编辑定宽关键字文件时，插入或删除字符可能改变后续字段的位置，导致数值被读入错误字段。

DynaSense 为 LS-DYNA 标准卡片提供了专用的定宽保护机制：
- **智能跳格**：按 Tab 键在数据行的各个字段之间跳转，输入覆盖经 Tab 选中的字段；输入 `*` 或 `$` 保留普通编辑行为。
- **防串位保护**：按 Delete 或 Backspace 清空已选中字段时会自动填充空格，后续字段稳固保持在原本的列宽内。
- **关键字卡片管理器**：悬停点击即可打开卡片编辑面板，直观修改字段并实时对比改动前后差异，确认无误再写入文件。

![关键字管理器：查看材料卡片字段](./images/keyword-manager-review-zh-cn.png)

### 2. 悬停即看中文手册与载荷曲线：无需切屏翻查几千页 PDF

- **随手查手册**：鼠标悬停在受支持的关键字或参数字段上，立即显示中文说明与物理含义，调参再也不用去几千页的官方 PDF 里翻找。
- **载荷曲线直观预览**：鼠标悬停在 `*DEFINE_CURVE` 对应的曲线 ID 字段上，直接在编辑器中绘制出曲线图及受支持的表格预览，曲线趋势一目了然。
- **分栏对照阅读官方手册**：支持在关键字文件旁直接并排打开本地手册阅读器，边改模型边对照官方文档。

### 3. 整车 Include 树状导航

整车或复杂子系统模型往往由数十个甚至上百个 `*INCLUDE` 子文件组成：
- **层级一目了然**：打开主文件后一键扫描，侧边栏生成已识别的树状引用结构，双击即可快速定位并打开目标子文件。
- **跨文件参数与路径解析**：自动识别 `*INCLUDE_PATH`，支持参数在主文件和子文件之间的继承关系分析。

![已找到与未找到的引用文件路径](./images/include-status-zh-cn.png)

---

## 本地手册配置

完整的官方手册支持在本地离线查看：

| 手册包 | 下载地址 |
| :--- | :--- |
| **双语版** | [下载 lsdyna-manual-pack-bilingual.zip](https://github.com/hqyyqh/vscode-lsdyna/releases/download/2.0.7.3/lsdyna-manual-pack-bilingual.zip) |
| **英文版** | [下载 lsdyna-manual-pack-en.zip](https://github.com/hqyyqh/vscode-lsdyna/releases/download/2.0.7.3/lsdyna-manual-pack-en.zip) |

手册包更新日期：2026-10-18。

**官方文档：** [Ansys LS-DYNA 官方手册下载页](https://lsdyna.ansys.com/manuals-download/)提供官方原版文档；上方 ZIP 为供插件使用的本地手册包。

中文与中英对照内容需要包含译文的双语手册包；切换界面语言不会给英文包添加译文。编辑器中的说明与翻译供查阅辅助，技术内容以官方 PDF 为准。

### 配置步骤：
1. 下载手册包并完整解压到本地固定目录（例如 D:\LS-DYNA\Manuals）。
2. 在 VS Code 中按 Ctrl + Shift + P 打开命令面板，输入并运行 **设置 LS-DYNA 手册目录**。
3. 点击**选择目录**，选择包含 manifest.json 的解压根目录。
4. 运行 **LS-DYNA: 打开手册阅读器** 或在侧边栏点击 **手册** 即可开始阅读。

> **小技巧（Windows 用户）：** 将 [SumatraPDF.exe](https://www.sumatrapdfreader.org/free-pdf-reader) 放入解压后的手册根目录或 pdf 子目录下，点击手册链接可精准跳转至官方 PDF 对应的页码。

---

## 常用设置

大部分功能开箱即用。如需个性化调整，可在 VS Code 设置中搜索 LS-DYNA：

- lsdyna.manualsDir：本地解压后的手册包目录路径。
- lsdyna.language：界面与悬停说明的显示语言（默认为跟随 VS Code）。
- lsdyna.enableCellEditProtect：是否启用定宽字段防串位保护（默认开启）。
- lsdyna.enableTabNavigation：是否启用 Tab 键字段跳格（默认开启）。

<details>
<summary>全部设置与默认值</summary>

设置界面共 32 项，分为五组。前三组包含 13 项日常设置，后两组包含 19 项高级设置。

### 编辑

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `lsdyna.enableTabNavigation` | `true` | 在卡片定宽字段间按 Tab 跳格并选中当前字段（启用 VSCodeVim 时由 Vim 接管）。 |
| `lsdyna.enableCellEditProtect` | `true` | 按 Delete/Backspace 清空选中定宽字段时自动补空格，防止后续列错位（启用 VSCodeVim 时由 Vim 接管）。 |
| `lsdyna.enableFieldHover` | `true` | 悬停定宽卡片字段时显示说明；可随时在状态栏快捷操作中开关。 |
| `lsdyna.columnGuides.enabled` | `true` | 在已确认的固定宽度字段边界显示列辅助线。 |

### 外观

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `lsdyna.changeMarks.enabled` | `true` | 在行号旁标记本次会话的改动（未保存/已保存），无需 Git。 |
| `lsdyna.changeMarks.colorScheme` | `"adaptive"` | 选择变更标记的配色预设（均自动适配当前主题）。 |
| `lsdyna.changeMarks.showLineBackground` | `true` | 为有标记的行添加极淡的整行底色。关闭后仅保留标志边栏中的标记。 |
| `lsdyna.statusBar.level` | `"simple"` | 控制状态栏显示当前 LS-DYNA 文件信息的详细程度。 |
| `lsdyna.codeLens.showOnAllKeywords` | `false` | 在已识别的关键字上方显示“选中卡片”。支持相应操作的关键字还会显示“格式化”和“关键字管理器”。 |
| `lsdyna.codeLens.parameters` | `false` | 参数上方：引用/重命名 |
| `lsdyna.navigation.pulseOnJump` | `true` | 跳转到关键字引用后短暂高亮目标行。 |

### 手册与语言

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `lsdyna.manualsDir` | `"lsdyna_manual_pack"` | 手册包的根目录，其中应包含运行时索引和 PDF 手册。可填写绝对路径或相对于工作区的路径。在 Windows 上，将 SumatraPDF.exe 放在包根目录或其 pdf 子目录中，可精确跳转到指定页。 |
| `lsdyna.language` | `"auto"` | 设置插件运行时界面、悬停提示和消息的语言。命令名称和设置说明跟随 VS Code 显示语言。 |

### 高级：工程规则

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `lsdyna.additionalExtensions` | `[]` | 旧版附加扩展名，打开文件后生效。要让资源管理器提前识别文件，请使用“管理文件关联”。 |
| `lsdyna.ignoreFormattingKeywords` | `[]` | 不执行显式 LS-DYNA 格式化命令、Tab 智能对齐和字段注释补全的关键字或前缀。 |
| `lsdyna.customValidKeywords` | `["*END","*TITLE","*CASE_BEGIN","*CASE_END"]` | 不会被报告为未知的其他有效关键字。请包含前导星号（例如 '`*END`'）；在末尾添加通配符（例如 '`*MAT_*`'）可匹配具有该前缀的全部关键字。也可通过悬停提示或快速修复添加。 |
| `lsdyna.unknownKeywordSeverity` | `"warning"` | 不在内置库或自定义有效列表中的关键字所使用的诊断级别。不影响以 ** 开头的格式错误或小写关键字警告。 |
| `lsdyna.warnLowercaseKeyword` | `false` | 当关键字含小写字母（如 *node）时给出警告。LS-DYNA 关键字大小写不敏感，故默认关闭；若团队约定关键字全大写可开启。 |
| `lsdyna.include.pathCaseCheck` | `"crossPlatform"` | 如何检查 `*INCLUDE` 和 `*INCLUDE_PATH` 的路径大小写。Windows 常能打开大小写不一致的路径，Linux 上的 LS-DYNA 通常不能。 |
| `lsdyna.diagnostics.includePathConflicts` | `true` | 扫描项目时，检查其他搜索目录中是否存在同路径的引用文件。 |
| `lsdyna.autoFormat` | `"disabled"` | 实验性：离开行时自动格式化定宽卡片，可能改写间距，建议保持关闭（启用 VSCodeVim 时不生效）。 |
| `lsdyna.clearAutoIndentOnEnter` | `false` | 按 Enter 后清除自动缩进；默认关闭以保留手动缩进与粘贴内容（启用 VSCodeVim 时由 Vim 接管）。 |

### 高级：显示与性能

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `lsdyna.changeMarks.customUnsavedColor` | `"#e2a03a"` | 未保存修改的自定义颜色，格式为 #RRGGBB。仅在“变更标记: 配色方案”选择“自定义”时使用。 |
| `lsdyna.changeMarks.customSavedColor` | `"#89d185"` | 文件打开后已保存修改的自定义颜色，格式为 #RRGGBB。仅在“变更标记: 配色方案”选择“自定义”时使用。 |
| `lsdyna.changeMarks.showOverviewRuler` | `true` | 同时在滚动条概览标尺上显示变更标记。 |
| `lsdyna.changeMarks.showMinimap` | `true` | 使用所选配色在缩略图中显示未保存和打开文件后已保存的修改。修改、新增和删除的形状仍仅在编辑器左侧标记栏中区分。 |
| `lsdyna.changeMarks.maxLineCount` | `100000` | 文档行数超过此值时不计算变更标记（保护超大网格文件）。 |
| `lsdyna.largeFile.enableRendering` | `true` | 大文件同样保持语法高亮、悬停与补全；超过 10 万行时可关闭以省内存。 |
| `lsdyna.hover.previewMaxLines` | `20` | `*INCLUDE` 文件悬停预览中显示的最大行数。 |
| `lsdyna.scan.acceleration` | `"basic"` | 控制项目扫描并发速度（标准最多 4 文件；自动提速按资源动态升至 16 文件）。 |
| `lsdyna.cache.entityIndexMemoryMaxMiB` | `"auto"` | 模型索引内存上限（默认 auto 自动适配，也可填 128–4096 MiB；重载窗口生效）。 |
| `lsdyna.cache.entityIndexDiskMaxMiB` | `4096` | 模型索引共用的磁盘预算（MiB），包括数据库、日志和临时构建文件。预算不足时，查询回退到扫描方式。重启扩展后生效。 |

<details>
<summary>旧版配置清理说明</summary>

退出公开设置的缓存参数仍兼容已有的明确配置，并沿用原有上下限；新用户使用内置默认值。VS Code 可能将旧 JSON 键标记为未知。变更标记统一采用 250 毫秒更新延迟。可在配置提示中选择**不再提醒**；已有的 `lsdyna.health.showFirstRunNotice: false` 仍受尊重。原有的未审核数据设置不再启用未经审核的数据，开发调试需使用已有的环境变量入口。

原有的 `lsdyna.scanner.fullScanLargeFiles` 开关已退出设置：关键字和引用指令发现本就读取整个文件，包括大文件的中间部分，已有开关值不影响这一行为。取消操作、扫描预算和不完整结果提示仍然有效；这不代表对象引用分析一定完整。

如需清理旧配置，请打开 **首选项：打开用户设置(JSON)**，并同时检查工作区设置。`lsdyna.scanner.fullScanLargeFiles` 和 `lsdyna.changeMarks.debounceMs` 已不再控制行为，可以移除。如果仍需关闭配置提示，请保留已有的 `lsdyna.health.showFirstRunNotice: false`。删除旧缓存上限前，请先查看[兼容默认值和迁移说明](CONTRIBUTING.md#legacy-cache-settings--旧版缓存兼容设置)。插件不会自动改写你的设置。

</details>

</details>

---

## 交流与反馈

欢迎在 GitHub 上提交使用反馈或改进建议！

- **问题反馈与交流**：[提交 GitHub Issue](https://github.com/hqyyqh/vscode-lsdyna/issues)

---

## 致谢 (Acknowledgments)

本项目基于开源社区的工作构建与演进，特别感谢以下项目与贡献者：

- **[osullivryan/vscode-lsdyna](https://github.com/osullivryan/vscode-lsdyna)**：VS Code 的早期 LS-DYNA 扩展。感谢作者 **Ryan O'Sullivan** (@osullivryan) 以及核心贡献者 **@DCHartlen**、**@maxiiss**、**@yshl** 奠定的语法高亮和编辑基础。
- **[ansys/pydyna](https://github.com/ansys/pydyna)**：Ansys 开源的 Python 接口库，为本项目提供了结构化的关键字卡片格式与定义数据。
- **[vim-lsdyna](https://github.com/gradzikb/vim-lsdyna)**：作者 **@gradzikb** 开发的 Vim 插件，为卡片定宽排版逻辑提供了参考。
