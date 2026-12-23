'use strict';

/**
 * HTML, CSS, and client-side script assembly for ManualSidebarProvider.
 * Kept separate from extension-host state so the webview template stays compact
 * and every module remains within architecture line budgets.
 */

import { buildSidebarStyles } from './manualSidebarStyles';

export interface LazySectionItem {
    id: string;
    title: string;
    pdfPage: number | null;
    indent: number;
    overview?: boolean;
}

export interface SerializedRecentItem {
    manualId: string;
    sectionId: string;
    title: string;
    volumeTitle: string;
    volumeLabel?: string;
    pdfPage: number | null;
}

export interface SidebarPageInput {
    locale: 'en' | 'zh';
    nonce: string;
    cspSource: string;
    pageRevision: number;
    packIdentity: string;
    enableSearch: boolean;
    content: string;
    shortcutHint: string;
    labels: Record<string, string>;
    lazyChapters: Record<string, LazySectionItem[]>;
    initialRecents: SerializedRecentItem[];
    initialCurrentKeyword: { keyword: string; volumeLabel?: string; volumeTitle: string; hasMatch: boolean; matchCount?: number } | null;
    iconUri: (name: string) => string;
    text: {
        searchLabel: string;
        searchPlaceholder: string;
        searchClear: string;
        searchToggle: string;
        searchModeLabel: string;
        searchRetry: string;
        searchExpandExcerpts: string;
    };
}

/** Escapes text and attribute values before embedding them in a webview. */
export function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** Escapes text and inserts <wbr> after underscores so long LS-DYNA keywords wrap cleanly. */
export function escapeBreakableHtml(value: string): string {
    return escapeHtml(value).replace(/_/g, '_<wbr>');
}

