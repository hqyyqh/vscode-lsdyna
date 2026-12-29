import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import {
    checkRenameName, evaluateRenameCandidate, MAX_PARAMETER_NAME_LENGTH, RenameProblem, verifyRename,
    type CandidateEvaluation, type EvaluatedRow, type ParameterRenameScope,
} from '../../../core/parser/parameterRename';
import { isReservedParameterName } from '../../../core/parser/parameterSyntax';
import { analyzeScope, type ScopeSession } from './renameScope';
import { LARGE_FILE_THRESHOLD_BYTES } from '../../../core/scanner/largeFileWindowReader';
import { directoryHints } from '../../../shared/displayPathLabels';
import { dirtyTarget, saveDirect } from './renameDisk';
import { chooseRoot, forgetRenameRoots, searchDirectories, updateRoots } from './renameRoots';
import { createDocumentReadGuard } from '../workspace';
import { prepareDocumentPresentation, shouldSkipAutomaticDocumentScan } from '../presentation/documentPresentation';
import { getScopedParameterAtCursor } from './parameterNavigation';
import {
    renderWorkbenchShell, type PreviewExcludedPayload, type PreviewFilePayload, type WorkbenchLabels, type WorkbenchStatePayload,
} from './renameWorkbenchHtml';
const i18n = require('../../../core/i18n');

let renameOutputChannel: vscode.OutputChannel | undefined;
let generation = 0;
let closeActive: (() => void) | undefined;
let writing = false;

const getOutputChannel = () => (renameOutputChannel ??= vscode.window.createOutputChannel('DynaSense Rename'));
const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const plural = (n: number, one: string, many: string) => i18n.get(n === 1 ? one : many, n);

function shortLabel(file: string, hints: Map<string, string>): string {
    const hint = hints.get(file);
    return hint ? `${path.basename(file)} (${hint})` : path.basename(file);
}

function formatCompactSummary(fileCount: number, editCount: number): string {
    return i18n.get('renameCompactSummary', plural(fileCount, 'renameFileOne', 'renameFileMany'), plural(editCount, 'renameCountOne', 'renameCountMany'));
}

function formatAppliedSummary(fileCount: number, refCount: number, definitions: number) {
    return i18n.get('renameAppliedSummary', plural(fileCount, 'renameFileOne', 'renameFileMany'),
        plural(refCount, 'renameRefOne', 'renameRefMany'), plural(definitions, 'renameDefOne', 'renameDefMany'));
}

function rowHtml(row: EvaluatedRow) {
    let oldHtml = '', newHtml = '', offset = 0;
    const mark = (s: string, cls: string) => s.replace(/^(\s*)(\S.*?)(\s*)$/, (_, lead, body, tail) =>
        lead + '<mark class="' + cls + '">' + body + '</mark>' + tail);
    for (const change of row.changes) {
        const common = esc(row.before.slice(offset, change.start));
        const before = esc(row.before.slice(change.start, change.end));
        const width = change.cellStart !== undefined ? change.cellWidth : undefined;
        const cell = (text: string) => width ? '<span class="cell">' + text + '</span>' : text;
        oldHtml += common + cell(mark(before, 'd'));
        newHtml += common + cell(mark(esc(change.text.slice(0, width)), 'a'));
        if (width && change.text.length > width) newHtml += mark(esc(change.text.slice(width)), 'a spill');
        offset = change.end;
    }
    const tail = esc(row.before.slice(offset));
    return { oldHtml: oldHtml + tail, newHtml: newHtml + tail };
}

async function revealLocation(file: string, line: number, column = 0, sourceColumn?: vscode.ViewColumn): Promise<void> {
    try {
        if ((await fs.stat(file)).size >= LARGE_FILE_THRESHOLD_BYTES) {
            await vscode.commands.executeCommand('extension.openLsdynaLocation', file, line, false, column);
            return;
        }
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
        const safeLine = Math.max(0, Math.min(Math.max(0, line), Math.max(0, doc.lineCount - 1)));
        const pos = new vscode.Position(safeLine, Math.max(0, column));
        const editor = await vscode.window.showTextDocument(doc, { preview: true, preserveFocus: false, viewColumn: sourceColumn ?? vscode.ViewColumn.One });
        editor.selection = new vscode.Selection(pos, pos);
        editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    } catch { /* File may have moved after preview opened. */ }
}

