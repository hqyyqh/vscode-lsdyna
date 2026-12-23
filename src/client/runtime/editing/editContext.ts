import { classifyParameterKeyword } from '../../../core/parser/parameterSyntax';
import { getFieldData, isKeywordLineText, logDebug, workspaceState } from '../workspace';
import { getOpaqueCommentLocation } from '../presentation/documentPresentation';
import { resolveFieldLocation } from '../presentation/fieldLocation';
import { HEADER_SCAN_LINES, readyLocation } from '../presentation/fieldEvidence';
import { fieldContextForLine } from '../navigation/parameterContext';
import { resolveFieldContextAsync } from '../hover/fieldContext';
import { notifyUnsafeFormatOnce } from '../hover/completion';
import { prepareFieldInteraction } from './fieldChoices';

const vscode = require('vscode');

// A bounded miss must never be mistaken for permission to indent a fixed-width record.
export function pendingField(document, line: number) {
    if (!Number.isInteger(line) || line < 1 || line >= document.lineCount) return false;
    const text = document.lineAt(line).text;
    if (isKeywordLineText(text) || text.trimStart().startsWith('$')) return false;
    if (!readyLocation(document, line)) {
        const { state } = getOpaqueCommentLocation(document, { line, character: text.length }, { requireLiveSnapshot: true });
        if (state !== 'active') return state === 'unknown';
    }
    const result = fieldContextForLine(document, line, getFieldData());
    return result.status === 'truncated' && !(line < HEADER_SCAN_LINES && result.reason === 'deck-format-context-unavailable');
}

export async function prepareEditLine(document, line: number, current: () => boolean) {
    const token = { get isCancellationRequested() { return !current(); } };
    const position = { line, character: document.lineAt(line).text.length };
    const location = await resolveFieldLocation(document, position, token);
    if (!current()) return false;
    if (location.status !== 'resolved') return location.status === 'opaque' || location.status === 'outside';
    const options = { location, keywordLine: location.keywordLine, cancellationToken: token };
    if (workspaceState.referenceQueryClient && !await prepareFieldInteraction(document, position, options)) return false;
    if (classifyParameterKeyword(location.keywordText)) return current();
    const context = await resolveFieldContextAsync(document, line, getFieldData(), options);
    return current() && context.status === 'resolved' && !!readyLocation(document, line);
}

export async function prepareEditAtCursor(editor, line: number) {
    const { document, selection } = editor;
    const version = document.version;
    const active = vscode.window.activeTextEditor;
    const current = () => vscode.window.activeTextEditor === active && editor.document === document &&
        !document.isClosed && document.version === version && editor.selections?.length !== 0 &&
        !(editor.selections?.length > 1) && (editor.selection === selection || selection.isEqual?.(editor.selection));
    try {
        if (await prepareEditLine(document, line, current) && current()) return true;
    } catch (error) {
        logDebug(String(error));
    }
    if (current()) notifyUnsafeFormatOnce(document);
    return false;
}
