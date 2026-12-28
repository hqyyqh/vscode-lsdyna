import { randomBytes } from 'node:crypto';
import course = require('./course');
import type { Progress } from './practice';

export type PageMode = 'home' | 'tour' | 'shortcuts';

const escapeHtml = (value: string): string =>
    value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const richText = (raw: string): string => escapeHtml(raw)
    .replace(/\[\[([^\]]+)\]\]/g, '<kbd>$1</kbd>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');

const style = `
*{box-sizing:border-box}
body{
  margin:0;padding:0;
  color:var(--vscode-foreground);
  background:var(--vscode-editor-background);
  font:var(--vscode-font-size)/1.6 var(--vscode-font-family);
  overflow-wrap:anywhere;
}
main{max-width:720px;margin:0 auto;padding:36px 28px 48px}
header{margin-bottom:24px}
h1{margin:0 0 8px;font-size:22px;font-weight:600;line-height:1.3;letter-spacing:-.01em}
h2{margin:28px 0 8px;font-size:13px;font-weight:600;color:var(--vscode-descriptionForeground)}
p.desc{margin:0 0 18px;color:var(--vscode-descriptionForeground)}
.actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
button,input{font:inherit;color:inherit;border-radius:4px}
button{
  padding:6px 14px;cursor:pointer;line-height:1.4;
  border:1px solid var(--vscode-button-border,var(--vscode-panel-border,transparent));
  background:var(--vscode-button-secondaryBackground);
  color:var(--vscode-button-secondaryForeground);
}
button:hover{background:var(--vscode-button-secondaryHoverBackground,var(--vscode-list-hoverBackground))}
button.primary{
  background:var(--vscode-button-background);
  color:var(--vscode-button-foreground);
  border-color:var(--vscode-button-border,transparent);
  font-weight:500;
}
button.primary:hover{background:var(--vscode-button-hoverBackground)}
button.link{background:transparent;border-color:transparent;color:var(--vscode-textLink-foreground);padding:4px 6px}
button.link:hover{background:var(--vscode-list-hoverBackground)}
:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:1px}
.list{border-top:1px solid var(--vscode-panel-border,rgba(128,128,128,.2));margin-top:8px}
.row{
  width:100%;display:grid;grid-template-columns:24px minmax(0,1fr) auto;align-items:baseline;gap:10px;
  padding:11px 8px;text-align:left;background:transparent;border:0;border-radius:0;
  border-bottom:1px solid var(--vscode-panel-border,rgba(128,128,128,.2));
  color:var(--vscode-foreground);
}
.row:hover{background:var(--vscode-list-hoverBackground)}
.row .num{font-family:var(--vscode-editor-font-family,monospace);color:var(--vscode-descriptionForeground);font-size:.92em}
.row .title{font-weight:600;display:block}
.row .sub{color:var(--vscode-descriptionForeground);font-size:.92em;display:block;margin-top:2px}
.row .go{color:var(--vscode-descriptionForeground);font-size:1.1em}
.row.done .num{color:var(--vscode-testing-iconPassed,var(--vscode-textLink-foreground));font-weight:600}
.info-row{
  padding:10px 4px;border-bottom:1px solid var(--vscode-panel-border,rgba(128,128,128,.2));
}
.info-row strong{display:block;font-weight:600;margin-bottom:2px}
.info-row p{margin:0;color:var(--vscode-descriptionForeground);font-size:.92em}
.top-nav{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:20px}
.sc-search{
  width:100%;padding:7px 10px;margin:0 0 12px;
  border:1px solid var(--vscode-input-border,var(--vscode-panel-border));
  background:var(--vscode-input-background);color:var(--vscode-input-foreground);
}
.sc-row{
  display:grid;grid-template-columns:minmax(150px,auto) minmax(0,1fr);align-items:baseline;gap:14px;
  padding:9px 4px;border-bottom:1px solid var(--vscode-panel-border,rgba(128,128,128,.2));
}
.sc-row[hidden]{display:none}
.sc-keys{white-space:nowrap}
kbd{
  display:inline-block;padding:1px 5px;margin:0 1px;
  font:500 .86em/1.4 var(--vscode-editor-font-family,monospace);
  border-radius:3px;border:1px solid var(--vscode-panel-border,rgba(128,128,128,.35));
  background:var(--vscode-textCodeBlock-background,transparent);
}
code{
  padding:1px 4px;border-radius:3px;
  font:500 .9em/1.4 var(--vscode-editor-font-family,monospace);
  background:var(--vscode-textCodeBlock-background,rgba(128,128,128,.12));
}
.status{margin:12px 0 0;color:var(--vscode-descriptionForeground);font-size:.92em}
.status:empty{display:none}
@media(max-width:540px){main{padding:20px 16px}.sc-row{grid-template-columns:1fr;gap:4px}}
`;

const btn = (action: string, label: string, cls = '') =>
    `<button type="button" data-action="${action}" class="${cls}">${escapeHtml(label)}</button>`;

