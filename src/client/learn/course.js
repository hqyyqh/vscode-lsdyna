// Shared by the in-extension Interactive Guide and offline user guide previews.
// Tokens inside copy: [[Key]] renders a keycap, `code` renders monospace text.
const stations = [
    {
        id: 'assemble',
        chapter: 1,
        zh: {
            short: '主控与路径补全',
            title: '主控文件与路径补全',
            summary: '扫描 *INCLUDE，补全缺失路径，悬停预览子文件',
            doneNote: '引用树已全部解析。文件较长时，在编辑区右键「LS-DYNA 折叠」（或按 [[Ctrl+K Ctrl+0]] / [[Ctrl+K Ctrl+J]]）可一键折叠/展开关键字块与注释。',
            action: '扫描引用树',
            altAction: '预览 barrier.k',
        },
        en: {
            short: 'Includes',
            title: 'Master deck & path completion',
            summary: 'Scan *INCLUDE files, complete missing paths, and preview submodels on hover',
            doneNote: 'Include tree resolved. Right-click LS-DYNA Folding (or press [[Ctrl+K Ctrl+0]] / [[Ctrl+K Ctrl+J]]) anytime to fold or unfold keyword blocks and comments.',
            action: 'Scan Include Tree',
            altAction: 'Preview barrier.k',
        },
        action: 'scan',
        altAction: 'hover-inc',
        tasks: [
            {
                id: 'scan',
                zh: ['先点左侧「引用文件树」右上角 $(refresh)（或下方按钮）扫描 `main.k`，找不到的文件会标黄提示 $(warning)（格式报错才标红）。', '扫描引用树'],
                en: ['Click $(refresh) in the Include Tree header (or the link below) to scan `main.k`; missing files show a yellow $(warning) warning (red marks format errors).', 'Scan Include Tree'],
            },
            {
                id: 'repair',
                zh: ['把第 27 行的 `missing-curves.k` 删掉，敲 `/` 浏览文件（或连续输入 `cur` 触发名称补全）选 `curves.k`，按 [[Ctrl+S]] 保存后再点 $(refresh) 扫一次。', '补全并修复路径'],
                en: ['Delete `missing-curves.k` on line 27, type `/` to browse files (or type `cur` for name completion) and pick `curves.k`, press [[Ctrl+S]] to save, then click $(refresh) again.', 'Complete & repair path'],
            },
            {
                id: 'hover-inc',
                zh: ['把鼠标停在第 11 行 `barrier.k` 上，可点 $(split-horizontal) 分屏打开，或点 $(ellipsis) 展开预览内容。', '悬停预览子文件'],
                en: ['Hover over `barrier.k` on line 11, then click $(split-horizontal) to open beside or $(ellipsis) to preview lines.', 'Hover include preview'],
            },
        ],
    },
    {
        id: 'curve',
        chapter: 2,
        zh: {
            short: '曲线与跨文件追踪',
            title: '载荷曲线与跨文件追踪',
            summary: '悬停查看 *DEFINE_CURVE 曲线图，在侧栏追踪并排对照',
            doneNote: '对象引用按字段语义查找，不会混入注释里的 2010。',
            action: '悬停看曲线 201',
            altAction: '查 201 引用',
        },
        en: {
            short: 'Curves',
            title: 'Load curve preview & tracing',
            summary: 'Hover to plot *DEFINE_CURVE inline, then trace and open it side by side',
            doneNote: 'Entity References follows field semantics and skips comment decoy 2010.',
            action: 'Hover curve 201',
            altAction: 'Find 201 refs',
        },
        action: 'hover-curve',
        altAction: 'query',
        tasks: [
            {
                id: 'kw-scope',
                zh: ['在左侧「关键字索引」标题栏点 $(file) 切到「整个工程」（切换后会显示 $(files)），跨文件浏览卡片。', '切到整工程范围'],
                en: ['Click $(file) in the Keyword Index header and choose Project scope (switches to $(files)) to browse cards across files.', 'Project scope'],
            },
            {
                id: 'hover-curve',
                zh: ['把鼠标停在 `loads.k` 的 `201` 上，会直接画出速度曲线图（点悬停栏 $(info) 可切换字段说明）。', '悬停查看曲线图'],
                en: ['Hover over `201` in `loads.k` to view the velocity curve plot (click $(info) in the hover bar for field help).', 'Hover curve plot'],
            },
            {
                id: 'split',
                zh: ['光标放在 `201` 上，点「对象引用」标题栏的 $(search) 直接按 [[Enter]]（或点下方「查 201 引用」），再点结果右上角高亮的 $(split-horizontal) 把 `curves.k` 并排打开。', '并排打开曲线文件'],
                en: ['With the cursor on `201`, click $(search) in the Entity References header and press [[Enter]] (or click Find 201 refs below), then click the highlighted $(split-horizontal) icon on the right to open `curves.k` beside it.', 'Open curve beside'],
            },
        ],
    },
    {
        id: 'edit',
        chapter: 3,
        zh: {
            short: '补全与定宽编辑',
            title: '卡片补全与定宽编辑',
            summary: '补全 $# 表头和字段枚举，定宽修改时不带偏右侧列',
            doneNote: 'Delete 会在当前列自动补满 10 个空格，右侧字段位置保持不变。',
            action: '定位到卡片行',
            altAction: '查看 VAD 枚举',
        },
        en: {
            short: 'Edit & Complete',
            title: 'Card completions & fixed-width edit',
            summary: 'Complete $# headers and field enums; edit fixed columns without shifting',
            doneNote: 'Delete pads 10 spaces inside the cell so columns to the right stay in place.',
            action: 'Focus card row',
            altAction: 'Pick VAD enum',
        },
        action: 'focus',
        altAction: 'enum',
        tasks: [
            {
                id: 'header',
                zh: ['在 `curves.k` 的 `*DEFINE_CURVE` 下面插空行敲 `$#`（没弹出可按 [[Ctrl+Space]]），补全对齐的字段表头。', '补全 $# 表头'],
                en: ['Insert a blank line below `*DEFINE_CURVE` in `curves.k` and type `$#` (press [[Ctrl+Space]] if needed) for aligned field headers.', 'Complete $# header'],
            },
            {
                id: 'enum',
                zh: ['在 `loads.k` 悬停 `VAD`（`0`）点悬停框里的 $(list-selection)（或点下方「查看 VAD 枚举」），查看 `0` 速度、`2` 位移等官方取值。', '查看官方枚举'],
                en: ['Hover `VAD` (`0`) in `loads.k` and click $(list-selection) (or Pick VAD enum below) to inspect official choices (`0` velocity, `2` displacement).', 'Check field enum'],
            },
            {
                id: 'fixed',
                zh: ['点下方「定位到卡片行」选中 `SFA`，按一次 [[Tab]] 跳到 `SFO`，按 [[Delete]] 补空后直接输入 `1.2`，右侧 `0.0` 不会串位。', '定宽修改 SFO'],
                en: ['Click Focus card row below, press [[Tab]] once to select `SFO`, press [[Delete]] to clear with spaces, and type `1.2`.', 'Edit SFO safely'],
            },
        ],
    },
    {
        id: 'manager',
        chapter: 3,
        zh: {
            short: '关键字管理器',
            title: '关键字管理器',
            summary: '切换 _ID 选项，在表格里改值并预览差异后写回',
            doneNote: '修改已写回 loads.k。在编辑区右键「对比 → 对比：相对打开时的改动」可随时核对本次改了哪些行。',
            action: '打开管理器',
            altAction: '复查曲线 201',
        },
        en: {
            short: 'Manager',
            title: 'Keyword Manager',
            summary: 'Switch to _ID, edit fields in a table, review the preview, then apply',
            doneNote: 'Changes are written to loads.k. Right-click Compare → Diff: Changes Since Opened anytime to inspect what changed.',
            action: 'Open Manager',
            altAction: 'Check curve 201',
        },
        action: 'manager',
        altAction: 'query',
        tasks: [
            {
                id: 'open',
                zh: ['在 `loads.k` 悬停 `*BOUNDARY_PRESCRIBED_MOTION_RIGID` 点 $(settings-gear)（或右键 / 点下方按钮）打开关键字管理器。', '打开管理器'],
                en: ['Hover `*BOUNDARY_PRESCRIBED_MOTION_RIGID` in `loads.k` and click $(settings-gear) (or use the link below) to open Keyword Manager.', 'Open Manager'],
            },
            {
                id: 'stage',
                zh: ['点顶部 `ID` 选 `ID` 切为 `_ID`，把表格里的 `SF` 改成 `1.2` 后按 [[Enter]] 或点到框外看修改预览。', '切换选项并改值'],
                en: ['Click `ID` at the top to switch to `_ID`, set `SF` to `1.2`, then press [[Enter]] or click outside to review the preview.', 'Switch option & stage'],
            },
            {
                id: 'apply',
                zh: ['确认下方修改预览没问题后，点右下角蓝色「应用」写回 `loads.k`。', '应用修改'],
                en: ['Review the change preview below, then click Apply at the bottom right to write to `loads.k`.', 'Apply changes'],
            },
            {
                id: 'verify-curve',
                zh: ['点「复查曲线 201」，核对项目中的定义在 `curves.k`，引用在 `loads.k` 的 LCID 字段。', '核对曲线引用'],
                en: ['Select Check curve 201. In the project results, verify the definition in `curves.k` and the LCID reference in `loads.k`.', 'Check the curve reference'],
            },
        ],
    },
    {
        id: 'params',
        chapter: 4,
        zh: {
            short: '参数与格式检查',
            title: '参数检查与格式纠错',
            summary: '悬停看 &shift 算值、跳转定义，清理常见格式错误',
            doneNote: '本地检查能提前拦截常见格式问题，但仍不能替代求解器验证。',
            action: '悬停看 &shift',
            altAction: '去 check.k 改错',
        },
        en: {
            short: 'Params & Checks',
            title: 'Parameters & format checks',
            summary: 'Hover &shift for its resolved value, jump to definition, and fix format errors',
            doneNote: 'Local checks catch common format issues early, though they do not replace solver runs.',
            action: 'Hover &shift',
            altAction: 'Open check.k',
        },
        action: 'hover-param',
        altAction: 'trap',
        tasks: [
            {
                id: 'hover-param',
                zh: ['在 `transform.k` 把鼠标停在 `&shift` 上，看它从 `main.k` 算出的值 `150`（平时敲 `&` 可补全参数）。', '悬停看算值'],
                en: ['Hover over `&shift` in `transform.k` to see its resolved value `150` (typing `&` completes parameters).', 'Hover value'],
            },
            {
                id: 'jump-param',
                zh: ['在 `&shift` 上按 [[F12]]（或点悬停「转到定义」）跳回 `main.k`；左侧「参数」面板 $(symbol-variable) 可总览算值、点 $(group-by-ref-type) 按文件分组，右键或按 [[F2]] 预览跨文件改名。', '跳转定义'],
                en: ['Press [[F12]] on `&shift` (or Go to Definition) to jump to `main.k`; the left Parameters view $(symbol-variable) lists values, groups by file via $(group-by-ref-type), and renames across files via right-click or [[F2]].', 'Go to definition'],
            },
            {
                id: 'fix-blank',
                zh: ['点下方「去 check.k 改错」，删掉第 5 行的空续行后报错消失（空行敲 `*` 可补全关键字模板）。', '修复空续行'],
                en: ['Click Open check.k below and delete blank line 5 to clear the format error (type `*` on a blank line for keyword templates).', 'Fix blank line'],
            },
        ],
    },
];