function buildStatePayload(session: ScopeSession, value: string, evalSeq: number, evaluated: CandidateEvaluation, limits: Map<string, number>): WorkbenchStatePayload {
    const { scope, readonlyFiles } = session;
    const readonlySet = new Set(readonlyFiles);
    const allPaths = [...evaluated.rows.keys(), ...scope.excluded.map(e => e.file)];
    const hints = directoryHints(allPaths);
    const seen = new Set(session.shared.map(entry => entry.file));
    const owners = new Map<string, string[]>();
    const rootHints = directoryHints(session.roots);
    for (const part of scope.linked || []) {
        for (const file of new Set(part.occurrences.map(o => o.file))) {
            if (!owners.has(file)) owners.set(file, []);
            owners.get(file)!.push(shortLabel(part.root, rootHints));
        }
    }
    const files: PreviewFilePayload[] = [...evaluated.rows].map(([file, group]) => {
        const label = shortLabel(file, hints);
        let editCount = 0, hasOverflow = false;
        const rows: PreviewFilePayload['rows'] = [];
        const limit = limits.get(file) ?? 80;
        const keywords = new Set<string>();
        for (const row of group.values()) {
            hasOverflow ||= row.status === 'overflow';
            keywords.add(row.keywordHeader);
            editCount += row.count;
            if (rows.length >= limit) continue;
            rows.push({
                line: row.line, keywordHeader: row.keywordHeader, firstCol: row.changes[0]?.start ?? 0,
                ...rowHtml(row),
                widthText: row.overflow && `${row.overflow.used}/${row.overflow.width}`,
                ariaLabel: (row.before === row.after ? label + ' L' + (row.line + 1) + ' ' + row.before.trim()
                    : i18n.get('renameRowAria', label, row.line + 1, row.before.trim(), row.after.trim())) + (row.overflow ? i18n.get('renameWidth', row.overflow.used, row.overflow.width) : ''),
            });
        }
        const decks = owners.get(file);
        return { file, label, readonly: readonlySet.has(file) || seen.has(file), hasOverflow, editCount, rows,
            sharedBy: decks?.length > 1 ? {
                label: i18n.get('renameSharedTag', decks.length),
                detail: i18n.get('renameSharedDetails', decks.join('\n')),
            } : undefined,
            keywords: [...keywords], more: group.size > rows.length };
    });
    const excluded: PreviewExcludedPayload[] = scope.excluded.map(item => ({
        file: item.file, label: shortLabel(item.file, hints), line: item.line,
        reasonText: i18n.get(item.reason === 'local-shadow' ? 'renameExcludedLocalShadow' : 'renameExcludedOtherScope'),
    }));
    const dirty = session.direct && [...evaluated.rows.keys()].find(file =>
        session.snapshots.get(file)?.document?.isDirty || dirtyTarget(file));
    const kind: WorkbenchStatePayload['kind'] = session.shared.length ? 'shared' : readonlyFiles.length || dirty ? 'readonly' : evaluated.kind;
    let alertMessage: string | undefined;
    let alertTarget: WorkbenchStatePayload['alertTarget'];
    let joinLabel: string | undefined;
    if (kind === 'shared') {
        const roots = [...new Set(session.shared.flatMap(s => s.roots))];
        const names = directoryHints([...session.roots, ...roots]);
        const first = shortLabel(roots[0], names);
        alertMessage = session.shared.length > 1 && roots.length > 1 ? i18n.get('renameSharedGroup', roots.length)
            : i18n.get(roots.length === 1 ? 'renameShared' : 'renameSharedMany',
                shortLabel(session.shared[0].file, hints), roots.length === 1 ? first : roots.length);
        joinLabel = i18n.get(roots.length === 1 ? 'renameJoin' : 'renameJoinAll');
    } else if (kind === 'readonly') {
        const ro = dirty || readonlyFiles[0];
        alertMessage = dirty ? shortLabel(ro, hints) + ' · ' + i18n.get('renameDirty') : i18n.get('renameErrReadonlyShort', shortLabel(ro, hints));
        alertTarget = { file: ro, line: evaluated.rows.get(ro)?.keys().next().value ?? 0 };
    } else {
        const issue = nameIssue(scope, value, evaluated, hints);
        alertMessage = issue?.message;
        alertTarget = issue?.target;
    }
    if (!alertMessage && (scope.linked || [scope]).some(part => part.encryptedUsePossible))
        alertMessage = i18n.get('renameEncrypted');
    const bottleneckTip = scope.bottleneck
        ? i18n.get('renameBottleneckTip', shortLabel(scope.bottleneck.file, hints), scope.bottleneck.line + 1, scope.bottleneck.keywordHeader, scope.bottleneck.cellWidth)
        : undefined;
    return {
        casesHeading: scope.linked ? i18n.get('renameCasesHeading') : undefined,
        directNotice: session.direct ? i18n.get('renameDirectNotice') : undefined,
        cases: scope.linked?.map(part => {
            const def = part.occurrences.find(o => o.definition)!;
            return { name: shortLabel(part.root, rootHints), path: part.root, file: def.file, line: def.line,
                definition: 'value' in def.token ? def.token.value : def.sourceLine.trim() };
        }),
        type: 'state', evalSeq, locale: i18n.getLanguage(), root: [...session.roots, ...session.directories, ...[...session.skipped].map(p => i18n.get('renameSkipped', p))].join('\n'), rootLabel: scope.linked ? i18n.get('renameRootCount', scope.linked.length) : path.basename(scope.root),
        from: scope.from, value, maxAllowedLength: scope.maxAllowedLength, bottleneckTip, kind, alertMessage, alertTarget, joinLabel,
        canApply: !dirty && !session.shared.length && !readonlyFiles.length && evaluated.canApply,
        applyText: session.direct ? plural(files.length, 'renameSaveOne', 'renameSave') : i18n.get('renameApply'),
        summaryText: formatCompactSummary(files.length, scope.occurrences.length), files, excluded,
    };
}

