# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [3.4.0] - 2026-12-30

### Added / 新增

- When an include matches files in several directories, the Include Tree shows the match count. Hover over the include path to see which file DynaSense resolved, reveal a file in its folder or compare another match with the resolved file.
  多个目录中有同名引用文件时，引用文件树会显示匹配数量。将鼠标悬停在引用路径上，可查看当前引用的文件、定位到所在文件夹，或直接与其他同名文件对比。
- Open **DynaSense: Interactive Guide** from the Command Palette to practice on a separate copy of a rigid barrier impact model. Follow the includes, trace a material, edit fixed-width fields and check the deck for format errors. The exercises work offline.
  在命令面板打开 **DynaSense: 交互指南**，用刚性壁碰撞模型的独立副本离线练习。沿引用树查找子文件、追溯材料、编辑定宽字段，再检查模型的输入格式。
- Format diagnostics flag issues such as tabs, misplaced keyword lines and values that run into the next field.
  格式检查可标出制表符、关键字行缩进和数值超出字段宽度等问题。

### Changed / 改进

- The large file viewer follows the VS Code color theme. Switch themes without losing your place, selected field or search text.
  大文件视图跟随 VS Code 主题切换，保留阅读位置、选中的字段和搜索内容。
- Press `Ctrl+.` (`Cmd+.` on macOS) to update field comments. Moving the cursor no longer shows a lightbulb for this action.
  更新字段注释时，按 `Ctrl+.`（macOS 按 `Cmd+.`）打开快捷修复。移动光标时，这项操作不再触发灯泡提示。

- The file picker shows one short path per row. With three or more matches, comparing two files no longer triggers a separate content check across all matches.
  对比列表每行显示一条短路径，方便区分同名文件。有三份及以上匹配文件时，选取两份对比后，插件不再额外校验全部文件的内容。
- In the Parameters view, choose **Search Parameters** and enter a name with or without `&`. Select a result to jump to its definition or, if no definition was found, to a use.
  在参数面板选择“搜索参数”，输入参数名即可查找，也可带上 `&`。选择结果可跳转到定义，未找到定义时则跳转到使用位置。
- Right-click in the editor and choose **LS-DYNA Folding → Fold Comments and Encrypted Blocks** to collapse consecutive comments, `*COMMENT`, `*COMMENT_NOECHO` and PGP messages. You can expand keyword blocks separately.
  在编辑器中右键选择“LS-DYNA 折叠 → 折叠注释和加密段”，可收起连续注释、`*COMMENT`、`*COMMENT_NOECHO` 和 PGP 加密段。关键字块可单独展开。
- Scan a main deck to browse parameters, jump to uses across include files, and compare values across main decks. Type `&` in a numeric field to see parameters in scope. You can open results while the list is loading.
  扫描主文件后，可在参数面板查看参数、跳转到引用文件中的使用位置，也可对比不同主文件的参数值。在数值字段输入 `&` 即可补全当前位置可用的参数。列表加载时也能点击已显示的结果。
- The Parameters view keeps the main deck and expanded rows when you follow a use. It shows compact values with full precision on hover. Expand a missing include to jump to the line that references it.
  从参数面板跳转到使用位置时，当前主文件和已展开的节点保持不变。参数值采用简短格式，悬停可查看完整数值。展开缺失的引用文件后，可跳转到对应的引用行。
- Manage file associations and icon styles under **Files & Icons**. Built-in file types now include `.dyn`, `.dynain` and extensionless `dynain` files. DynaSense respects your explicitly selected file icon theme.
  可在“文件与图标”中管理文件关联和图标风格。内置文件类型新增 `.dyn`、`.dynain` 和无扩展名的 `dynain` 文件。已手动选择的文件图标主题保持不变。

- At a fixed-width field boundary, typing immediately after a value now extends it without prompting. After entering a number, press Space to move to the next field and keep its contents, or Tab to select it for replacement. The active field is highlighted.
  在定宽字段交界处，紧接已有值输入即可续写，无需再选择写入哪个字段。输入数值后，按空格进入下一字段并保留原值，按 Tab 则选中下一字段以便替换。当前编辑的字段会高亮显示。
- When you rename a parameter with `F2`, you can add related main decks found in the project to one preview. The preview lists the value in each main deck. For files included by multiple selected decks, it shows the deck count. Long filenames wrap in narrow panes.
  按 `F2` 重命名参数时，可将工程中发现的关联主文件加入同一预览。预览会列出各主文件中的参数值。若多个已选主文件引用了同一文件，文件名旁会显示引用它的主文件数量。窄窗口中的长文件名会自动换行。
- If any file to be edited is 50 MiB or larger, confirming the rename saves all affected files to disk. Use **Undo Last Saved Parameter Rename** in the same session to restore them.
  只要有一个待修改的文件达到或超过 50 MiB，确认重命名后就会直接保存整组修改。可在当前会话中执行**撤销上次已保存的参数重命名**来恢复这些文件。
- Parameter CodeLens actions are now off by default. Find References and Rename remain available on hover and in the context menu. Enable `lsdyna.codeLens.parameters` to show them above definitions.
  参数定义上方的操作默认隐藏。仍可通过悬停或右键菜单查找引用、重命名参数。启用 `lsdyna.codeLens.parameters` 可在定义上方显示这些操作。