// Dynamically unlocked ONLY when a valid local LS-DYNA manual pack is configured.
const manualStation = {
    id: 'manual',
    chapter: 5,
    zh: {
        short: '本地官方手册',
        title: '本地官方手册',
        summary: '从关键字悬停或侧栏直接打开已配置的本地手册章节',
        doneNote: '已在本地检测到手册包，平时悬停任意关键字都可以直接跳去查阅。',
        action: '打开 *CONTROL_TERMINATION 手册',
        altAction: '悬停看手册入口',
    },
    en: {
        short: 'Manuals',
        title: 'Local official manuals',
        summary: 'Jump from keyword hover or the sidebar straight to your local manual pack',
        doneNote: 'Local manual pack is ready; hover any keyword anytime to open its section.',
        action: 'Open *CONTROL_TERMINATION Manual',
        altAction: 'Hover keyword link',
    },
    action: 'manual-open',
    altAction: 'hover-manual',
    tasks: [
        {
            id: 'hover-kw',
            zh: ['把鼠标停在 `main.k` 的 `*CONTROL_TERMINATION` 上，可以看到 $(book) 手册跳转入口。', '悬停看入口'],
            en: ['Hover `*CONTROL_TERMINATION` in `main.k` to see the $(book) manual link.', 'Hover manual link'],
        },
        {
            id: 'open-manual',
            zh: ['点悬停框里的 $(book)（或下方按钮）打开内置手册阅读器，查看这张卡片的完整说明。', '打开手册'],
            en: ['Click $(book) in the hover bar (or the link below) to open the Manual Reader and inspect the full card specification.', 'Open Manual Reader'],
        },
    ],
};