function workbenchLabels(): WorkbenchLabels {
    return {
        title: i18n.get('renameInputTitle'), placeholder: i18n.get('renameInputTitle'),
        changeRootTitle: i18n.get('renameChangeRootTitle'), filterPlaceholder: i18n.get('renameFilterPlaceholder'),
        expand: i18n.get('renameExpandAll'), collapse: i18n.get('renameCollapseAll'),
        apply: i18n.get('renameApply'), cancel: i18n.get('renameCancel'),
        unchanged: i18n.get('renameExcluded'), clear: i18n.get('renameClear'),
        more: i18n.get('renameMore'), working: i18n.get('renameAnalyzing'), saving: i18n.get('renameApplying'),
        open: i18n.get('renameOpenShort'), recheck: i18n.get('renameRecheck'), noMatch: i18n.get('renameNoFilterMatch'),
    };
}

function canUseFastPath(session: ScopeSession, currentFile: string): boolean {
    return !session.scope.encryptedUsePossible && !session.direct && !session.scope.linked && !session.shared.length &&
        !session.readonlyFiles.length && !session.scope.excluded.length &&
        session.touched.size === 1 && session.touched.has(currentFile);
}

function nameIssue(scope: ParameterRenameScope, value: string, check: ReturnType<typeof checkRenameName>,
    hints?: Map<string, string>): { message: string; target?: { file: string; line: number } } | undefined {
    if (check.kind === 'invalid') {
        if (value.length > MAX_PARAMETER_NAME_LENGTH) return { message: i18n.get('renameNameLimit', MAX_PARAMETER_NAME_LENGTH) };
        return { message: i18n.get(isReservedParameterName(value) ? 'renameReserved' : 'renameErrInvalid') };
    }
    const label = (file: string) => hints ? shortLabel(file, hints) : path.basename(file);
    if (check.collision) {
        const target = check.collision;
        return { message: i18n.get('renameErrCollision', value, label(target.file), target.line + 1), target };
    }
    if (check.kind === 'overflow') {
        const target = scope.bottleneck;
        if (target && value.length > scope.maxAllowedLength) {
            return { message: i18n.get('renameFieldLimit', label(target.file), target.line + 1, scope.maxAllowedLength), target };
        }
        return { message: i18n.get('renameTransform') };
    }
}