- Manual search groups results by volume and distinguishes exact keyword matches, related entries and excerpts. Narrow panes keep the keyword and the matching text in view.
  手册搜索结果按卷分组，区分精确匹配的关键字、相关条目和正文摘录。侧栏较窄时仍能看清关键字和命中内容。
- Long bilingual chapters open faster. The reader reuses prepared text and narrows the list of possible translations before matching each passage.
  双语手册长章节打开更快。阅读器复用已处理的文本，在逐段匹配前先筛选候选译文。
- Navigation lists give filenames, keywords and line numbers more room. When paths share a filename, the lists show the directories needed to tell them apart.
  导航列表优先显示文件名、关键字和行号。同名文件会显示便于区分的上级目录。
- Unknown keywords now produce warnings by default. You can still choose the diagnostic severity in Settings.
  未知关键字默认显示为警告。仍可在设置中调整诊断严重程度。

### Fixed / 修复

- Fixed-width checks now catch numbers beyond the last field on repeated cards, including a misplaced PID in `*ELEMENT_MASS`. The warning shows the column to check.
  定宽检查可识别重复卡片末字段之外的数字，例如 `*ELEMENT_MASS` 中超出 PID 范围的数值。悬停可查看具体列号。
- Wrapped metadata such as ANSA comments stays in one fold even when lines start with `$#`. Field headers immediately above data remain visible.
  ANSA 等软件导出的连续注释中，`$#` 开头的元数据不再把整段拆成多组。紧邻数据行的字段表头仍然可见。

- Parameter rename now uses unsaved edits in files opened through Windows short paths or directory aliases.
  通过 Windows 短路径或目录别名打开 K 文件时，重命名参数也会包含尚未保存的修改。
- Editing an include path or search directory now clears outdated matches. A scan that finishes later can no longer bring them back.
  修改引用路径或搜索目录后，旧的匹配结果会及时清除，先前启动的扫描结束后也不会再显示这些结果。
- When looking up an ID from an include file, project searches now preserve required blank cards when reading definitions. This fixes missed matches such as a load curve defined in another include file.
  从子文件按 ID 查询时，工程扫描会保留关键字要求的空白卡片，修复了在载荷文件中查不到其他子文件所定义曲线等漏查问题。
- PGP messages no longer interfere with parameter detection. Rename previews warn when references inside encrypted content cannot be updated.
  PGP 加密段不再干扰参数识别。重命名预览会提示加密内容中的引用无法同步修改。
- In large files, comments and encrypted blocks now stay folded even when the cursor was inside them.
  修复了大文件中光标位于注释或加密段内时，折叠后立即自动展开的问题。
- Parameter lookup, completion, expressions and rename now match names regardless of case. Repeated includes keep their own parameter scope and no longer trigger a warning when the include target can be verified.
  参数查找、补全、表达式求值和重命名均兼容参数名大小写混用。同一文件被多次引用时，各次引用保留独立的参数作用域。能确认引用目标时，不再因重复引用而提示扫描不完整。
- Corrected the keyword names and snippets for `*KEYWORD_ID` and `*KEYWORD_JOBID`. The `*KEYWORD` and `*CONTROL_SUBCYCLE` snippets no longer insert an extra data row.
  修正了 `*KEYWORD_ID` 和 `*KEYWORD_JOBID` 的关键字名称和代码片段。插入 `*KEYWORD` 和 `*CONTROL_SUBCYCLE` 时不再多生成一行数据。

- In Entity References, you can open a result in the current editor or to the side while the search continues.
  “对象引用”搜索尚未结束时，即可点击已显示的结果跳转或在侧边打开。
- Parameter rename now checks comma-separated fields against the column widths for the active keyword format. In large files, you can use `F2`, `F12` and `Shift+F12` on parameters even when automatic scanning is skipped.
  重命名参数时，逗号分隔的字段会按当前关键字格式校验列宽。即使大文件跳过了自动扫描，仍可用 `F2` 重命名参数、用 `F12` 转到定义、用 `Shift+F12` 查找引用。
- Fixed the comparison with saved text after undo in the large file viewer and fixed an issue where a delayed update could overwrite newer input in the keyword editor.
  修复了大文件查看器中撤销后与已保存内容对比不准确的问题，以及编辑关键字时较晚返回的结果可能覆盖新输入的问题。
- Fixed an issue that could drop digits when typing quickly across fields. Once a field is full, extra digits no longer spill into the next field.
  修复了跨字段快速输入时可能漏掉数字的问题。字段已满时，继续输入的数字不会写入下一字段。
- Back and Forward now restore the reading position even after a quick chapter switch. Changing the reading language, text size or pane width keeps the same passage in view when a matching paragraph is available.
  快速切换手册章节后，使用“后退”或“前进”可回到离开时的阅读位置。切换阅读语言、调整字号或改变窗格宽度时，若能找到对应段落，阅读器会尽量保持该段落在原来的位置。
- Fixed an editing issue where switching editors during an input method operation could cause Redo to run in the wrong editor.
  修复了使用输入法编辑时切换编辑器，可能在另一个编辑器中误执行“重做”的问题。
- Fixed clipped text in the large file viewer and restored support for previously saved preferences that turn off setup reminders.
  修复了大文件查看器中文字显示不全的问题，并恢复对旧版“关闭设置提醒”偏好的支持。

## [3.3.0] - 2026-12-08

### Changed / 改进

