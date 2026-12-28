import * as path from 'node:path';
import * as v from 'vscode';
import { inspect } from './practice';
import { collectDocumentFormatIssuesAsync } from '../../core/diagnostics/lightweightFormatScanner';
import type { KeywordOptionsViewState } from '../keywordOptionsProtocol';

export const main = 'main.k';
export const barrier = 'barrier.k';
export const transform = 'transform.k';
export const loads = 'loads.k';
export const curves = 'curves.k';
export const checkFile = 'check.k';

export const stationTargets = [
    [main, 26, 0],
    [loads, 4, 37],
    [curves, 4, 38],
    [loads, 2, 0],
    [transform, 6, 16],
    [main, 6, 2],
] as const;

export type Practice = Awaited<ReturnType<typeof inspect>>;
export type History = {
    hoverInclude: boolean;
    hoverCurve: boolean;
    hoverParam: boolean;
    hoverManual: boolean;
    enumChecked: boolean;
    cleared: boolean;
    staged: boolean;
    applied: boolean;
    paramJumped: boolean;
    manualOpened: boolean;
};

export function freshHistory(): History {
    return {
        hoverInclude: false,
        hoverCurve: false,
        hoverParam: false,
        hoverManual: false,
        enumChecked: false,
        cleared: false,
        staged: false,
        applied: false,
        paramJumped: false,
        manualOpened: false,
    };
}

export function contents(copy: Practice): Record<string, string> {
    const text = { ...copy.disk };
    for (const name of Object.keys(text)) {
        const doc = v.workspace.textDocuments.find(d => d.uri.scheme === 'file' && d.fileName === path.join(copy.root, name));
        if (doc) text[name] = (copy.files[name].startsWith('\ufeff') ? '\ufeff' : '') + doc.getText();
    }
    return text;
}

export function findCurveCardLine(text: string): { line: number; text: string } {
    const lines = (text || '').split(/\r?\n/);
    const idx = lines.findIndex(line => line.startsWith('       201         0       1.0'));
    return idx >= 0 ? { line: idx, text: lines[idx] } : { line: 4, text: lines[4] || '' };
}

function samePath(a: string, b: string): boolean {
    return path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase();
}

export function motionLineIndex(text: string): number {
    return text.split(/\r?\n/).findIndex(line => line.slice(0, 10).trim() === '1001001'
        && line.slice(30, 40).trim() === '201');
}

export function isCurveQueried(copy: Practice, references: any, motionLine?: number): boolean {
    const file = (name: string) => path.join(copy.root, name);
    const s = references?.getActiveSession?.();
    return Boolean(
        s?.state === 'ready' && !s.scanning && s.identity?.scope?.rootFile && samePath(s.identity.scope.rootFile, file(main))
        && String(s.identity.id) === '201'
        && s.locations?.some((l: any) => samePath(l.filePath, file(curves)) && l.role === 'definition')
        && s.locations?.some((l: any) => samePath(l.filePath, file(loads)) && l.role === 'reference'
            && (motionLine === undefined || l.line === motionLine))
    );
}

function evalAssemble(copy: Practice, text: Record<string, string>, tree: any, history: History): string[] {
    const done: string[] = [];
    const file = (name: string) => path.join(copy.root, name);
    const scanned = tree?.scanPhase === 'complete' && tree.root?.filePath && samePath(tree.root.filePath, file(main));
    if (scanned) {
        const resolved = [...(tree.resolvedPaths?.keys?.() || [])];
        const has = (name: string) => resolved.some((p: string) => samePath(p, file(name)));
        const hasMissing = [...(tree.missingPaths || [])].some((p: string) => path.basename(p) === 'missing-curves.k');
        const allResolved = tree.missingPaths.size === 0
            && [main, barrier, transform, loads, curves, checkFile].every(has);
        if (hasMissing || allResolved) done.push('scan');
        const fixedMain = copy.files[main].replace('missing-curves.k', curves);
        if (allResolved && text[main] === fixedMain && copy.disk[main] === fixedMain) done.push('repair');
    }
    const barrierVisible = v.window.visibleTextEditors.some(e => samePath(e.document.fileName, file(barrier)));
    if (history.hoverInclude || barrierVisible) done.push('hover-inc');
    return done;
}

function evalCurve(copy: Practice, kwIndex: any, references: any, history: History): string[] {
    const done: string[] = [];
    const file = (name: string) => path.join(copy.root, name);
    const queried = isCurveQueried(copy, references);
    const visible = (name: string) => v.window.visibleTextEditors.find(e => samePath(e.document.fileName, file(name)));
    const lEd = visible(loads);
    const cEd = visible(curves);
    const split = Boolean(queried && lEd && cEd && lEd.viewColumn !== cEd.viewColumn);
    if (kwIndex?._mode === 'recursive' || split) done.push('kw-scope');
    if (history.hoverCurve) done.push('hover-curve');
    if (split) done.push('split');
    return done;
}