function renderHome(zh: boolean, resume: Progress | undefined, status: string, hasManual: boolean): string {
    const t = (cn: string, en: string) => zh ? cn : en;
    const list = course.activeStations(hasManual);
    const resumeIdx = resume && resume.station < list.length ? resume.station : -1;
    const actions = resumeIdx >= 0
        ? btn('resume', t(`继续第 ${resumeIdx + 1} 步`, `Resume step ${resumeIdx + 1}`), 'primary')
            + btn('fresh', t('重新开始', 'Start fresh'))
            + btn('shortcuts', t('快捷键', 'Shortcuts'), 'link')
        : btn('start:0', t('开始练习', 'Start practice'), 'primary')
            + btn('shortcuts', t('快捷键', 'Shortcuts'), 'link');

    const rows = list.map((s: any, i: number) => {
        const copy = s[zh ? 'zh' : 'en'];
        const done = resume && (resume.completed[s.id] || []).length >= s.tasks.length;
        return `<button type="button" class="row${done ? ' done' : ''}" data-action="start:${i}">
            <span class="num">${done ? '✓' : `${i + 1}.`}</span>
            <span><span class="title">${escapeHtml(copy.title)}</span><span class="sub">${richText(copy.summary)}</span></span>
            <span class="go" aria-hidden="true">›</span>
        </button>`;
    }).join('');

    return `<header>
        <h1>${t('DynaSense 上手练习', 'DynaSense Practice')}</h1>
        <p class="desc">${t(
            '用一套简化的刚性壁障算例，在当前窗口实际试一遍常用操作。练习文件单独存放，不会改动你的模型。',
            'Walk through common workflows on a small rigid-barrier deck right in this window. Practice files stay isolated and never touch your models.',
        )}</p>
        <div class="actions">${actions}</div>
        ${status}
    </header>
    <section>
        <h2>${t('练习内容（点任意一项可直接开始）', 'Steps (select any step to jump in)')}</h2>
        <div class="list" data-count="${list.length}">${rows}</div>
    </section>`;
}

function renderComplete(zh: boolean, progress: Progress, status: string, hasManual: boolean): string {
    const t = (cn: string, en: string) => zh ? cn : en;
    const list = course.activeStations(hasManual);
    const rows = list.map((s: any, i: number) => {
        const copy = s[zh ? 'zh' : 'en'];
        const ok = (progress.completed[s.id] || []).length >= s.tasks.length;
        return `<button type="button" class="row${ok ? ' done' : ''}" data-action="jump:${i}">
            <span class="num">${ok ? '✓' : '○'}</span>
            <span><span class="title">${escapeHtml(copy.title)}</span><span class="sub">${richText(copy.summary)}</span></span>
            <span class="go" aria-hidden="true">›</span>
        </button>`;
    }).join('');
    const more = course.extras.map((ex: any) => {
        const [title, desc] = ex[zh ? 'zh' : 'en'];
        return `<div class="info-row"><strong>${escapeHtml(title)}</strong><p>${richText(desc)}</p></div>`;
    }).join('');

    return `<header>
        <h1>${t('练习已完成', 'Practice complete')}</h1>
        <p class="desc">${t('常用流程都走过一遍了，点下面任意一步可以随时重温。', 'You covered the main workflows. Select any step below to revisit it anytime.')}</p>
        <div class="actions">
            ${btn('shortcuts', t('查看快捷键', 'Shortcuts'), 'primary')}
            ${btn('home', t('返回目录', 'Back to overview'))}
            ${btn('exit', t('关闭', 'Close'), 'link')}
        </div>
        ${status}
    </header>
    <section>
        <h2>${t('已完成步骤', 'Completed steps')}</h2>
        <div class="list">${rows}</div>
    </section>
    <section>
        <h2>${t('平时按需用到的功能', 'Other tools when you need them')}</h2>
        <div class="list">${more}</div>
    </section>`;
}

function renderShortcuts(zh: boolean, inTour: boolean): string {
    const t = (cn: string, en: string) => zh ? cn : en;
    const rows = course.shortcuts.map((sc: any) => {
        const keys = sc.keys.split(' / ').map((k: string) => `<kbd>${escapeHtml(k)}</kbd>`).join(' / ');
        return `<div class="sc-row" data-sc><span class="sc-keys">${keys}</span><span>${richText(sc[zh ? 'zh' : 'en'])}</span></div>`;
    }).join('');
    return `<div class="top-nav">
        <h1>${t('常用快捷键', 'Shortcuts')}</h1>
        ${btn(inTour ? 'backToTour' : 'home', t('返回', 'Back'))}
    </div>
    <input class="sc-search" id="sc-filter" type="search" placeholder="${t('筛选 Tab、F12、注释、补全…', 'Filter by Tab, F12, comment, completion…')}" aria-label="${t('筛选快捷键', 'Filter shortcuts')}">
    <div class="list">${rows}</div>
    <p class="status" id="sc-empty" hidden>${t('没有匹配的快捷键。', 'No matching shortcuts.')}</p>`;
}

function clientScript(revision: number): string {
    return `
    const api=acquireVsCodeApi();
    document.addEventListener('click',e=>{
      const b=e.target.closest('button[data-action]');
      if(b)api.postMessage({action:b.dataset.action,revision:${revision}});
    });
    const filter=document.getElementById('sc-filter');
    if(filter)filter.oninput=()=>{
      const q=filter.value.trim().toLowerCase();let n=0;
      document.querySelectorAll('[data-sc]').forEach(el=>{const ok=!q||el.textContent.toLowerCase().includes(q);el.hidden=!ok;if(ok)n++;});
      const em=document.getElementById('sc-empty');if(em)em.hidden=n>0;
    };`;
}

export function page(
    zh: boolean,
    revision: number,
    mode: PageMode = 'home',
    progress?: Progress,
    resume?: Progress,
    message = '',
    hasManual = false,
): string {
    const nonce = randomBytes(16).toString('hex');
    const status = `<p class="status" role="status">${escapeHtml(message)}</p>`;
    const body = mode === 'shortcuts'
        ? renderShortcuts(zh, Boolean(progress))
        : mode === 'tour' && progress
            ? renderComplete(zh, progress, status, hasManual)
            : renderHome(zh, resume, status, hasManual);
    return `<!doctype html><html lang="${zh ? 'zh-CN' : 'en'}"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
        <style nonce="${nonce}">${style}</style></head>
        <body><main>${body}</main>
        <script nonce="${nonce}">${clientScript(revision)}</script></body></html>`;
}
