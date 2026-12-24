'use strict';

/** CSS styles for the ManualSidebarProvider webview. */

const SIDEBAR_BASE_CSS = String.raw`
html, body { height: 100%; box-sizing: border-box; }
* { box-sizing: border-box; }
body {
  color: var(--vscode-foreground);
  background: var(--vscode-sideBar-background, transparent);
  display: flex; flex-direction: column;
  font-family: var(--vscode-font-family); font-size: var(--vscode-font-size);
  margin: 0; overflow: hidden; padding: 6px 0;
}
html { scrollbar-color: auto; scrollbar-width: auto; }
::-webkit-scrollbar { width: 8px; height: 8px; }
::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
::-webkit-scrollbar-thumb { border-radius: 0; background: var(--vscode-scrollbarSlider-background); }
::-webkit-scrollbar-thumb:hover { background: var(--vscode-scrollbarSlider-hoverBackground); }
::-webkit-scrollbar-thumb:active { background: var(--vscode-scrollbarSlider-activeBackground); }
body > :not(#toc):not(.search-panel) { margin-left: 8px; margin-right: 8px; }
#toc, .search-results { padding: 0 8px; }
.search-status { grid-column: 1 / -1; }
body:has(#search-panel[hidden]) .search-status { display: none; }
button, input { font: inherit; color: inherit; }
button { cursor: pointer; }
[hidden] { display: none !important; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
button:focus-visible, input:focus-visible, summary:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
@media (max-width: 205px) {
  .search-bar .search-input-wrap { grid-column: 1 / -1; }
  .search-bar .search-mode-btn { justify-self: start; }
  .search-bar .search-status.count { grid-column: 2; max-width: 52vw; padding: 0; }
}
.search-bar { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 4px; flex: 0 0 auto; margin-bottom: 6px; }
.search-input-wrap { display: flex; align-items: center; gap: 5px; width: 100%; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, transparent)); border-radius: 4px; background: var(--vscode-input-background); padding: 1px 2px 1px 6px; min-height: 28px; }
.search-input-wrap:focus-within { border-color: var(--vscode-focusBorder); box-shadow: 0 0 0 1px var(--vscode-focusBorder); }
.sidebar-icon { display: inline-block; width: 16px; height: 16px; background-color: currentColor; flex: 0 0 auto; mask-position: center; mask-size: contain; mask-repeat: no-repeat; }
.search-bar input { width: 0; flex: 1 1 auto; min-width: 0; background: transparent; border: 0; outline: 0; color: var(--vscode-input-foreground); min-height: 24px; padding: 1px 0; }
.search-bar input::placeholder { color: var(--vscode-input-placeholderForeground); }
#search-clear { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 24px; width: 24px; height: 24px; padding: 0; background: transparent; border: 0; border-radius: 3px; }
#search-clear:hover { background: var(--vscode-toolbar-hoverBackground); }
.search-mode-btn { display: inline-flex; align-items: center; justify-content: center; height: 28px; padding: 0 7px; white-space: nowrap; flex: 0 0 auto; font-size: .85em; border-radius: 4px; background: transparent; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, transparent)); color: var(--vscode-descriptionForeground); }
.search-mode-btn:hover { background: var(--vscode-toolbar-hoverBackground); color: var(--vscode-foreground); }
.search-mode-btn[aria-pressed="true"] { background: var(--vscode-inputOption-activeBackground, var(--vscode-toolbar-hoverBackground)); border-color: var(--vscode-inputOption-activeBorder, var(--vscode-focusBorder, transparent)); color: var(--vscode-inputOption-activeForeground, var(--vscode-foreground)); font-weight: 500; }
.current-keyword { flex: 0 0 auto; margin-bottom: 6px; border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-contrastBorder, transparent)); padding-bottom: 5px; }
.current-keyword__btn { display: flex; align-items: center; gap: 6px; width: 100%; background: transparent; border: 0; border-radius: 3px; padding: 4px 5px; text-align: left; line-height: 1.35; }
.current-keyword__btn:hover { background: var(--vscode-list-hoverBackground); }
.current-keyword__label { flex: 0 0 auto; font-size: .8em; color: var(--vscode-descriptionForeground); }
.current-keyword__name { flex: 1 1 auto; min-width: 0; font-family: var(--vscode-editor-font-family, monospace); font-size: .9em; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.current-keyword__meta { flex: 0 0 auto; font-size: .8em; color: var(--vscode-descriptionForeground); white-space: nowrap; }
.volume, .chapter, .recent { margin: 0; }
.recent { margin-bottom: 4px; padding-bottom: 4px; border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-contrastBorder, transparent)); }
.volume__summary, .chapter__summary, .recent__summary { display: flex; align-items: flex-start; gap: 4px; cursor: pointer; list-style: none; padding: 3px 4px; border-radius: 2px; line-height: 1.45; user-select: none; }
.summary-text { flex: 1 1 auto; min-width: 0; overflow-wrap: break-word; word-break: normal; }
.volume__summary::-webkit-details-marker, .chapter__summary::-webkit-details-marker, .recent__summary::-webkit-details-marker, .result-group__header::-webkit-details-marker { display: none; }
.volume[open] > .volume__summary::before, .chapter[open] > .chapter__summary::before, .recent[open] > .recent__summary::before, .result-group[open] > .result-group__header::before { transform: rotate(90deg); }
.volume__summary:hover, .chapter__summary:hover, .recent__summary:hover, .result-group__header:hover { background: var(--vscode-list-hoverBackground); }
.recent__summary { font-size: .9em; font-weight: 600; color: var(--vscode-descriptionForeground); }
.volume__summary { font-weight: 500; }
.volume__body { padding-bottom: 3px; }
.chapter__summary { padding-left: 12px; }
.chapter__count { flex: 0 0 auto; margin-left: auto; padding-left: 8px; color: var(--vscode-descriptionForeground); font-size: .82em; font-variant-numeric: tabular-nums; opacity: .85; }
.chapter__sections { padding: 0 0 3px 6px; }
.recent__list { padding: 1px 0 2px; }
.section-row { position: relative; display: flex; align-items: center; min-height: 24px; border-radius: 2px; --row-bg: var(--vscode-sideBar-background, transparent); }
.section-row:hover { background: var(--vscode-list-hoverBackground); --row-bg: var(--vscode-list-hoverBackground); }
.section-row.active { background: var(--vscode-list-inactiveSelectionBackground); color: var(--vscode-list-inactiveSelectionForeground, var(--vscode-foreground)); --row-bg: var(--vscode-list-inactiveSelectionBackground); }
body.has-focus .section-row.active { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); --row-bg: var(--vscode-list-activeSelectionBackground); }
.section { background: transparent; border: 0; border-radius: 2px; display: flex; align-items: baseline; gap: 6px; line-height: 1.4; padding: 3px 6px 3px 22px; text-align: left; width: 100%; min-width: 0; }
.section--single { padding-left: 14px; }
.section[data-indent="1"] { padding-left: 32px; }
.section[data-indent="2"] { padding-left: 42px; }
.section__text { flex: 1 1 auto; min-width: 0; overflow-wrap: break-word; }
.section__badge { flex: 0 0 auto; font-size: .78em; color: var(--vscode-descriptionForeground); border: 1px solid var(--vscode-widget-border, var(--vscode-contrastBorder, transparent)); border-radius: 3px; padding: 0 4px; line-height: 1.35; }
.section-row.active .section__badge { color: inherit; border-color: currentColor; opacity: .8; }
.recent-item { display: flex; align-items: baseline; gap: 6px; width: 100%; background: transparent; border: 0; border-radius: 2px; padding: 3px 6px 3px 16px; text-align: left; line-height: 1.4; }
.recent-item__title { flex: 1 1 auto; min-width: 0; overflow-wrap: break-word; font-family: var(--vscode-editor-font-family, monospace); font-size: .92em; }
.recent-item__vol { flex: 0 0 auto; font-size: .8em; color: var(--vscode-descriptionForeground); white-space: nowrap; transition: opacity 100ms ease; }
.section-row:has(.row-actions):hover .recent-item__vol, .section-row:has(.row-actions):focus-within .recent-item__vol { opacity: 0; }
.section-row.active .recent-item__vol { color: inherit; opacity: .85; }
@media (max-width: 215px) {
  .current-keyword__btn { display: grid; grid-template-columns: minmax(0, 1fr) auto 16px; gap: 2px 6px; }
  .current-keyword__label { grid-area: 1 / 1; overflow-wrap: anywhere; }
  .current-keyword__name { grid-area: 2 / 1 / 3 / 3; white-space: normal; overflow-wrap: anywhere; }
  .current-keyword__meta { grid-area: 1 / 2 / 2 / 4; max-width: 12ch; justify-self: end; }
  .current-keyword__btn .arrow-icon { grid-area: 2 / 3; justify-self: end; }
}
@media (max-width: 205px) {
  .recent-item { flex-direction: column; gap: 1px; }
  .recent-item__title, .recent-item__vol { max-width: 100%; }
}
.empty { color: var(--vscode-descriptionForeground); line-height: 1.6; padding: 8px; }
.load-error { margin: 0; padding: 4px 8px; }
.retry-load, .configure-pack, .search-retry, .search-expand-excerpts { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: 1px solid var(--vscode-contrastBorder, transparent); border-radius: 2px; padding: 4px 10px; white-space: normal; }
.retry-load:hover, .configure-pack:hover, .search-retry:hover, .search-expand-excerpts:hover { background: var(--vscode-button-hoverBackground); }
.configure-pack, .retry-load { align-self: flex-start; margin: 0 8px 8px; }
.search-retry, .search-expand-excerpts { align-self: flex-start; margin: 2px 8px 6px; }
.search-panel { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; }
.search-panel[hidden] { display: none !important; }
.search-status:not(.sr-only) { flex: 0 0 auto; color: var(--vscode-descriptionForeground); font-size: .85em; line-height: 1.45; padding: 2px 4px 6px; overflow-wrap: anywhere; }
.search-results { flex: 1 1 auto; min-height: 0; overflow: auto; }
.search-results[aria-busy="true"] { opacity: .6; }
.result-section-label { font-size: .8em; font-weight: 600; color: var(--vscode-descriptionForeground); padding: 8px 4px 3px; letter-spacing: .02em; border-top: 1px solid var(--vscode-contrastBorder, color-mix(in srgb, currentColor 30%, transparent)); }
.result-group__header { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; gap: 4px; list-style: none; cursor: pointer; padding: 5px 4px; background: var(--vscode-sideBarSectionHeader-background, var(--vscode-sideBar-background)); border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-contrastBorder, transparent)); }
.result-group__title { flex: 1; min-width: 0; overflow-wrap: break-word; font-size: .85em; font-weight: 600; }
.result-group__count { flex: 0 0 auto; margin-left: auto; padding-left: 6px; color: var(--vscode-descriptionForeground); font-size: .82em; font-variant-numeric: tabular-nums; }
.result-row { position: relative; border-radius: 2px; }
.result-row:has(small), .result-row:has(small) + .result-row { border-top: 1px solid var(--vscode-contrastBorder, color-mix(in srgb, currentColor 16%, transparent)); border-radius: 0; }
.result-section-label + .result-row, .result-group__header + .result-row { border-top: 0; }
.result-row:not(.active):hover, .result-row:not(.active):focus-within { background: var(--vscode-list-hoverBackground); color: var(--vscode-list-hoverForeground, var(--vscode-foreground)); }
.result-row.keyboard-active:not(.active) { background: var(--vscode-list-hoverBackground); box-shadow: inset 2px 0 var(--vscode-focusBorder); }
.result-row.active { background: var(--vscode-list-inactiveSelectionBackground); color: var(--vscode-list-inactiveSelectionForeground, var(--vscode-foreground)); outline: 1px solid var(--vscode-contrastActiveBorder, transparent); outline-offset: -1px; }
body.has-focus .result-row.active { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); }
.search-result { background: transparent; border: 0; display: block; line-height: 1.4; padding: 5px 6px; text-align: left; width: 100%; }
.search-result:has(small) { padding-block: 6px; }
.search-result strong { display: block; font-family: var(--vscode-font-family); font-weight: 500; overflow-wrap: anywhere; }
.search-result .result-keyword { font-family: var(--vscode-editor-font-family, monospace); font-size: .92em; }
.search-result strong.result-keyword { font-weight: 600; }
.search-result small { display: block; color: var(--vscode-descriptionForeground); font-size: .9em; margin: 2px 0 0 11px; overflow-wrap: anywhere; }
.search-result .result-source { font-size: .85em; }
.result-exact { display: inline-block; margin-inline-start: 6px; padding: 0 4px; border: 1px solid var(--vscode-contrastBorder, color-mix(in srgb, currentColor 35%, transparent)); border-radius: 3px; color: var(--vscode-descriptionForeground); font: 500 .9em/1.3 var(--vscode-font-family); }
mark { color: inherit; background: var(--vscode-list-filterMatchBackground, color-mix(in srgb, var(--vscode-list-highlightForeground, currentColor) 20%, transparent)); outline: 1px solid var(--vscode-list-filterMatchBorder, var(--vscode-contrastBorder, transparent)); }
.search-result small mark { background: color-mix(in srgb, var(--vscode-list-filterMatchBackground, currentColor) 40%, transparent); }
.result-row.active small, .result-row.active .result-exact { color: inherit; }
.result-row.active mark { background: color-mix(in srgb, currentColor 18%, transparent); }
/* Float only beside the first line so revealing actions never moves text. */
.result-row:has(.row-actions) .search-result::before { content: ''; float: right; width: 28px; height: 24px; }
.result-row:has(.row-action + .row-action) .search-result::before { width: 54px; }
.result-row .row-actions { top: 2px; transform: none; padding: 0; background: none; }
.row-actions { position: absolute; right: 3px; top: 50%; transform: translateY(-50%); display: flex; align-items: center; gap: 2px; padding: 0 2px 0 14px; background: linear-gradient(to right, transparent, var(--row-bg) 12px); opacity: 0; pointer-events: none; }
.section-row:hover .row-actions, .section-row:focus-within .row-actions, .result-row:hover .row-actions, .result-row:focus-within .row-actions, .result-row.keyboard-active .row-actions { opacity: 1; pointer-events: auto; }
.row-action { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; padding: 0; background: transparent; border: 1px solid transparent; border-radius: 3px; color: inherit; }
.row-action:hover { background: var(--vscode-toolbar-hoverBackground); border-color: var(--vscode-contrastBorder, transparent); }
#toc { flex: 1 1 auto; min-height: 0; overflow: auto; }
#toc.hidden { display: none !important; }
@media (max-height: 150px) { body { overflow: auto; } .search-panel, #toc, .search-results { flex: 0 0 auto; overflow: visible; } }
`;

export function buildSidebarStyles(iconUri: (name: string) => string): string {
    return `${SIDEBAR_BASE_CSS}
.search-icon { mask-image: url('${iconUri('search')}'); color: var(--vscode-descriptionForeground); }
.close-icon { mask-image: url('${iconUri('close')}'); }
.copy-icon { mask-image: url('${iconUri('copy')}'); }
.pdf-icon { mask-image: url('${iconUri('file-pdf')}'); }
.arrow-icon { mask-image: url('${iconUri('arrow-right')}'); color: var(--vscode-descriptionForeground); }
.row-action[data-copied="1"] .copy-icon { mask-image: url('${iconUri('check')}'); }
.volume__summary::before, .chapter__summary::before, .recent__summary::before, .result-group__header::before {
  content: ''; background-color: var(--vscode-descriptionForeground);
  display: inline-block; width: 16px; height: 16px; flex: 0 0 16px; margin-top: 1px;
  mask: url('${iconUri('chevron-right')}') center / contain no-repeat;
}`;
}
