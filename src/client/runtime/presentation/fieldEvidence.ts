import type { FieldLocation } from './fieldLocation';
import { FIELD_CONTEXT_LIMITS } from '../../../core/parser/fieldContext';
import { classifyKeywordLine } from '../../../core/parser/keywordLine';
import { globalInputFormatFromKeywordLine, type KeywordInputFormatMode } from '../../../core/parser/inputFormat';

// Match the synchronous deck header probe in readFieldContext, then continue in slices.
export const HEADER_SCAN_LINES = 200;

// Share only proven boundaries and header mode. Fields and edit permissions are always re-evaluated.
type Evidence = { version: number; mode?: KeywordInputFormatMode; locations: Map<number, FieldLocation> };
const snapshots = new WeakMap<object, Evidence>();

function snapshot(document): Evidence {
    const saved = snapshots.get(document);
    if (saved && saved.version === document.version) return saved;
    const next = { version: document.version, locations: new Map() };
    if (Number.isInteger(document.version)) snapshots.set(document, next);
    return next;
}

export function readyLocation(document, line: number) {
    const saved = snapshots.get(document);
    return saved && saved.version === document.version && !document.isClosed ? saved.locations.get(line) : undefined;
}

export function rememberLocation(location: FieldLocation) {
    const state = snapshot(location.document);
    if (location.ordinal) state.mode = location.ordinal.globalInputFormat as KeywordInputFormatMode;
    state.locations.set(location.line, location);
    if (state.locations.size > 16) state.locations.delete(state.locations.keys().next().value!);
}

// A same-row replacement leaves the preceding keyword and global header intact.
export function advanceLocation(document, changes) {
    const state = snapshots.get(document);
    const line = changes?.[0]?.range?.start.line;
    const previous = state?.locations.get(line);
    if (!previous || state.version + 1 !== document.version || previous.keywordLine >= line ||
        !changes.every(c => c.range?.start.line === line && c.range.end.line === line && !/[\r\n]/.test(c.text)) ||
        classifyKeywordLine(document.lineAt(line).text).isKeyword) return;
    const next = snapshot(document);
    next.mode = state.mode;
    rememberLocation({ ...previous, ordinal: undefined, version: document.version });
}

function readHeader(document, state: Evidence, start: number, end: number) {
    for (let line = start; line < end; line++) {
        const text = document.lineAt(line).text;
        if (text.length > FIELD_CONTEXT_LIMITS.singleLineBytes || Buffer.byteLength(text, 'utf8') > FIELD_CONTEXT_LIMITS.singleLineBytes) return false;
        if (classifyKeywordLine(text).isKeyword) {
            state.mode = globalInputFormatFromKeywordLine(text);
            break;
        }
    }
    return true;
}

export function knownInputFormat(document) {
    const state = snapshot(document);
    if (!state.mode) readHeader(document, state, 0, Math.min(document.lineCount, HEADER_SCAN_LINES));
    return state.mode;
}

export async function prepareHeader(document, current: () => boolean) {
    const state = snapshot(document);
    for (let line = 0; !state.mode && line < document.lineCount; line += HEADER_SCAN_LINES) {
        if (line) await new Promise<void>(resolve => setImmediate(resolve));
        if (!current() || !readHeader(document, state, line, Math.min(document.lineCount, line + HEADER_SCAN_LINES))) return false;
    }
    return !!state.mode;
}