function activeStations(hasManual) {
    return hasManual ? [...stations, manualStation] : stations;
}

const shortcuts = [
    { keys: 'Tab / Shift+Tab', zh: '对齐当前字段并跳到下 / 上一个定宽字段', en: 'Align and move to the next / previous fixed-width field' },
    { keys: 'Delete / Backspace', zh: '清空当前字段并自动补空格，不带偏右侧列', en: 'Clear the cell with spaces so right columns stay aligned' },
    { keys: 'Ctrl+K Ctrl+I', zh: '用键盘触发当前位置的悬停预览（曲线图 / 字段 / 参数）', en: 'Show inline hover preview at the cursor (curve / field / parameter)' },
    { keys: '* / $# / &', zh: '分别触发关键字模板、字段表头注释和参数补全', en: 'Trigger keyword template, field header comment, or parameter completion' },
    { keys: 'Ctrl+/', zh: '切换 LS-DYNA 行注释（$）', en: 'Toggle LS-DYNA `$` line comments' },
    { keys: 'F12 / Shift+F12', zh: '跳到参数或引用定义 / 查找全部引用', en: 'Go to definition / find all references' },
    { keys: 'F2', zh: '跨文件重命名参数（先预览再确认）', en: 'Rename parameter across files with preview' },
    { keys: 'Ctrl+Alt+Down / Ctrl+Alt+Up', zh: '跳到下 / 上一个关键字块', en: 'Jump to the next / previous keyword block' },
    { keys: 'Ctrl+K Ctrl+0 / Ctrl+K Ctrl+J', zh: '折叠 / 展开全部关键字块（编辑区右键「LS-DYNA 折叠」可折叠当前块或注释）', en: 'Fold / unfold all keyword blocks (right-click LS-DYNA Folding for current block or comments)' },
    { keys: 'Alt+F5 / Shift+Alt+F5', zh: '在行号旁的变更标记间跳转（编辑区右键「对比」可对照打开时状态或另一个文件）', en: 'Jump between gutter change marks (right-click Compare to diff since opened or against another file)' },
];