/** Safely serialize data for embedding inside an inline <script> block. */
function safeJson(value: unknown): string {
    return JSON.stringify(value)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

const SIDEBAR_SCRIPT_BODY = String.raw`
const vscode = acquireVsCodeApi();
const updateFocus = () => document.body.classList.toggle('has-focus', document.hasFocus());
window.addEventListener('focus', updateFocus);
window.addEventListener('blur', updateFocus);
document.addEventListener('focusin', updateFocus);
updateFocus();

const DEBOUNCE_MS = 250;
const toc = document.getElementById('toc');
const recentHost = document.getElementById('recent-host');
const currentKeywordHost = document.getElementById('current-keyword');
const searchInput = document.getElementById('sidebar-search');
const modeButton = document.getElementById('sidebar-search-mode');
const clearButton = document.getElementById('search-clear');
const srStatus = document.getElementById('sr-status');
const searchPanel = document.getElementById('search-panel');
const searchStatus = document.getElementById('search-status');
const searchResults = document.getElementById('search-results');
const searchRetry = document.querySelector('.search-retry');
const searchExpand = document.querySelector('.search-expand-excerpts');

let requestId = 0, timer = 0, composing = false, pendingSearch = false, openOnArrival = false;
let searchMode = 'keyword';
let activeManualId = null, activeSectionId = null;
let selectedResultIndex = -1;
let recentOpen = true;
const copyTimers = new WeakMap();

function post(message) { vscode.postMessage(Object.assign({ revision }, message)); }
function openLocation(manualId, sectionId) { post({ type: 'openLocation', manualId, sectionId }); }
function countText(count) { return count === 1 ? labels.singular : labels.plural.replace('{0}', String(count)); }
function announce(text) { if (srStatus) { srStatus.textContent = ''; srStatus.textContent = text; } }
function chapterStoreKey(manualId, chapterKey) { return encodeURIComponent(manualId) + '/' + encodeURIComponent(chapterKey); }
function safeScrollIntoView(el, opts) { if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView(opts); }

function persistState() {
  if (!vscode.setState || !packIdentity) return;
  const openVolumes = Array.from(toc.querySelectorAll('details.volume[open]')).map(el => el.dataset.manualId);
  const openChapters = Array.from(toc.querySelectorAll('details.chapter[open]')).map(el => chapterStoreKey(el.dataset.manualId, el.dataset.chapterKey));
  vscode.setState({
    packIdentity, query: searchInput ? searchInput.value : '', searchMode,
    openVolumes, openChapters, recentOpen,
    tocScrollTop: toc ? toc.scrollTop : 0, searchScrollTop: searchResults ? searchResults.scrollTop : 0,
  });
}

function appendBreakable(element, text) {
  const parts = String(text || '').split('_');
  for (let i = 0; i < parts.length; i++) {
    if (parts[i]) element.append(document.createTextNode(parts[i]));
    if (i < parts.length - 1) { element.append(document.createTextNode('_')); element.append(document.createElement('wbr')); }
  }
}

// Highlight literal terms and separator-insensitive spans without inserting source HTML.
function appendHighlights(element, text, query) {
  const value = String(text || '');
  const indices = new Set(), lower = value.toLocaleLowerCase();
  const terms = String(query || '').trim().toLocaleLowerCase().replace(/^\*+/, '').split(/[\s_\-./]+/).filter(Boolean);
  for (const term of terms) {
    let start = lower.indexOf(term);
    while (start >= 0) { for (let i = start; i < start + term.length; i++) indices.add(i); start = lower.indexOf(term, start + term.length); }
  }
  const positions = value.split('').map((ch, i) => ({ ch, i })).filter(item => !/[\s*_\-./]/.test(item.ch));
  const skeleton = positions.map(item => item.ch).join('').toLocaleLowerCase();
  const needle = String(query || '').toLocaleLowerCase().replace(/^\*+/, '').replace(/[\s_\-./]+/g, '');
  const offset = skeleton.indexOf(needle);
  if (needle && offset >= 0) for (const item of positions.slice(offset, offset + needle.length)) indices.add(item.i);
  for (let start = 0; start < value.length;) {
    let end = start + 1;
    while (end < value.length && indices.has(end) === indices.has(start)) end++;
    const part = value.slice(start, end);
    if (indices.has(start)) { const mark = document.createElement('mark'); appendBreakable(mark, part); element.append(mark); }
    else appendBreakable(element, part);
    start = end;
  }
}

function createIcon(className) {
  const span = document.createElement('span');
  span.className = 'sidebar-icon ' + className;
  span.setAttribute('aria-hidden', 'true');
  return span;
}

function createPdfButton(manualId, sectionId, pdfPage) {
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'row-action row-pdf';
  btn.dataset.manualId = manualId; btn.dataset.sectionId = sectionId;
  const label = labels.openPdf.replace('{0}', String(pdfPage));
  btn.title = label; btn.setAttribute('aria-label', label);
  btn.append(createIcon('pdf-icon'));
  return btn;
}

function createCopyButton(manualId, sectionId, keyword) {
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'row-action result-copy';
  btn.dataset.manualId = manualId; btn.dataset.sectionId = sectionId; btn.dataset.keyword = keyword;
  btn.title = labels.copy + ': ' + keyword; btn.setAttribute('aria-label', labels.copy + ': ' + keyword);
  btn.append(createIcon('copy-icon'));
  return btn;
}

function hydrateChapter(chapterDetails) {
  const nav = chapterDetails.querySelector('nav.chapter__sections[data-lazy="1"]');
  if (!nav) return;
  const items = lazyChapters[chapterStoreKey(chapterDetails.dataset.manualId, chapterDetails.dataset.chapterKey)] || [];
  const frag = document.createDocumentFragment();
  for (const item of items) {
    const active = chapterDetails.dataset.manualId === activeManualId && item.id === activeSectionId;
    const row = document.createElement('div');
    row.className = 'section-row' + (active ? ' active' : '');
    row.dataset.manualId = chapterDetails.dataset.manualId; row.dataset.sectionId = item.id;
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'section' + (active ? ' active' : '');
    if (item.indent > 0) btn.dataset.indent = String(item.indent);
    btn.dataset.manualId = chapterDetails.dataset.manualId; btn.dataset.sectionId = item.id;
    btn.title = item.title;
    if (active) btn.setAttribute('aria-current', 'true');
    const text = document.createElement('span'); text.className = 'section__text';
    appendBreakable(text, item.title); btn.append(text);
    if (item.overview) { const badge = document.createElement('span'); badge.className = 'section__badge'; badge.textContent = labels.overview; btn.append(badge); }
    row.append(btn);
    if (item.pdfPage) { const actions = document.createElement('span'); actions.className = 'row-actions'; actions.append(createPdfButton(chapterDetails.dataset.manualId, item.id, item.pdfPage)); row.append(actions); }
    frag.append(row);
  }
  nav.removeAttribute('data-lazy');
  nav.replaceChildren(frag);
}

function renderRecents() {
  if (!recentHost) return;
  recentHost.replaceChildren();
  if (!Array.isArray(recentItems) || !recentItems.length) return;
  const details = document.createElement('details'); details.className = 'recent'; details.open = recentOpen;
  details.addEventListener('toggle', () => { recentOpen = details.open; persistState(); });
  const summary = document.createElement('summary'); summary.className = 'recent__summary';
  const sumText = document.createElement('span'); sumText.className = 'summary-text'; sumText.textContent = labels.recent;
  summary.append(sumText);
  const list = document.createElement('div'); list.className = 'recent__list';
  for (const item of recentItems) {
    const active = item.manualId === activeManualId && item.sectionId === activeSectionId;
    const row = document.createElement('div'); row.className = 'section-row' + (active ? ' active' : '');
    row.dataset.manualId = item.manualId; row.dataset.sectionId = item.sectionId;
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'recent-item section' + (active ? ' active' : '');
    btn.dataset.manualId = item.manualId; btn.dataset.sectionId = item.sectionId;
    btn.title = item.title + ' · ' + item.volumeTitle;
    if (active) btn.setAttribute('aria-current', 'true');
    const titleSpan = document.createElement('span'); titleSpan.className = 'recent-item__title'; appendBreakable(titleSpan, item.title);
    const volSpan = document.createElement('span'); volSpan.className = 'recent-item__vol'; volSpan.textContent = item.volumeLabel || item.volumeTitle;
    btn.append(titleSpan, volSpan); row.append(btn);
    if (item.pdfPage) { const actions = document.createElement('span'); actions.className = 'row-actions'; actions.append(createPdfButton(item.manualId, item.sectionId, item.pdfPage)); row.append(actions); }
    list.append(row);
  }
  details.append(summary, list); recentHost.append(details);
}

function renderCurrentKeyword() {
  if (!currentKeywordHost) return;
  const searching = Boolean(searchPanel && !searchPanel.hidden);
  if (!currentKeywordData || !currentKeywordData.keyword || searching) { currentKeywordHost.hidden = true; currentKeywordHost.replaceChildren(); return; }
  const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'current-keyword__btn';
  const actionLabel = currentKeywordData.hasMatch ? labels.open.replace('{0}', currentKeywordData.keyword) : labels.searchKeywordAction + ': ' + currentKeywordData.keyword;
  btn.title = [actionLabel, currentKeywordData.volumeTitle].filter(Boolean).join(' · '); btn.setAttribute('aria-label', btn.title);
  const labelSpan = document.createElement('span'); labelSpan.className = 'current-keyword__label'; labelSpan.textContent = labels.currentKeyword;
  const nameSpan = document.createElement('span'); nameSpan.className = 'current-keyword__name'; appendBreakable(nameSpan, currentKeywordData.keyword);
  btn.append(labelSpan, nameSpan);
  if (currentKeywordData.volumeTitle) {
    const metaSpan = document.createElement('span'); metaSpan.className = 'current-keyword__meta';
    const base = currentKeywordData.volumeLabel || currentKeywordData.volumeTitle;
    metaSpan.textContent = currentKeywordData.matchCount > 1 ? base + ' ×' + currentKeywordData.matchCount : base;
    btn.append(metaSpan);
  }
  btn.append(createIcon(currentKeywordData.hasMatch ? 'arrow-icon' : 'search-icon'));
  currentKeywordHost.replaceChildren(btn); currentKeywordHost.hidden = false;
}

function syncSearchModeButton() {
  const isExcerpts = searchMode === 'fulltext';
  if (modeButton) {
    modeButton.dataset.mode = searchMode;
    modeButton.setAttribute('aria-pressed', String(isExcerpts));
    modeButton.title = isExcerpts ? labels.fulltextToggle : labels.keywordToggle;
    modeButton.setAttribute('aria-label', modeButton.title);
  }
  if (searchInput) searchInput.placeholder = isExcerpts ? labels.fulltextHint : labels.keywordHint;
}

function visibleResultButtons() {
  return Array.from(searchResults.querySelectorAll('.result-group[open] .search-result'));
}

function setSelectedResult(index) {
  const buttons = index < 0 ? searchResults.querySelectorAll('.search-result') : visibleResultButtons();
  selectedResultIndex = buttons.length && index >= 0 ? Math.min(index, buttons.length - 1) : -1;
  for (let i = 0; i < buttons.length; i++) {
    const isSel = i === selectedResultIndex;
    const row = buttons[i].closest('.result-row');
    if (row) row.classList.toggle('keyboard-active', isSel);
    buttons[i].setAttribute('aria-selected', String(isSel));
    if (isSel) {
      if (searchInput) searchInput.setAttribute('aria-activedescendant', buttons[i].id);
      safeScrollIntoView(buttons[i], { block: 'nearest', inline: 'nearest' });
    }
  }
  if (selectedResultIndex < 0 && searchInput) searchInput.removeAttribute('aria-activedescendant');
}

function clearSearch(focusInput = true) {
  if (!searchInput) return;
  searchInput.value = '';
  scheduleSearch(false);
  if (focusInput) searchInput.focus();
  requestAnimationFrame(() => {
    const active = toc.querySelector('.section-row.active, button.section.active');
    if (active) revealIfNeeded(active);
  });
}

function scheduleSearch(immediate) {
  if (!searchInput) return;
  window.clearTimeout(timer);
  const id = ++requestId, q = searchInput.value, mode = searchMode;
  clearButton.hidden = !q.trim();
  searchRetry.hidden = true; searchExpand.hidden = true;
  if (!q.trim()) {
    pendingSearch = false; openOnArrival = false;
    searchPanel.hidden = true;
    searchInput.setAttribute('aria-expanded', 'false'); searchInput.removeAttribute('aria-activedescendant');
    searchResults.replaceChildren(); searchResults.removeAttribute('aria-busy');
    toc.classList.remove('hidden'); selectedResultIndex = -1;
    renderCurrentKeyword(); persistState(); return;
  }
  searchPanel.hidden = false; toc.classList.add('hidden');
  renderCurrentKeyword(); pendingSearch = true;
  if (!searchResults.children.length) {
    searchStatus.classList.remove('sr-only', 'count');
    searchStatus.textContent = labels.loading;
  }
  searchResults.setAttribute('aria-busy', 'true');
  persistState();
  const run = () => { pendingSearch = false; post({ type: 'search', query: q, requestId: id, mode }); };
  if (immediate) run(); else timer = window.setTimeout(run, DEBOUNCE_MS);
}

let resultSeq = 0;
function resultRow(result, query) {
  const row = document.createElement('div'), button = document.createElement('button');
  row.className = 'result-row';
  button.type = 'button'; button.className = 'search-result';
  button.id = 'sr-opt-' + (++resultSeq);
  button.setAttribute('role', 'option'); button.setAttribute('aria-selected', 'false');
  button.dataset.manualId = result.manualId; button.dataset.sectionId = result.sectionId;
  const title = result.title || result.sectionId;
  const kind = result.exact ? labels.exact : result.matchKind === 'excerpt' ? labels.excerpts : result.match ? labels.related : '';
  button.title = [title, kind, result.match, result.preview, result.volumeTitle, result.chapterTitle].filter(Boolean).join(' · ');
  button.setAttribute('aria-label', labels.open.replace('{0}', button.title));
  const strong = document.createElement('strong');
  if (result.keyword) strong.className = 'result-keyword';
  appendHighlights(strong, title, query); button.append(strong);
  if (result.exact) {
    const badge = document.createElement('span'); badge.className = 'result-exact'; badge.textContent = labels.exact; strong.append(badge);
  }
  for (const [value, style] of [[result.match, 'result-keyword'], [result.preview, 'result-preview'], [result.chapterTitle, 'result-source']]) {
    if (!value) continue;
    const line = document.createElement('small'); line.className = style;
    if (style === 'result-source') line.textContent = value;
    else appendHighlights(line, value, query);
    button.append(line);
  }
  row.append(button);
  if (result.keyword || result.pdfPage) {
    const actions = document.createElement('span'); actions.className = 'row-actions';
    if (result.keyword) actions.append(createCopyButton(result.manualId, result.sectionId, result.keyword));
    if (result.pdfPage) actions.append(createPdfButton(result.manualId, result.sectionId, result.pdfPage));
    row.append(actions);
  }
  return row;
}

function resultVolume(items, query) {
  const group = document.createElement('details'), header = document.createElement('summary');
  const title = document.createElement('span'), count = document.createElement('span');
  group.className = 'result-group'; group.open = true; header.className = 'result-group__header';
  title.className = 'result-group__title'; title.textContent = items[0].volumeLabel || items[0].volumeTitle;
  header.title = items[0].volumeTitle; count.className = 'result-group__count'; count.textContent = String(items.length);
  header.append(title, count); group.append(header);
  const exact = [], titles = [], related = [], excerpts = [];
  for (const item of items) {
    if (item.exact) exact.push(item);
    else if (item.matchKind === 'excerpt') excerpts.push(item);
    else if (item.match) related.push(item);
    else titles.push(item);
  }
  related.sort((a, b) => Number(!!b.keyword) - Number(!!a.keyword));
  const direct = exact.concat(titles), mixed = excerpts.length && (direct.length || related.length);
  for (const [rows, label] of [[direct, mixed && labels.titles], [related, (direct.length || mixed) && labels.related], [excerpts, mixed && labels.excerpts]]) {
    if (!rows.length) continue;
    if (label) {
      const heading = document.createElement('div'); heading.className = 'result-section-label'; heading.textContent = label; group.append(heading);
    }
    for (const item of rows) group.append(resultRow(item, query));
  }
  group.addEventListener('toggle', () => {
    if (!group.open && selectedResultIndex >= 0) setSelectedResult(-1);
  });
  return group;
}

function syncActiveResults() {
  for (const button of document.querySelectorAll('.search-result')) {
    const active = button.dataset.manualId === activeManualId && button.dataset.sectionId === activeSectionId;
    button.setAttribute('aria-current', String(active));
    button.closest('.result-row')?.classList.toggle('active', active);
  }
}

function renderResults(data) {
  resultSeq = 0; selectedResultIndex = -1; searchInput.removeAttribute('aria-activedescendant');
  searchResults.replaceChildren(); searchResults.removeAttribute('aria-busy');
  searchRetry.hidden = !data.failed; searchExpand.hidden = true;
  searchStatus.classList.remove('sr-only', 'count');
  if (data.failed) { searchInput.setAttribute('aria-expanded', 'false'); searchStatus.textContent = labels.failed; openOnArrival = false; return; }
  const results = Array.isArray(data.results) ? data.results : [];
  searchInput.setAttribute('aria-expanded', String(results.length > 0));
  if (!results.length) {
    searchStatus.textContent = searchMode === 'fulltext' ? labels.emptyExcerpts : labels.empty;
    if (searchMode === 'keyword') searchExpand.hidden = false;
    openOnArrival = false; return;
  }
  searchStatus.textContent = data.truncated ? labels.truncated.replace('{0}', String(results.length)) : countText(results.length);
  const volumes = Map.groupBy(results, item => item.manualId);
  for (const items of volumes.values()) searchResults.append(resultVolume(items, data.query));
  searchStatus.classList.toggle('count', !data.truncated);
  searchStatus.classList.toggle('sr-only', !data.truncated && searchResults.children.length === 1 && searchResults.firstElementChild.classList.contains('result-group'));
  syncActiveResults();
  if (openOnArrival) { openOnArrival = false; const buttons = visibleResultButtons(); if (buttons.length) buttons[0].click(); }
}

document.addEventListener('click', event => {
  if (event.target.closest('button.configure-pack')) { post({ type: 'configurePack' }); return; }
  if (event.target.closest('button.retry-load')) { post({ type: 'retryLoad' }); return; }
  if (event.target.closest('button.search-retry')) { scheduleSearch(true); return; }
  if (event.target.closest('button.search-expand-excerpts')) { searchMode = 'fulltext'; syncSearchModeButton(); scheduleSearch(true); return; }
  if (event.target.closest('button.current-keyword__btn')) { post({ type: 'openCurrentKeyword' }); return; }
  const copy = event.target.closest('button.result-copy');
  if (copy) { post({ type: 'copyKeyword', manualId: copy.dataset.manualId, sectionId: copy.dataset.sectionId }); return; }
  const pdf = event.target.closest('button.row-pdf');
  if (pdf) { post({ type: 'openPdf', manualId: pdf.dataset.manualId, sectionId: pdf.dataset.sectionId }); return; }
  const button = event.target.closest('button.section, button.search-result');
  if (button) openLocation(button.dataset.manualId, button.dataset.sectionId);
});

toc.addEventListener('toggle', event => {
  const target = event.target;
  if (!(target instanceof HTMLDetailsElement)) return;
  if (target.classList.contains('chapter') && target.open) hydrateChapter(target);
  if (target.classList.contains('volume') || target.classList.contains('chapter')) persistState();
}, true);

let scrollSaveTimer = 0;
function scheduleScrollPersist() { window.clearTimeout(scrollSaveTimer); scrollSaveTimer = window.setTimeout(persistState, 180); }
toc.addEventListener('scroll', scheduleScrollPersist, { passive: true });
if (searchResults) searchResults.addEventListener('scroll', scheduleScrollPersist, { passive: true });

if (searchInput) {
  syncSearchModeButton();
  searchInput.addEventListener('input', event => { if (!composing && !event.isComposing) scheduleSearch(false); });
  searchInput.addEventListener('compositionstart', () => { composing = true; window.clearTimeout(timer); requestId++; });
  searchInput.addEventListener('compositionend', () => { composing = false; scheduleSearch(false); });
  clearButton.addEventListener('click', () => clearSearch(true));
  modeButton.addEventListener('click', () => { searchMode = searchMode === 'keyword' ? 'fulltext' : 'keyword'; syncSearchModeButton(); scheduleSearch(true); });
}

document.addEventListener('keydown', event => {
  if (composing || event.isComposing || !searchInput) return;
  const inSearch = Boolean(event.target.closest('.search-bar, .search-panel'));
  if (event.key === 'Escape') { if (searchInput.value.trim() || inSearch) { event.preventDefault(); clearSearch(true); } return; }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter'].includes(event.key) || searchPanel.hidden) return;
  const fromInput = event.target === searchInput, fromResult = event.target.classList.contains('search-result');
  if (!fromInput && !fromResult) return;
  if (event.key === 'Enter') {
    if (fromInput) {
      event.preventDefault();
      if (pendingSearch) { openOnArrival = true; scheduleSearch(true); return; }
      const buttons = visibleResultButtons();
      if (!buttons.length) return;
      (buttons[selectedResultIndex] || buttons[0]).click();
    }
    return;
  }
  const buttons = visibleResultButtons();
  if (!buttons.length) return;
  if (event.key === 'Home' || event.key === 'End') {
    if (fromInput) return;
    event.preventDefault();
    setSelectedResult(event.key === 'Home' ? 0 : buttons.length - 1);
    return;
  }
  event.preventDefault();
  const delta = event.key === 'ArrowDown' ? 1 : -1;
  const current = fromResult ? buttons.indexOf(document.activeElement) : selectedResultIndex;
  const next = current < 0 ? (delta > 0 ? 0 : buttons.length - 1) : (current + delta + buttons.length) % buttons.length;
  setSelectedResult(next);
  if (fromResult) buttons[next].focus();
});

function isMostlyVisible(element) {
  const rect = element.getBoundingClientRect();
  const bounds = toc ? toc.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
  return rect.top >= bounds.top + 8 && rect.bottom <= bounds.bottom - 8 && rect.height > 0;
}
function revealIfNeeded(element) {
  if (element && element.getClientRects().length && !isMostlyVisible(element)) safeScrollIntoView(element, { block: 'nearest', inline: 'nearest' });
}

function setActiveLocation(manualId, sectionId, chapterKey, forceReveal) {
  activeManualId = manualId; activeSectionId = sectionId; syncActiveResults();
  for (const row of toc.querySelectorAll('.section-row.active')) row.classList.remove('active');
  for (const btn of toc.querySelectorAll('button.section.active')) { btn.classList.remove('active'); btn.removeAttribute('aria-current'); }
  if (!manualId || !sectionId) return;
  for (const volume of toc.querySelectorAll('details.volume')) if (volume.dataset.manualId === manualId) volume.open = true;
  for (const chapter of toc.querySelectorAll('details.chapter')) if (chapter.dataset.manualId === manualId && chapter.dataset.chapterKey === chapterKey) { chapter.open = true; hydrateChapter(chapter); }
  const matches = Array.from(toc.querySelectorAll('button.section')).filter(button => button.dataset.manualId === manualId && button.dataset.sectionId === sectionId);
  let primary = null;
  for (const btn of matches) {
    btn.classList.add('active'); btn.setAttribute('aria-current', 'true'); btn.closest('.section-row')?.classList.add('active');
    if (!btn.classList.contains('recent-item')) primary = btn;
  }
  const target = primary || matches[0];
  if (target) requestAnimationFrame(() => { if (forceReveal) safeScrollIntoView(target, { block: 'center', inline: 'nearest' }); else revealIfNeeded(target); });
  persistState();
}

window.addEventListener('message', event => {
  const data = event.data;
  if (!data || typeof data !== 'object' || data.revision !== revision) return;
  if (data.type === 'searchResults') {
    if (!searchInput || data.requestId !== requestId || data.query !== searchInput.value || data.mode !== searchMode || composing || !searchInput.value.trim()) return;
    renderResults(data); return;
  }
  if (data.type === 'copyStatus') {
    announce(data.copied ? labels.copied : labels.copyFailed);
    if (data.copied && data.manualId && data.sectionId) {
      const btn = Array.from(document.querySelectorAll('button.result-copy')).find(el => el.dataset.manualId === data.manualId && el.dataset.sectionId === data.sectionId);
      if (btn) {
        btn.dataset.copied = '1'; btn.title = labels.copied;
        const prevTimer = copyTimers.get(btn); if (prevTimer) window.clearTimeout(prevTimer);
        copyTimers.set(btn, window.setTimeout(() => { delete btn.dataset.copied; btn.title = labels.copy + ': ' + (btn.dataset.keyword || ''); }, 1500));
      }
    } else if (!data.copied && searchStatus && !searchPanel.hidden) searchStatus.textContent = labels.copyFailed;
    return;
  }
  if (data.type === 'setActiveLocation') { setActiveLocation(data.manualId || null, data.sectionId || null, data.chapterKey || null, false); return; }
  if (data.type === 'revealCurrent') { if (searchInput && !searchPanel.hidden) clearSearch(false); setActiveLocation(data.manualId || null, data.sectionId || null, data.chapterKey || null, true); return; }
  if (data.type === 'collapseAll') { for (const el of toc.querySelectorAll('details.volume[open], details.chapter[open]')) el.open = false; persistState(); return; }
  if (data.type === 'setRecents') { recentItems = Array.isArray(data.recents) ? data.recents : []; renderRecents(); return; }
  if (data.type === 'setCurrentKeyword') { currentKeywordData = data.currentKeyword || null; renderCurrentKeyword(); return; }
  if (data.type === 'setSearchQuery' && searchInput && typeof data.query === 'string') { searchInput.value = data.query; searchMode = 'keyword'; syncSearchModeButton(); searchInput.focus(); scheduleSearch(true); }
});

(function restoreInitialState() {
  const saved = vscode.getState ? vscode.getState() : null;
  if (saved && saved.packIdentity === packIdentity) {
    if (typeof saved.recentOpen === 'boolean') recentOpen = saved.recentOpen;
    if (Array.isArray(saved.openVolumes)) { const volSet = new Set(saved.openVolumes); for (const vol of toc.querySelectorAll('details.volume')) if (volSet.has(vol.dataset.manualId)) vol.open = true; }
    if (Array.isArray(saved.openChapters)) { const chapSet = new Set(saved.openChapters); for (const ch of toc.querySelectorAll('details.chapter')) if (chapSet.has(chapterStoreKey(ch.dataset.manualId, ch.dataset.chapterKey))) { ch.open = true; hydrateChapter(ch); } }
    if (searchInput && (saved.searchMode === 'fulltext' || saved.searchMode === 'keyword')) { searchMode = saved.searchMode; syncSearchModeButton(); }
    if (searchInput && typeof saved.query === 'string' && saved.query.trim()) { searchInput.value = saved.query; scheduleSearch(true); }
    if (typeof saved.tocScrollTop === 'number' && saved.tocScrollTop > 0) requestAnimationFrame(() => { toc.scrollTop = saved.tocScrollTop; });
  }
  const initialActive = document.querySelector('#toc button.section.active');
  if (initialActive) { activeManualId = initialActive.dataset.manualId; activeSectionId = initialActive.dataset.sectionId; requestAnimationFrame(() => revealIfNeeded(initialActive)); }
  renderRecents(); renderCurrentKeyword();
})();
`;

export function renderManualSidebarPage(input: SidebarPageInput): string {
    const searchChrome = input.enableSearch ? `
<div class="search-bar">
  <div class="search-input-wrap">
    <span class="sidebar-icon search-icon" aria-hidden="true"></span>
    <input id="sidebar-search" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="search-results" placeholder="${escapeHtml(input.text.searchPlaceholder)}" title="${escapeHtml(input.shortcutHint)}" aria-label="${escapeHtml(input.text.searchLabel)}" autocomplete="off" spellcheck="false" />
    <button id="search-clear" type="button" title="${escapeHtml(input.text.searchClear)}" aria-label="${escapeHtml(input.text.searchClear)}" hidden><span class="sidebar-icon close-icon" aria-hidden="true"></span></button>
  </div>
  <button id="sidebar-search-mode" type="button" class="search-mode-btn" data-mode="keyword" aria-pressed="false" title="${escapeHtml(input.text.searchToggle)}" aria-label="${escapeHtml(input.text.searchToggle)}">${escapeHtml(input.text.searchModeLabel)}</button>
  <div id="search-status" class="search-status" role="status" aria-live="polite"></div>
</div>
<div id="sr-status" class="sr-only" role="status" aria-live="polite"></div>
<div id="current-keyword" class="current-keyword" hidden></div>
<div id="search-panel" class="search-panel" hidden>
  <button type="button" class="search-retry" hidden>${escapeHtml(input.text.searchRetry)}</button>
  <button type="button" class="search-expand-excerpts" hidden>${escapeHtml(input.text.searchExpandExcerpts)}</button>
  <div id="search-results" class="search-results" role="listbox" aria-label="${escapeHtml(input.text.searchLabel)}"></div>
</div>` : '';
    const recentShell = input.enableSearch ? '<div id="recent-host"></div>' : '';
    const preamble = [
        `const revision = ${input.pageRevision};`,
        `const packIdentity = ${safeJson(input.packIdentity)};`,
        `const labels = ${safeJson(input.labels)};`,
        `const lazyChapters = ${safeJson(input.lazyChapters)};`,
        `let recentItems = ${safeJson(input.initialRecents)};`,
        `let currentKeywordData = ${safeJson(input.initialCurrentKeyword)};`,
    ].join('\n');
    return `<!DOCTYPE html>
<html lang="${input.locale === 'zh' ? 'zh-CN' : 'en'}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${input.cspSource}; style-src 'unsafe-inline'; script-src 'nonce-${input.nonce}';">
<style>${buildSidebarStyles(input.iconUri)}</style>
</head>
<body>
${searchChrome}
<div id="toc">${recentShell}${input.content}</div>
<script nonce="${input.nonce}">
${preamble}
${SIDEBAR_SCRIPT_BODY}
</script>
</body>
</html>`;
}