type FastResult = { mode: 'apply'; candidate: CandidateEvaluation } | { mode: 'escalate'; value: string } | { mode: 'cancel' };

function runFastInputBox(session: ScopeSession, initialValue: string): Promise<FastResult> {
    return new Promise(resolve => {
        const box = vscode.window.createInputBox();
        let done = false;
        const finish = (result: FastResult = { mode: 'cancel' }) => {
            if (done) return;
            done = true;
            box.dispose();
            resolve(result);
        };
        box.title = i18n.get('renameInputTitle');
        box.value = initialValue;
        const { scope } = session;
        box.prompt = i18n.get('renameFastMeta', plural(scope.occurrences.length, 'renameCountOne', 'renameCountMany'), scope.maxAllowedLength);
        box.buttons = [{ iconPath: new vscode.ThemeIcon('preview'), tooltip: i18n.get('renameOpenWorkbench') }];
        box.onDidChangeValue(val => { box.validationMessage = nameIssue(scope, val, checkRenameName(scope, val))?.message; });
        box.onDidTriggerButton(() => finish({ mode: 'escalate', value: box.value }));
        box.onDidAccept(() => {
            if (box.value === scope.from) return finish();
            if (box.validationMessage) return;
            const candidate = evaluateRenameCandidate(scope, box.value);
            if (!candidate.canApply) {
                box.validationMessage = nameIssue(scope, box.value, candidate)?.message;
                return;
            }
            finish({ mode: 'apply', candidate });
        });
        box.onDidHide(() => finish());
        closeActive = () => finish();
        box.show();
    });
}

async function applyTextChanges(session: ScopeSession, evaluated: CandidateEvaluation) {
    // TextEditor.edit respects VS Code’s session-only read-only mode. WorkspaceEdit bypasses it.
    const first = session.snapshots.get(evaluated.changes[0].file)!;
    const editor = session.touched.size === 1 && vscode.window.visibleTextEditors.find(e => e.document === first.document);
    const range = (c: CandidateEvaluation['changes'][number]) => new vscode.Range(c.line, c.start, c.line, c.end);
    if (editor) {
        const applied = await editor.edit(edit => {
            for (const c of evaluated.changes) edit.replace(range(c), c.text);
        });
        if (applied && editor.document.version === first.version) throw new RenameProblem('renameReadOnly', first.file);
        return applied;
    }
    const edit = new vscode.WorkspaceEdit();
    for (const c of evaluated.changes) edit.replace(session.snapshots.get(c.file)!.document.uri, range(c), c.text);
    return vscode.workspace.applyEdit(edit);
}

async function commitRename(session: ScopeSession, evaluated: CandidateEvaluation, cancelled: () => boolean, onWrite?: () => void) {
    if (!evaluated.canApply || session.shared.length || session.readonlyFiles.length)
        throw new RenameProblem('renameUnsupported', session.scope.root);
    // The workbench only submits its verified revision. The quick path has no preview.
    if (!onWrite) await verifyRename(session.scope, evaluated, cancelled);
    await session.validate();
    if (cancelled() || writing) throw new vscode.CancellationError();
    writing = true;
    try {
        onWrite?.();
        if (session.direct) {
            await saveDirect(evaluated.rows, session.validate, cancelled, session.scope.from, evaluated.to);
            return;
        }
        if (!await applyTextChanges(session, evaluated)) throw new Error(i18n.get('renameFailed'));
        for (const [file, rows] of evaluated.rows) {
            const doc = session.snapshots.get(file)!.document;
            for (const row of rows.values()) {
                if (doc.isClosed || row.line >= doc.lineCount || doc.lineAt(row.line).text !== row.after)
                    throw new RenameProblem('renameMismatch', file, row.line);
            }
        }
        const summary = formatAppliedSummary(evaluated.rows.size, evaluated.changes.length - session.definitions, session.definitions);
        vscode.window.setStatusBarMessage(i18n.get('renameApplied', session.scope.from, evaluated.to, summary), 8000);
    } finally { writing = false; }
}