function curveSfoMatches(text: string, expectedSfo: string): boolean {
    const row = findCurveCardLine(text).text;
    if (row.length !== 80 || row.includes(',')) return false;
    const sfo = row.slice(30, 40).trim();
    const okVal = expectedSfo === '' ? sfo === '' : Number(sfo) === Number(expectedSfo);
    return row.startsWith('       201         0       1.0')
        && okVal
        && row.slice(40) === '       0.0       0.0         0         0';
}

function evalEdit(text: Record<string, string>, history: History): string[] {
    const done: string[] = [];
    const curvesText = text[curves] || '';
    const curveLines = curvesText.split(/\r?\n/);
    const kwIdx = curveLines.findIndex(l => l.trim().toUpperCase() === '*DEFINE_CURVE');
    const dataIdx = findCurveCardLine(curvesText).line;
    const hasHeader = kwIdx >= 0 && dataIdx > kwIdx
        && curveLines.slice(kwIdx + 1, dataIdx).some(l => /^\$#/.test(l) && /\blcid\b/i.test(l) && /\bsfo\b/i.test(l));
    if (hasHeader) done.push('header');

    const loadsLines = (text[loads] || '').split(/\r?\n/);
    const motionRow = loadsLines.find(l => l.startsWith('   1001001')) || '';
    const vadChanged = motionRow.length >= 30 && motionRow.slice(20, 30).trim() !== '0';
    if (history.enumChecked || vadChanged) done.push('enum');

    if (curveSfoMatches(curvesText, '')) history.cleared = true;
    if (curveSfoMatches(curvesText, '1.2')) done.push('fixed');
    return done;
}

export function managerCueState(copy: Practice, manager: any): { open: boolean; idOn: boolean; sfDraft: boolean; canApply: boolean } {
    const state: KeywordOptionsViewState | undefined = manager?.getState?.();
    const open = Boolean(
        manager?.isOpen?.() && state && ['ready', 'configuring'].includes(state.status)
        && state.editLevel === 'editable' && state.instanceContext?.uri
        && samePath(v.Uri.parse(state.instanceContext.uri).fsPath, path.join(copy.root, loads))
        && state.currentKeyword?.toUpperCase().startsWith('*BOUNDARY_PRESCRIBED_MOTION_RIGID')
    );
    if (!open || !state) return { open: false, idOn: false, sfDraft: false, canApply: false };
    const fields = state.cards.flatMap(c => c.fields);
    const sf = fields.find(f => f.name === 'SF');
    const idOn = Boolean(state.targetKeyword?.toUpperCase().includes('_ID'));
    const sfDraft = Number(sf?.draft ?? sf?.value) === 1.2;
    return { open, idOn, sfDraft, canApply: Boolean(state.canApply) };
}

function evalManager(copy: Practice, text: Record<string, string>, manager: any, history: History, references: any): string[] {
    const done: string[] = [];
    const ms = managerCueState(copy, manager);
    const stagedNow = ms.open && ms.canApply && ms.idOn && ms.sfDraft;
    if (stagedNow) history.staged = true;
    const loadsText = text[loads] || '';
    const hasIdKw = /\*BOUNDARY_PRESCRIBED_MOTION_RIGID_ID\b/i.test(loadsText);
    const index = motionLineIndex(loadsText);
    const motionLine = loadsText.split(/\r?\n/)[index] || '';
    const hasSf12 = motionLine.length >= 50 && Number(motionLine.slice(40, 50).trim()) === 1.2;
    const appliedNow = history.applied && hasIdKw && hasSf12;
    const state: KeywordOptionsViewState | undefined = manager?.getState?.();
    if (ms.open || history.staged || appliedNow) done.push('open');
    if (stagedNow || history.staged || appliedNow) done.push('stage');
    if (appliedNow && !state?.hasDrafts) done.push('apply');
    if (hasIdKw && hasSf12 && (appliedNow || copy.record.completed.manager?.includes('apply'))
        && isCurveQueried(copy, references, index)) done.push('verify-curve');
    return done;
}

async function evalParams(copy: Practice, text: Record<string, string>, editor: v.TextEditor | undefined, history: History): Promise<string[]> {
    const done: string[] = [];
    const file = (name: string) => path.join(copy.root, name);
    if (history.hoverParam) done.push('hover-param');
    const atDef = Boolean(
        editor && samePath(editor.document.fileName, file(main))
        && editor.selection.start.line === 5 && editor.selection.start.character <= 10
    );
    if (atDef) history.paramJumped = true;
    if (history.paramJumped) done.push('jump-param');
    const lines = (text[checkFile] || '').split(/\r?\n/);
    const summary = await collectDocumentFormatIssuesAsync(lines.length, i => lines[i]);
    if (summary && !summary.omittedCount) {
        const codes = new Set(summary.issues.map(issue => issue.code));
        const keptSolid = text[checkFile].includes('*ELEMENT_SOLID') && text[checkFile].includes('       1       2       3       4');
        if (keptSolid && !codes.has('format-solid-blank-continuation')) done.push('fix-blank');
    }
    return done;
}

function evalManual(history: History): string[] {
    const done: string[] = [];
    if (history.hoverManual) done.push('hover-kw');
    const readerOpen = v.window.tabGroups?.all?.some(g =>
        g.tabs.some(t => String((t.input as any)?.viewType || '').includes('lsdynaManualReader'))
    );
    if (readerOpen) history.manualOpened = true;
    if (history.manualOpened) done.push('open-manual');
    return done;
}

export function resolveAnchor(
    copy: Practice,
    idx: number,
    done: ReadonlySet<string>,
    activeEditor?: v.TextEditor,
    visibleEditors: readonly v.TextEditor[] = v.window.visibleTextEditors,
): [string, number, number] {
    const activeEd = v.window.activeTextEditor || activeEditor;
    const rootNorm = path.normalize(copy.root).toLowerCase();
    const activeName = activeEd && path.normalize(path.dirname(activeEd.document.fileName)).toLowerCase() === rootNorm
        ? path.basename(activeEd.document.fileName).toLowerCase()
        : '';
    const visible = (name: string) => visibleEditors.some(
        e => !e.document.isClosed && samePath(e.document.fileName, path.join(copy.root, name)),
    );

    if (idx === 0) {
        if (activeName === barrier && !visible(main)) return [barrier, 5, 0];
        return done.has('repair') ? [main, 10, 0] : [main, 26, 0];
    }
    if (idx === 1 || (idx === 3 && done.has('apply'))) {
        if (idx === 1 && activeName === curves && !visible(loads)) return [curves, findCurveCardLine(contents(copy)[curves] || '').line, 0];
        return [loads, Math.max(0, motionLineIndex(contents(copy)[loads])), 37];
    }
    if (idx === 2) {
        if (activeName === loads) return [loads, Math.max(0, motionLineIndex(contents(copy)[loads])), 29];
        return [curves, findCurveCardLine(contents(copy)[curves] || '').line, 38];
    }
    if (idx === 4) {
        if (activeName === checkFile) {
            const lineCount = (contents(copy)[checkFile] || '').split(/\r?\n/).length;
            return [checkFile, Math.min(4, Math.max(0, lineCount - 2)), 0];
        }
        if (activeName === main) return [main, 5, 0];
        return [transform, 6, 16];
    }
    const [file, line, col] = stationTargets[idx];
    return [file, line, col];
}

export function stepHint(copy: Practice, idx: number, done: ReadonlySet<string>, zh: boolean): string {
    if (idx === 0 && !done.has('repair')) {
        const fixed = copy.files[main].replace('missing-curves.k', curves);
        const buf = contents(copy)[main];
        if (buf === fixed && copy.disk[main] !== fixed) {
            return zh
                ? '已改为 `curves.k`，按 `Ctrl+S` 保存后再点「扫描引用树」（或左侧 $(refresh)）即可完成。'
                : 'Updated to `curves.k`. Press `Ctrl+S` to save, then click Scan Include Tree (or $(refresh)) to finish.';
        }
        if (copy.disk[main] === fixed) {
            return zh
                ? '`main.k` 已保存，再点一次「扫描引用树」（或左侧 $(refresh)）刷新引用树即可完成。'
                : '`main.k` is saved. Click Scan Include Tree (or $(refresh)) once more to finish.';
        }
    }
    return '';
}

export async function evaluateStation(
    copy: Practice,
    stationIndex: number,
    editor: v.TextEditor | undefined,
    tree: any,
    kwIndex: any,
    references: any,
    manager: any,
    history: History,
): Promise<string[]> {
    const text = contents(copy);
    switch (stationIndex) {
        case 0: return evalAssemble(copy, text, tree, history);
        case 1: return evalCurve(copy, kwIndex, references, history);
        case 2: return evalEdit(text, history);
        case 3: return evalManager(copy, text, manager, history, references);
        case 4: return evalParams(copy, text, editor, history);
        case 5: return evalManual(history);
        default: return [];
    }
}