- The large file viewer can show a target line and its field help as soon as indexing reaches it. You can scroll through indexed lines while scanning continues. Full-text search becomes available when indexing finishes.
- 大文件视图在索引到达目标行时即可显示该行及其字段说明。扫描期间可以滚动浏览已索引的行，索引完成后即可使用全文搜索。
- K-file scanning and project indexing reuse more of the work from earlier scans. Entity References now shows when cursor following is on, off, or paused because a result is pinned.
- 扫描关键字文件和建立项目索引时会复用更多已有的扫描结果。对象引用视图现在会显示跟随光标的状态，包括开启、关闭，以及固定结果后暂停跟随。

### Fixed / 修复

- Entity lookup now finds IDs on more contact option cards, keyword headers and repeated records, including supported airbag, constraint, sensor and element layouts. The editor also recognizes additional input keyword spellings while keeping field editing limited to verified layouts.
- 对象查询现在能在更多接触选项卡片、关键字头部和重复数据记录中找到 ID，涵盖已支持的气囊、约束、传感器和单元布局。编辑器也能识别更多输入关键字写法，字段编辑仍限于已验证的布局。
- Updated dependencies used to build the extension and its SQLite driver to address reported vulnerabilities.
- 更新了构建扩展及其 SQLite 驱动所用的依赖，以修复已报告的漏洞。

- Project scans update the Include and Keyword views as files are indexed. The basic mode scans up to four files at once. Adaptive scanning can use up to 16 when local CPU and memory allow.
- 项目扫描期间，包含文件视图和关键字视图会随索引进度更新。基础模式最多同时扫描 4 个文件；自适应模式可在本机 CPU 和内存充足时提高到 16 个。

### Fixed / 修复

- Hover, completion, Keyword Manager and Large File Viewer show the engineering type for the active field. Tab and selection formatting align text fields to the left and numeric fields to the right, preserving empty columns and leading zeros in text.
- 悬浮提示、补全、关键字管理器和大文件查看器现在显示当前字段的工程类型。Tab 和选区格式化均将文本居左、数值居右，并保留空列和文本中的前导零。

## [3.2.4] - 2026-11-09

### Fixed / 修复

- Opening an LS-DYNA file no longer interrupts VSCodeVim in the same window. When VSCodeVim is enabled, it handles editing in every mode, including Insert. DynaSense still provides highlighting, completions and diagnostics, but does not prevent typing or deletion from shifting adjacent fields. Without VSCodeVim, or when it is disabled for the workspace, fixed-width field protection and Tab navigation work as before.
- 打开 LS-DYNA 文件不再影响同一窗口中的 VSCodeVim。启用 VSCodeVim 时，包括插入模式在内的所有编辑均由 Vim 处理。DynaSense 仍提供高亮、补全和诊断，但输入或删除字符时不会阻止相邻字段移位。未安装 VSCodeVim 或已在工作区禁用它时，定宽字段保护和 Tab 跳转保持原有行为。

## [3.2.3] - 2026-10-30

### Changed / 改进

- Add a fixed-position action in curve Hover cards to switch between the curve preview and field help. Each newly opened Hover starts with the curve; switching uses a brief native Hover refresh.
- 曲线悬停卡片顶部新增固定位置的切换按钮，可在曲线预览与字段帮助间切换。每次重新打开默认显示曲线；切换时原生悬停卡片会短暂刷新。
- Remove the redundant “candidate” label from reference previews and use direct definition-navigation labels; retain the distinction between one definition and multiple definitions.
- 移除引用预览中冗余的“候选”字样，使用直接的定义跳转名称，并保留单个定义与多个定义的区别。

### Fixed / 修复

- Restore field-comment actions for supported keyword spellings, including `*MAT_COHESIVE_MIXED_MODE_ELASTOPLASTIC_RATE_TITLE`, while preserving field values, record order and format-specific editing restrictions.
- 恢复支持的关键字形式中的字段注释入口，包括 `*MAT_COHESIVE_MIXED_MODE_ELASTOPLASTIC_RATE_TITLE`，同时保留字段值、数据记录顺序及各输入格式的编辑限制。
- Restore curve reference previews in native field layouts, including LCA, LCB and LCC in `*MAT_MODIFIED_HONEYCOMB_TITLE`. Recognize the same local curve definition consistently so duplicate scan results do not suppress its preview; genuinely distinct definitions remain separate.
- 恢复原生字段布局中的曲线引用预览，包括 `*MAT_MODIFIED_HONEYCOMB_TITLE` 的 LCA、LCB 和 LCC。统一识别同一个本地曲线定义，避免重复扫描结果阻断预览；不同位置的定义仍分别保留。
- Correct supported keyword-option layouts and title-prefix handling in Keyword Manager, including optional-card counts and changes that retain the keyword spelling.
- 修正关键字管理器中支持的选项布局与标题前缀处理，包括可选卡片计数，以及不改变关键字名称的选项切换。

### Maintenance / 维护

- Reuse one Linux build for daily development checks, preserve platform-package release checks, and allow the parameter-context test to finish on slower runners. Update the development dependency `qs` to 6.17.1.
- 日常开发检查复用一次 Linux 构建，保留各平台安装包的发布检查，并为参数上下文测试提供适合较慢运行环境的完成时限。开发依赖 `qs` 更新至 6.17.1。

## [3.2.2] - 2026-10-25

### Added / 新增