export function showRenameError(error: unknown, sourceColumn?: vscode.ViewColumn): void {
    if (error instanceof vscode.CancellationError) return;
    const channel = getOutputChannel();
    if (error instanceof RenameProblem) {
        const hasLine = error.line >= 0;
        const location = hasLine ? `${path.basename(error.file)}:${error.line + 1}` : path.basename(error.file);
        const keyword = error.reason === 'renameUnsupportedField' && error.detail;
        const text = [i18n.get(error.reason), keyword, location].filter(Boolean).join(' · ');
        channel.appendLine(`[${new Date().toISOString()}] ${i18n.get(error.reason)} — ${error.file}${hasLine ? `:${error.line + 1}` : ''}${error.detail ? ` (${error.detail})` : ''}`);
        const actions = path.isAbsolute(error.file) ? [i18n.get('renameOpenFile'), i18n.get('renameViewDetails')] : [i18n.get('renameViewDetails')];
        void Promise.resolve(vscode.window.showErrorMessage(text, ...actions)).then(selected => {
            if (selected === i18n.get('renameOpenFile')) return revealLocation(error.file, hasLine ? error.line : 0, 0, sourceColumn);
            if (selected === i18n.get('renameViewDetails')) channel.show(true);
        });
        return;
    }
    const message = error instanceof Error ? error.message : i18n.get('renameFailed');
    channel.appendLine(`[${new Date().toISOString()}] ${message}`);
    void vscode.window.showErrorMessage(message);
}

function runWithProgress<T>(document: vscode.TextDocument, work: (token: vscode.CancellationToken) => Promise<T>): Promise<T | undefined> {
    return Promise.resolve(vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: i18n.get('renameAnalyzing'), cancellable: true },
        async (_, token) => {
            try {
                const value = await work(token);
                return token.isCancellationRequested ? undefined : value;
            } catch (error) {
                if (token.isCancellationRequested) return;
                // A remembered selection that no longer resolves must not trap subsequent F2 attempts.
                await forgetRenameRoots(document);
                throw error;
            }
        }));
}

function trackDefinition(initial: ScopeSession, getSession: () => ScopeSession, invalidate: () => void) {
    // Track the original definition, even if F2 was invoked on a reference.
    const definition = initial.scope.occurrences.find(o => o.definition)!;
    const source = getSession().snapshots.get(definition.file)!.document;
    let offset = source?.offsetAt(new vscode.Position(definition.line, definition.token.startChar));
    let lost = false;
    const watch = vscode.workspace.onDidChangeTextDocument(event => {
        if (!event.contentChanges.length || writing || !getSession().snapshots.has(event.document.uri.fsPath) &&
            ![...getSession().snapshots.values()].some(s => s.document === event.document)) return;
        if (event.document === source) {
            const previous = offset;
            for (const change of event.contentChanges) {
                if (change.rangeOffset + change.rangeLength <= previous) offset += change.text.length - change.rangeLength;
                else if (change.rangeOffset < previous + definition.token.length) lost = true;
            }
        }
        invalidate();
    });
    return {
        definition, watch,
        get lost() { return lost || !!source?.isClosed; },
        position: () => source?.positionAt(offset) ?? new vscode.Position(definition.line, definition.token.startChar),
    };
}