const extras = [
    {
        zh: ['关键字块与注释折叠', '在编辑区右键「LS-DYNA 折叠」，可折叠当前关键字块、全部关键字块或注释与加密段，长文件浏览更清爽。'],
        en: ['Keyword & Comment Folding', 'Right-click LS-DYNA Folding in the editor to fold the current block, all keyword blocks, or comments and encrypted sections.'],
    },
    {
        zh: ['修改对比与回溯', '行号旁会标记未保存与已保存的改动；编辑区右键「对比」可对比打开时的初始状态、未保存改动或另一个文件。'],
        en: ['Change Diff & Compare', 'Gutter marks track unsaved and saved edits; right-click Compare to diff since opened, unsaved changes, or another file.'],
    },
    {
        zh: ['大文件只读查看器', '查看几十到数百 MB 的网格或 `dynain` 文件时，用只读视图跳行和搜索，不会卡住编辑器。'],
        en: ['Large File Viewer', 'Browse, jump, and search large mesh or `dynain` files read-only without slowing down the editor.'],
    },
    {
        zh: ['本地官方手册', '如果你本地持有官方 PDF 手册包，在侧栏「手册」指定目录后即可按关键字直达章节和页码。'],
        en: ['Local Official Manuals', 'Point the Manuals view to your licensed LS-DYNA PDF pack for keyword lookup and page jumps.'],
    },
];

module.exports = { stations, manualStation, activeStations, shortcuts, extras };