- Add commands to fold or unfold keyword blocks in batches, fold the block at the cursor, and compare two files using project-aware file selection.
- 新增关键字块批量折叠／展开、折叠光标所在关键字块及双文件比较命令；文件选择优先使用当前工程相关目录。
- Support copying selected text, fields and lines in the large-file viewer, and reuse Keyword Manager field help for consistent descriptions and manual links.
- 大文件查看器支持复制选中文本、字段和行，并复用关键字管理器的字段帮助，统一字段说明与手册链接。
- Provide explicit optional-card controls for keywords with verified native support, including supported DATABASE binary output keywords and ALE_INJECTION; retain previews and confirmation before discarding populated fields.
- 为已核验原生支持的关键字提供可选卡片控件，包括支持的 DATABASE 二进制输出关键字及 ALE_INJECTION；移除已填写字段前保留预览与确认。

### Changed / 改进

- Reduce public settings from 38 to 29 and organize them into 12 everyday options and 17 advanced options. Retain existing cache-limit overrides, use a fixed change-mark update delay, and replace the setup-notice setting with a persistent dismissal action. The developer-only unaudited-catalog override now uses its existing environment variable instead of a user setting.
- 将公开设置从 38 项精简为 29 项，分为 12 项日常选项和 17 项高级选项。保留已有缓存限制配置，统一变更标记更新延迟，并以持久化的“不再提醒”操作替代配置提示开关。仅供开发使用的未审核数据入口改为沿用现有环境变量，不再通过用户设置启用。

- Remove the obsolete large-file full-scan switch and its outdated first/last-line description. Keyword and include discovery already scans through the file; cancellation and scan-budget safeguards remain in place. Document the defaults and consequences of removing legacy cache overrides.
- 移除已失效的大文件全量扫描开关及“仅扫描首尾”的过时说明。关键字和引用指令发现本就读取整个文件，保留取消操作和扫描预算保护；补充旧缓存配置的默认值及删除配置后的影响。

- Simplify Entity References controls and use the same scope picker as Keyword Index; move cursor following to the view menu.
- 精简对象引用控件，查询范围沿用关键字索引的选择方式，并将光标跟随移入视图菜单。
- Show the selected keyword option directly in Keyword Manager without repeating the group label; retain the original Apply and Discard controls.
- 关键字管理器直接显示选中的关键字选项，不再重复显示选项组名称；保留原有的应用与放弃控件。
- Make column guides configurable with `lsdyna.columnGuides.enabled`, showing them only at verified fixed-width field boundaries; expose field-value selection and the guide toggle in the status dashboard.
- 通过 `lsdyna.columnGuides.enabled` 配置列辅助线，仅在已确认的固定宽度字段边界显示；在状态面板中提供字段取值选择和辅助线开关。
- Show scan progress and cancellation in the relevant project view; retain confirmed results as partial after cancellation and reduce duplicate routine notifications.
- 在对应工程视图中显示扫描进度与取消入口；取消后保留已确认的结果并标明不完整，减少重复的常规通知。
- Size the entity index memory budget automatically at startup while preserving explicit numeric settings; explain low-memory query restrictions and distinguish index limits from result limits.
- 启动时自动确定对象索引内存预算，同时保留用户明确设置的数值；说明内存不足时的查询限制，并区分索引上限与结果上限。
- Improve narrow-panel and enlarged-text layouts, sidebar search and Chinese/English wording; avoid preparing project-wide reference data for local field help when it is not needed.
- 改进窄面板及放大文字时的布局、侧边栏搜索与中英文文案；本地字段帮助无需工程引用数据时，不再提前准备全工程数据。

### Fixed / 修复

- Preserve case-sensitive parameter names in completion, expression evaluation, navigation and reference queries.
- 在参数补全、表达式求值、跳转和引用查询中保留参数名称的大小写区别。
- Refresh the current-file keyword index when the active tab or large-file contents change, and retain valid fuzzy-search matches.
- 活动标签页或大文件内容变化时刷新当前文件关键字索引，并保留有效的模糊搜索匹配结果。
- Correct conditional reference roles and Include parameter contexts; scope incomplete results to the affected query and reconcile edits during indexing without unnecessarily cancelling queries.
- 修正条件引用角色及引用文件中的参数上下文；按受影响的查询判断结果是否完整，并在索引期间协调文档修改，避免不必要地取消查询。
- Align recognized keyword spellings, manager entries and selector choices with verified native behavior; preserve format-specific write restrictions and include shared-record drafts when determining whether changes can be applied.
- 使关键字识别、管理器入口及选项与已核验的原生行为一致；保留各输入格式的写入限制，并将共享数据记录的草稿纳入可应用修改的判断。
- Fix project-session initialization when the automatic memory budget is too low to allow indexing.
- 修复自动内存预算不足以建立索引时的工程会话初始化问题。
- Include the optional-card control data required by the runtime in VSIX packages.
- 将运行时所需的可选卡片控制数据纳入 VSIX 安装包。
- Validate optional-card source and descriptor identities consistently in public source builds so that exported data remains usable without weakening integrity checks.
- 公开源码构建统一校验可选卡片的来源与描述符身份，使导出数据可正常使用，同时保留完整性检查。

## [3.2.1] - 2026-10-18

### Changed / 改进