async function renderPreview(session: ScopeSession, value: string, seq: number, limits: Map<string, number>,
    obsolete: () => boolean, post: (state: WorkbenchStatePayload & { checking?: boolean }) => void) {
    const candidate = evaluateRenameCandidate(session.scope, value);
    const payload = buildStatePayload(session, value, seq, candidate, limits);
    if (payload.canApply) {
        post({ ...payload, canApply: false, checking: true });
        try {
            await verifyRename(session.scope, candidate, obsolete);
            if (obsolete()) return;
            session.checkVersions();
        } catch (error) {
            if (obsolete()) return;
            if (error instanceof RenameProblem && error.reason === 'renameChanged') return null;
            payload.canApply = false;
            payload.kind = 'invalid';
            payload.alertMessage = i18n.get(error instanceof RenameProblem ? error.reason : 'renameUnsupported');
            if (error instanceof RenameProblem && error.line >= 0)
                payload.alertTarget = { file: error.file, line: error.line };
        }
    }
    post(payload);
    return payload.canApply ? candidate : undefined;
}

function assertAnchor(scope: ParameterRenameScope, file: string, pos: vscode.Position) {
    if (!scope.occurrences.some(o => o.definition && o.file === file && o.line === pos.line && o.token.startChar === pos.character))
        throw new RenameProblem('renameChanged', file);
}

function openWorkbench(
    initial: ScopeSession, initialValue: string, document: vscode.TextDocument,
    from: string, current: () => boolean, sourceColumn?: vscode.ViewColumn,
): Promise<void> {
    const panel = vscode.window.createWebviewPanel('lsdyna.renamePreview', i18n.get('renamePreview'), vscode.ViewColumn.Beside,
        { enableScripts: true, localResourceRoots: [], retainContextWhenHidden: true });
    return new Promise(resolve => {
        let session = initial, value = initialValue, revision = 0, stale = false, closed = false;
        let preview: CandidateEvaluation | undefined, busy = false;
        const limits = new Map<string, number>();
        const post = (message: object) => { if (!closed && current()) void panel.webview.postMessage(message); };
        const invalidate = (defer = false) => {
            stale = true;
            preview = undefined;
            if (!defer) post({ type: 'stale', message: i18n.get('renameStaleShort') });
        };
        const render = async (seq: number, reset = false) => {
            if (stale) return invalidate();
            const id = ++revision;
            preview = undefined;
            const obsolete = () => closed || stale || !current() || revision !== id;
            const checked = await renderPreview(session, value, seq, limits, obsolete, message => {
                post({ ...message, revision: id, reset });
                reset = false;
            });
            if (obsolete()) return;
            if (checked === null) return invalidate();
            preview = checked;
        };
        const anchor = trackDefinition(initial, () => session, () => invalidate(busy));
        const { definition, watch } = anchor;
        const close = () => panel.dispose();
        closeActive = close;
        panel.onDidDispose(() => {
            closed = true;
            watch.dispose();
            if (closeActive === close) closeActive = undefined;
            resolve();
        });
        panel.webview.onDidReceiveMessage(async msg => {
            if (closed || !current() || !msg || typeof msg !== 'object') return;
            if (msg.type === 'cancel') return writing ? undefined : close();
            if (busy) return;
            const seq = Number(msg.evalSeq) || 0;
            if (msg.type === 'ready') return render(0);
            if (msg.type === 'reveal') {
                if (session.snapshots.has(msg.file)) void revealLocation(msg.file, Number(msg.line) || 0, Number(msg.col) || 0, sourceColumn);
                return;
            }
            if (msg.type === 'updateName') { value = String(msg.value ?? ''); render(seq); return; }
            if (msg.type === 'more') {
                if (stale || !session.touched.has(msg.file) || msg.value !== value) return render(seq);
                limits.set(msg.file, (limits.get(msg.file) ?? 80) + 160);
                if (!preview) return render(seq);
                post({ ...buildStatePayload(session, value, seq, preview, limits), revision });
                return;
            }
            busy = true;
            try {
                if (['recheck', 'changeRoot', 'join'].includes(msg.type)) {
                    ++revision;
                    preview = undefined;
                    value = String(msg.value ?? value);
                    const next = await updateRoots(msg.type, document, from, session);
                    if (!next || closed || !current()) return render(seq);
                    if (anchor.lost) throw new RenameProblem('renameChanged', definition.file);
                    const pos = anchor.position();
                    const refreshed = await runWithProgress(document, tok => analyzeScope(next,
                        { file: definition.file, line: pos.line, character: pos.character }, from, tok,
                        searchDirectories(document, next), session.discover));
                    if (!refreshed || closed || !current()) return render(seq);
                    assertAnchor(refreshed.scope, definition.file, pos);
                    session = refreshed;
                    stale = false;
                    limits.clear();
                    render(seq, true);
                } else if (msg.type === 'apply') {
                    if (stale || !preview || msg.revision !== revision || msg.value !== preview.to ||
                        !preview.canApply || session.shared.length || session.readonlyFiles.length) return render(seq);
                    const confirmed = preview;
                    preview = undefined;
                    await commitRename(session, confirmed, () => closed || stale || !current(), () => post({ type: 'writing' }));
                    close();
                }
            } catch (error) {
                if (error instanceof vscode.CancellationError) return render(seq);
                if (closed || !current()) return msg.type === 'apply' ? showRenameError(error, sourceColumn) : undefined;
                if (error instanceof RenameProblem && error.reason === 'renameReadOnly') {
                    session.readonlyFiles.push(error.file);
                    render(seq);
                } else {
                    invalidate();
                    if (!(error instanceof RenameProblem && error.reason === 'renameChanged') || anchor.lost)
                        showRenameError(error, sourceColumn);
                }
            } finally { busy = false; }
        });
        panel.webview.html = renderWorkbenchShell(randomBytes(16).toString('hex'), i18n.getLanguage(), workbenchLabels(), initialValue);
    });
}