- Complete visible parameters in supported numeric fields and navigate definitions and usages across the scanned main deck and its included files, respecting parameter scope and incomplete results.
- 在支持的数值字段中补全当前可见的参数，并在已扫描主文件及其引用文件间定位定义和使用位置，保留参数作用域与扫描不完整的提示。
- Improve large-file browsing and hand off supported field edits to the text editor while preserving unsaved content and stale-position checks.
- 改进大文件浏览，将支持的字段编辑交给文本编辑器处理，并保留未保存内容与过期位置检查。
- Let automatic manual reading follow the UI language while retaining explicit reading-language choices; English-only packs remain in English.
- 手册阅读的自动语言跟随界面语言，并保留用户明确选择的阅读语言；英文手册包仍使用英文。

### Fixed / 修复

- Preserve the scanned main deck context for curve previews in included files, and use a refresh icon for reloading a keyword instance.
- 保留已扫描主文件的上下文，使引用文件中的曲线悬停预览正常显示；关键字实例重新读取按钮改用刷新图标。

### Documentation / 文档

- Add a product website link and record the manual-pack update date in both READMEs.
- 在中英文 README 中添加产品介绍链接，并注明手册包更新日期。

## [3.2.0] - 2026-10-13

### Added / 新增

- **Manual reading:** Bilingual reading mode displays paired Chinese and English content when the manual pack supports it. The manual action remains available in Hover before setup; the setup picker offers bilingual/English downloads in Chinese and an English-pack download in English.
- **手册阅读：** 手册包支持时，可使用中英对照模式阅读。未配置手册时，悬停卡片仍保留手册入口；中文引导提供双语版和英文版下载，英文引导直接提供英文包下载。
- **Keyword maintenance:** Actions for checking keyword card structure and updating field comments help maintain a deck after keyword-header changes. Keyword Manager supports separate drafts, previews and explicit application, with checks for unsupported layouts and stale documents.
- **关键字维护：** 新增卡片结构检查及字段注释更新入口，方便修改关键字头后维护卡片。关键字管理器支持独立草稿、预览及显式应用，并检查不支持的布局和已变化的文档。
- **Persistent object indexes:** On-demand indexes reuse queries and file facts, persist reusable data in SQLite and return reference results in pages from the background worker. SQLite is bundled with the platform-specific extension; no separate database installation is needed.
- **持久化对象索引：** 按需建立索引，复用查询成果和文件数据，通过 SQLite 持久化可复用数据，并由后台进程分页返回引用结果。平台专用插件包自带 SQLite，无需另行安装数据库。

### Changed / 改进

- **Large-file viewer:** Improved buffered scrolling, syntax colors, line and search-target highlighting, and keyword match counts. A compact search bar switches between keyword and full-text search; keyword search is the default.
- **大文件视图：** 改进滚动缓冲、语法着色、行跳转与搜索目标高亮，增加关键字匹配计数。紧凑搜索栏可切换关键字与全文查找，默认使用关键字搜索。
- **Entity references and sidebars:** Prioritized common entity types and remembered selections. Scope/follow icons reflect their state; cursor following starts off, and hidden views defer work. Empty result groups and passive query warnings no longer occupy the results area; stale-position navigation guards and explicit action-failure feedback remain.
- **对象引用与侧边栏：** 优先排列常用对象类型并记忆选择；范围及跟随图标反映当前状态。启动时默认关闭光标跟随，隐藏视图延后处理。空结果分组及被动查询警告不再占用结果区，仍保留过期位置跳转保护和主动操作失败反馈。
- **Hover and controls:** Restored complete keyword card layouts with aligned, unbolded fields. Compact Codicon actions replace repeated labels; redundant curve data, candidate descriptions and saved/modified notices are removed from Hover.
- **悬停卡片与控件：** 恢复完整关键字卡片结构，字段规整对齐且不再加粗。使用紧凑的 Codicon 操作入口，移除重复曲线数据、候选说明及已保存／已修改提示。
- **Package and loading:** Compress static resources, share form rules and load reference-rule shards on demand. Retain the complete editing data while excluding unused build inputs from the VSIX. F5 reuses verified runtime data to reduce repeated build work.
- **安装包与加载：** 压缩静态资源、共享表单规则并按需加载引用规则分片；保留完整编辑数据，排除无运行时用途的构建文件。F5 复用已验证的运行时数据，减少重复构建。
- **Editing responsiveness:** Prepare field data asynchronously and compare change marks within edited regions. Extensive rewrites may use approximate line marks; file contents, Save and Undo are unchanged.
- **编辑响应：** 异步准备字段数据，修改标记优先比较编辑区域；大范围改写时可能采用近似行标记，不改变文件内容、保存或撤销行为。

### Fixed / 修复

- Unified schema-backed keyword recognition across modules, including composed CONTACT variants such as `*CONTACT_AUTOMATIC_SINGLE_SURFACE_MPP_ID` and `*CONTACT_TIED_SHELL_EDGE_TO_SURFACE_ID_OFFSET`.
- 统一各模块基于规则数据的关键字识别，修复上述 CONTACT 等组合选项关键字被误报为未知关键字的问题。
- Preserve fixed-field alignment when renaming parameter references; resolve the source deck when scanning the Include Tree from Keyword Manager or a field form.
- 参数引用重命名时保持定宽字段对齐；从关键字管理器或字段表单扫描引用文件树时，正确确定源文件。
- Corrected scope switching, cancellation sharing, stale query results and asynchronous scan identity. Strengthened edit guards for read-only files, closed/replaced documents, invalid drafts and unsupported card layouts.
- 修复范围切换、共享请求取消、过期查询结果及异步扫描身份问题；加强只读文件、关闭或替换的文档、无效草稿和不支持卡片布局的编辑保护。
- Improved COMMENT boundaries and standard/LONG/I10 handling. Verified repeated-record editing is available for `*LOAD_POINT_UVW`, `*LOAD_POINT_UVW_SET`, `*INTERFACE_COMPENSATION_3D_FLANGE`, `*ELEMENT_SEATBELT` and `*ELEMENT_TSHELL` in standard format; this does not extend those rules to LONG, I10 or comma formats.
- 改进 COMMENT 边界及标准／LONG／I10 格式处理。上述五类关键字已验证的重复记录编辑限于标准格式，不扩展至 LONG、I10 或逗号分隔格式。
- Aligned automated platform packaging and acceptance with the current runtime, updated release/manual download guidance, and excluded internal maintenance documents from public exports.
- 自动化平台打包及验收与当前运行时保持一致，更新发布及手册下载说明，并从公开导出中排除内部维护文档。

### Upgrade and release notes / 升级与发布说明

- Requires VS Code **1.100.0 or later**. Install the VSIX matching your operating system and architecture, then reload the window.
- 需要 VS Code **1.100.0 或更新版本**；安装与系统及架构匹配的 VSIX 后重新加载窗口。
- Compatible schema-v1 manual packs and existing PDF directories remain supported. A compatible bilingual pack with alignment data is required for paired reading; an English-only pack does not gain Chinese content through an extension update.
- 继续支持兼容的 schema-v1 手册包及已有 PDF 目录。中英对照阅读需要含对齐数据的兼容双语包；更新插件不会为英文包自动补充中文内容。
- Index caches may be rebuilt when their format or rule identity changes. Source model files do not require migration. Performance depends on the model and cache state; no fixed speed-up factor is promised.
- 索引格式或规则身份变化时，缓存可能需要重建，源模型无需迁移。实际性能取决于模型及缓存状态，不承诺固定提速倍数。
- **3.2.0** was published on 2026-10-13. See the [GitHub release](https://github.com/hqyyqh/vscode-lsdyna/releases/tag/v3.2.0) for its release assets.
- **3.2.0** 已于 2026-10-13 发布，安装包见 [GitHub Release](https://github.com/hqyyqh/vscode-lsdyna/releases/tag/v3.2.0)。

## [3.1.5] - 2026-08-06

### Added
- **Change-mark color schemes:** Session marks now offer one adaptive theme-aware default plus orange/blue, red/blue, high-contrast, and custom choices. Presets switch automatically across light, dark, high-contrast, and high-contrast-light themes; custom colors are applied consistently to gutter shapes, line tints, the overview ruler, and the minimap.

### Fixed
- **Keyword-schema CI:** Linux CI and release jobs now install the frozen PyDYNA code-generation dependencies before running schema-adapter tests.
- **Release packaging:** Local temporary worktree administration and scratch-worktree directories are excluded from VSIX contents and enforced by the package contract.
- **Chinese field help:** Published the reviewed Chinese field-help set with exact English-source binding, protected LS-DYNA identifiers and numeric branches, and the reviewed legacy `*MAT_ADD_EROSION` compatibility descriptions.
- **Session change marks after Save As:** A copied deck now inherits the source editing baseline, so only the lines actually changed since the source was opened become saved-green. Unrelated same-content files are not linked, and uncertain lifecycle cases fall back to a clean target instead of marking the whole file as inserted.
- **Include paths and change-mark indicators:** Every schema-backed Include filename/path card—including structured variants such as `*INCLUDE_TRANSFORM`, `*INCLUDE_STAMPED_PART`, and `*INCLUDE_MULTISCALE`—now keeps numeric prefixes, underscores, separators, and extensions in one path-string highlight without recoloring later numeric cards. Resolved includes rely on their native clickable link underline, while unresolved includes show one trailing warning-triangle icon. Include status no longer occupies the editor glyph margin or hides line change marks.
- **Reference Hover:** Known current-file curve, table, and generic-definition candidates can be inspected before a project scan while the binding remains explicitly uncertain. Candidate links and previews no longer imply a unique resolved definition.
- **Table references:** Child curve/table rows retain exact, ambiguous, uncertain, or missing state. Ambiguous and uncertain children are never selected implicitly or used to build a combined 3D preview.
- **Parameter Hover:** Current-file source definitions are labeled separately from occurrence-aware effective values in the selected or unique main-deck context.

### Changed
- **Theme-aware visual system:** Syntax highlighting remains controlled by standard TextMate scopes, editor/tree warnings now use VS Code semantic theme colors, rulers inherit `editorRuler.foreground`, and SVG/animated fallbacks share one audited palette for light, dark, high-contrast, and high-contrast-light themes. Change marks also use a non-color unsaved status dot.
- **Include status clarity:** Existing include paths rely on their native underlined document link; missing paths use a trailing theme-aware exclamation indicator. Resolved files no longer borrow Git untracked colors in the Include Tree.
- **Keyword data:** Regenerated snippets, field help, and reference metadata from the frozen PyDYNA source recorded in `keywords/pydyna-source.json`. The reproducible build retains reviewed legacy `*MAT_ADD_EROSION` fields used by older solver decks.
- **Chinese field help packaging:** The full localized schema remains the review source but is compiled into a hash-bound runtime delta. The extension now loads one authoritative English schema and applies Chinese help lazily, reducing package size and avoiding a second complete schema in memory.
- **Keyword actions:** Select Cards, Format, and (when supported) Configure Options now live in the keyword Hover action area instead of occupying editor lines by default. `lsdyna.codeLens.showOnAllKeywords` remains available for users who want these CodeLens actions above every keyword.
- **English and Chinese copy:** Revised commands, settings, status messages, manual-reader controls, and README terminology for clearer LS-DYNA workflows. Added localization contracts for manifest text, locale keys, and placeholders.
- **Manual setup documentation:** Updated both READMEs with the current English-original and bilingual manual-pack downloads, the Windows-only SumatraPDF requirement, and the notice that only the bundled PDF manuals are the official authoritative reference.
- **Release page guidance:** Automated GitHub releases now append maintained English and Chinese instructions for VSIX installation, window reloads, and manual-pack setup instead of the obsolete manual-pack text.

## [3.1.1] - 2026-07-24

### Added
- **Session change marks (no Git):** **Orange** = unsaved, **green** = saved since open. Shapes live only in the **glyph margin** (**solid** = modified, **hollow** = inserted, **triangle** = deleted on a neighbor line) — no left text border. Optional **whole-line** tint (`showLineBackground`) and a separate **minimap / overview** layer (`showMinimap`, dual-color). Theme colors via `lsdyna.changeMarks.unsaved` / `.saved`. Commands: next/previous mark (`Alt+F5` / `Shift+Alt+F5`), reset baseline, and diff vs opened / unsaved.
- **Field help quiet switch:** Card field hover help can be turned off for this session or permanently from the hover card footer, and turned back on from the DynaSense status bar menu (or command palette). Setting `lsdyna.enableFieldHover` (default on). Include path / parameter / keyword hovers stay available when field help is off.
- **Card field cell edit protect:** On fixed-width card data lines, Delete/Backspace (while a field is selected) clears the **cell** with space padding so later fields do not shift left. Independent setting `lsdyna.enableCellEditProtect` (default on). **Typing is not intercepted** (keywords `*…`, comments `$…`, free text use the normal editor).
- **Include path completion:** Path suggestions only fire on the **filename card** of multi-card keywords (for example `*INCLUDE_TRANSFORM` offset/scale lines no longer open path completion). On an `*INCLUDE` filename line, typing a name fragment opens suggestions automatically (no Ctrl+Space). Matches show the full relative path so duplicate names in different folders stay clear.
- **Ancestor `*INCLUDE_PATH` inheritance (project index / Include Tree):** When indexing from a main job, child decks inherit PATH cards declared on include ancestors (nearest first). Short names in children resolve without copying PATH into every file. Opening a child alone still uses file-local paths only (no workspace-wide PATH union).

### Fixed
- **Include path completion:** Typing a name after `/`, `\`, `./`, or `.\` now stays in one-level folder browsing instead of unexpectedly switching to recursive filename search. Browse suggestions keep folders before files and use natural alphanumeric ordering (`1`, `2`, `10`).
- **Tab on card lines:** Daily Tab no longer token-repacks a free-format or collapsed line (that was re-pinning values into the wrong columns after a clear). Explicit format commands still re-rack by tokens/commas.
- **Cell Backspace/Delete:** Deletes to the left within the owned field; empty-row delete and exclusive caret boundaries no longer clear the wrong field.
- **Tab after finishing a field:** Caret at a full field’s exclusive end (same column as the next field start) no longer skips the next field; empty previous fields still advance normally. Shift+Tab stays geometric so it does not skip backward.
- **Cell type-over strict scope:** Typing rewrites a field **only after Tab/SelectCell** marks the cell (A then short Ap for multi-digit). Without Tab, or when typing `*` / `$`, input is normal editor text (no R1 pad). Delete/Backspace cell clear remains.
- **Tab free-format align restored:** Free-format / collapsed card lines (e.g. `1 2 3 4`) again token-rack into fixed columns on Tab. Intact grids still use in-place R1 only (empty cells kept).

### Changed
- **Status bar (deck context HUD):** Main text prioritizes **current-file** deck errors/warnings, then the **current keyword** — not environment “setup items”. Detail shows field `n/N` without a permanent Manual OK badge; after Include Tree scan, detail also shows the **scan root short name** (tooltip always states scanned vs not). Click menu is **LS-DYNA quick actions**: problems and Include scan first; environment & manuals check sunk (manuals CTA still rises when unconfigured).
- **Include path completion (how it feels when editing):** Under `*INCLUDE`, `/` and `\` walk one folder level at a time (search roots = deck directory + valid `*INCLUDE_PATH` entries). Suggestions insert the **full relative path** with `/` (for example `mats/steel/mat.k`), not only a bare file name.
- **Docs:** README (EN/中文) rewritten for CAE users—manual pack flavors, include workflow, Linux path-case checklist, and plain-language path completion steps.
- **Docs:** README explains ancestor `*INCLUDE_PATH` inheritance when scanning from the main deck vs file-local search when a child is opened alone.

### Behavior notes
- Empty `*INCLUDE` lines no longer dump the entire file list; start with `/` to browse or type a name to search.
- Accepting a completion always writes `/` separators (helpful when the same deck will run on Linux).
- Include Tree from main: PATH on main/setup applies to nested short includes.
- After a main-job scan, editor jump / DocumentLink / path color / `*INCLUDE` completion / path-case checks on child decks use the same ancestor-aware search roots as the tree (cached from the project snapshot). Opening a child alone without a scan still stays file-local.
- Incremental graph updates resolve includes with snapshot effective paths; changing `*INCLUDE_PATH` cards flags a full root rebuild (`requiresFullRebuild`).

## [3.1.0] - 2026-07-21

### Added
- **Manual packs:** Two install flavors — **English-only** and **bilingual** (EN + 中文). If Chinese indexes are missing, the reader skips them safely instead of breaking.
- **Manual PDFs:** Opens the PDF file named in the pack manifest (including versioned or Chinese-only file names), with a fallback to the older `title.pdf` layout.

### Changed
- **Manual Reader:** Whether you can switch the document to Chinese depends on **what the pack contains**, not only on VS Code’s display language. Menus/toolbars still follow the extension UI language.
- **Manual Reader:** “Open PDF” uses the **page numbers from this pack’s index** for the PDF that ships in the pack (so bilingual dual-text PDFs stay aligned after merge).
- **Config / docs:** Point `lsdyna.manualsDir` at a pack root such as `lsdyna-manual-pack-en` or `lsdyna-manual-pack-bilingual`.

### Fixed
- **Hover:** Clearer actions when a keyword is unknown (status bar and info icons).
- **Manual Reader:** Wider Variable column; full-width panel and font scaling from later 3.0.x work are included in this minor.

## [3.0.13] - 2026-07-08

### Added
- **Status Bar**: Added an in-editor diagnostic details view from the DynaSense status dashboard.

### Changed
- **Status Bar**: Refined dashboard action names and ordering, moving DynaSense output to the end and placing healthy environment status after primary workflow actions.
- **i18n**: The extension language now follows VS Code display language changes at runtime when `lsdyna.language` is set to `auto`.
- **Formatter**: Restored `*INCLUDE_PATH` wrapping through both document formatting and the CodeLens formatting command.

### Fixed
- **Keywords**: Accepted numbered `*CASE_BEGIN_<n>` and `*CASE_END_<n>` variants as valid custom case boundary keywords.

## [3.0.12] - 2026-06-25

### Fixed
- **i18n**: Added missing Chinese translations for field data.

### Changed
- **Build**: Excluded `scripts` folder from the extension package.

## [3.0.11] - 2026-06-25

- Triggered clean release.

## [3.0.10] - 2026-06-25

### Fixed
- **Hover**: Added support for referencing curve/table definitions from real number fields.
- **Hover**: Removed keyword option entry.
- **Snippets**: Synchronized `MAT_ADD_EROSION` damage field annotations.
- **Keywords**: Restored `MAT_ADD_EROSION` damage field descriptions.

### Changed
- **References**: Refactored to remove field reference override files.

## [3.0.9] - 2026-06-24

### Added
- **Hover**: Added graphical 1D and 3D Curve/Table definition previews with dynamic SVG plots on field hovers, with automatic theme adaptation.
- **Index**: Implemented project-level reference index cache across Include hierarchies for multi-file curve/table definition resolution.
- **Data**: Upgraded PyDyna keyword schema mapping to accurately capture LCID/TBID field references.

## [3.0.8] - 2026-06-22

### Added
- **Quality**: Added CI-enforced contracts for manifest settings, activation events, localization parity, README defaults, command registration, and strict UTF-8 documentation.
- **Diagnostics**: Added an explicit `include-path-too-long` diagnostic for LS-DYNA Include paths beyond the confirmed three-line/236-character limit.

### Changed
- **Parser**: Unified indented and mixed-case keyword recognition across Include, block, keyword, parameter, and navigation paths; large-file tail scans now report real line numbers.
- **Workspace**: Watchers now include `.asc` and valid configured extensions, rebuild on configuration changes, and refresh projects when previously missing Include files appear.
- **Diagnostics**: Project diagnostics are merged by project root, so refreshing one root no longer removes another root's shared-file diagnostics; stale document diagnostics are cleared.
- **Docs**: Restored 61 corrupted Superpowers records from strict UTF-8 Git history and aligned both READMEs with all 11 manifest settings.

### Security
- **Windows**: Replaced shell-built PDF and Explorer commands with parameterized `spawn` (`shell: false`) and VS Code's `revealFileInOS`/`openExternal` APIs.

## [3.0.7] - 2026-06-20
### Added
- **Features**: Added i18n support and a setup guide dialogue for configuring the PDF manual directory (`configureManualsDir`).
- **Features**: Enhanced keyword hover messages with a direct setup guide link for the PDF manual.
- **CI/CD**: Auto-tagging and streamlined dual marketplace releases (Open VSX and VS Code Marketplace).
- **CI/CD**: Upgraded GitHub Actions runtime to Node 24.
- **Docs**: Added PDF manual setup instructions and Open VSX marketplace badges to README.

### Changed
- **Tests**: Renamed `phase7_features.test.js` to `advanced_features.test.js` and updated related references.

## [3.0.6] - 2026-06-20
### Added
- **Assets**: Switched to brand new DynaSense extension icons and refined the activity bar icon.

### Fixed
- **Editor**: Added a custom tooltip to `*INCLUDE_PATH` DocumentLinks to override the default confusing "Execute Command" tooltip.

## [3.0.5] - 2026-06-18
### Changed
- **Enhancement**: Continuous improvements and bug fixes for LS-DYNA syntax parsing and language features.

## [3.0.4] - 2026-06-17
### Changed
- **Enhancement**: Core IntelliSense engine updates and stability improvements.

*(Older versions are not listed here but can be found in the git commit history.)*