export async function renameParameter(at?: vscode.Position, expected?: { name: string; version: number }): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.languageId !== 'lsdyna' || writing) return;
    const id = ++generation;
    closeActive?.();
    closeActive = undefined;
    const current = () => generation === id;
    const { document, viewColumn } = editor;
    const position = at ?? editor.selection.active;
    try {
        if (document.uri.scheme !== 'file') throw new Error(i18n.get('parameterFileRequired'));
        if (!current() || (!shouldSkipAutomaticDocumentScan(document) && !await prepareDocumentPresentation(document))) return;
        const unchanged = createDocumentReadGuard(document);
        const param = await getScopedParameterAtCursor(document, position, unchanged);
        if (!current() || !unchanged()) return;
        if (expected && (editor !== vscode.window.activeTextEditor || expected.version !== document.version || expected.name !== param?.name))
            return void vscode.window.showWarningMessage(i18n.get('renameTargetChanged'));
        if (!param?.name) { vscode.window.setStatusBarMessage(i18n.get('renameNotOnParameter'), 4000); return; }
        const from = param.name;
        const main = await chooseRoot(document, from);
        if (!main?.length || !current() || !unchanged()) return;
        const file = await fs.realpath(document.uri.fsPath);
        const session = await runWithProgress(document, tok => analyzeScope(main, { file, line: position.line, character: position.character }, from, tok,
            searchDirectories(document, main)));
        if (!session || !current() || !unchanged()) return;
        let value = from;
        if (canUseFastPath(session, file)) {
            const fast = await runFastInputBox(session, from);
            if (!current() || fast.mode === 'cancel') return;
            closeActive = undefined;
            if (fast.mode === 'apply') { await commitRename(session, fast.candidate, () => !current()); return; }
            value = fast.value;
        }
        await openWorkbench(session, value, document, from, current, viewColumn);
    } catch (error) {
        if (current() && !(error instanceof vscode.CancellationError)) showRenameError(error, viewColumn);
    } finally { if (current()) closeActive = undefined; }
}
