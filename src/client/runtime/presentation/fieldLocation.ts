import { HEADER_SCAN_LINES, advanceLocation, prepareHeader, rememberLocation } from './fieldEvidence';
import { classifyKeywordLine, isKeywordCommentLine } from '../../../core/parser/keywordLine';
import { pgpMarker } from '../../../core/parser/pgp';
import { classifyOpaqueCommentDirective, isColumnZeroKeywordBoundary } from '../../../core/parser/opaqueCommentRange';
import { createDocumentReadGuard, documentPresentationCache } from '../workspace';
import {
    getReadyKeywordBlocksForDocument, presentationBlockAtLine, readyCardEditBlockIndex,
} from './documentPresentation';

type Span = { keywordLine: number; through: number; keywordBlockEnd?: number };
type Scan = { through: number; consumers: Set<() => boolean>; done: Promise<Span | null | undefined> };
type Ordinal = { carried: boolean; line: number; dataLineOrdinal: number; globalInputFormat: string };
type State = { version: number; spans: Span[]; ordinal?: Ordinal; scan?: Scan };
const states = new WeakMap<object, State>();

export type FieldLocation = Span & {
    ordinal?: Ordinal; document: any; version: number; line: number; keywordText: string; status: 'resolved';
};

export function matchesFieldLocation(location: FieldLocation, document, line: number) {
    return location?.status === 'resolved' && location.document === document &&
        location.version === document.version && !document.isClosed && location.line === line &&
        location.keywordLine <= line && line <= location.through;
}

// Only the prefix BEFORE this row determines its ordinal. Never retain field
// values, parameter bindings, geometry or a complete parse across edits.
export function noteOrdinal(location: FieldLocation, context) {
    if (!context.recordOrdinalOnly || !Number.isSafeInteger(context.dataLineOrdinal)) return;
    const { document, version, line, keywordLine } = location;
    if (!Number.isInteger(version) || document.version !== version || line - keywordLine < 255) return;
    const state = states.get(document);
    const ordinal = { carried: !!location.ordinal, line, dataLineOrdinal: context.dataLineOrdinal, globalInputFormat: context.globalInputFormat };
    if (state?.version === version) {
        state.ordinal = ordinal;
        if (!cachedSpan(state, line)) {
            state.spans.unshift({ keywordLine, through: line });
            if (state.spans.length > 64) state.spans.pop();
        }
    }
    else states.set(document, { version, spans: [{ keywordLine, through: line }], ordinal });
}

export function updateFieldLocation({ document, contentChanges }) {
    advanceLocation(document, contentChanges);
    const old = states.get(document);
    if (!old || old.version === document.version) return;
    states.delete(document);
    const ordinal = old.ordinal;
    if (!ordinal || old.version + 1 !== document.version || !contentChanges?.length ||
        !contentChanges.every(({ range, text }) => range?.start.line === ordinal.line &&
            range.end.line === ordinal.line && !/[\r\n]/.test(text))) return;
    const span = cachedSpan(old, ordinal.line);
    if (!span || span.keywordLine >= ordinal.line || classifyKeywordLine(document.lineAt(ordinal.line).text).isKeyword) return;
    const carried = { ...ordinal, carried: true };
    states.set(document, { version: document.version, spans: [span], ordinal: carried });
    rememberLocation({ ...span, ordinal: carried, document, version: document.version, line: ordinal.line,
        keywordText: document.lineAt(span.keywordLine).text, status: 'resolved' });
}

function nearbyOrdinal(document, span: Span, line: number) {
    const state = states.get(document);
    const previous = state?.ordinal;
    if (!previous?.carried || state.version !== document.version || Math.abs(previous.line - line) > 1 ||
        previous.line < span.keywordLine + 1 || previous.line > span.through ||
        cachedSpan(state, previous.line)?.keywordLine !== span.keywordLine) return;
    if (previous.line === line) return previous;
    // A comment has the ordinal of the next data row, just as in readFieldContext.
    const earlier = document.lineAt(Math.min(line, previous.line)).text;
    const delta = isKeywordCommentLine(earlier) ? 0 : line - previous.line;
    return { ...previous, line, dataLineOrdinal: previous.dataLineOrdinal + delta };
}

// The same slice limits apply to backward location and forward template scans.
export function fieldScanBudget() {
    let deadline = performance.now() + 4, chars = 0, lines = 0;
    return (text: string) => {
        chars += text.length;
        if (++lines < 256 && chars < 256 * 1024 && performance.now() < deadline) return false;
        lines = chars = 0;
        deadline = performance.now() + 4;
        return true;
    };
}

function indexedSpan(document, line: number): Span | null {
    const presentation = documentPresentationCache.get(document);
    const blocks = getReadyKeywordBlocksForDocument(document, { allowDiskSnapshot: false })
        ?? readyCardEditBlockIndex(document)?.blocks
        ?? (presentation?.ready && presentation.version === document.version ? presentation.blocks : null);
    const block = blocks && presentationBlockAtLine(blocks, line);
    if (!block || !Number.isInteger(block.startLine) || !Number.isInteger(block.endLine) ||
        block.startLine < 0 || block.endLine >= document.lineCount) return null;
    const text = document.lineAt(block.startLine).text;
    const key = classifyKeywordLine(text);
    const expected = String(block.rawKeyword || block.keyword || '').replace(/^\*/, '').toUpperCase();
    if (!isColumnZeroKeywordBoundary(text) || !expected || key.normalizedKeyword !== '*' + expected ||
        classifyOpaqueCommentDirective(text)?.kind !== block.opaqueKind) return null;
    return { keywordLine: block.startLine, through: block.endLine, keywordBlockEnd: block.endLine };
}

function cachedSpan(state: State, line: number) {
    const i = state.spans.findIndex(s => s.keywordLine <= line && line <= s.through);
    if (i < 0) return null;
    const [span] = state.spans.splice(i, 1);
    state.spans.unshift(span);
    return span;
}

// A local scan proves coverage only up to the request, never the full block end.
async function scanBack(document, state: State, through: number, consumers: Set<() => boolean>) {
    const shouldYield = fieldScanBudget();
    let keywordLine: number | undefined;
    const prior = state.spans.reduce((end, span) => span.through < through ? Math.max(end, span.through) : end, -1);
    for (let i = through; i >= 0; i--) {
        const known = i === prior && cachedSpan(state, i);
        if (known) {
            if (keywordLine === undefined || classifyOpaqueCommentDirective(document.lineAt(known.keywordLine).text))
                keywordLine = known.keywordLine;
            if (keywordLine === known.keywordLine) state.spans.shift();
            break;
        }
        const text = document.lineAt(i).text;
        if (text.length > 64 * 1024 || pgpMarker(text)) return null;
        if (classifyKeywordLine(text).isKeyword) keywordLine ??= i;
        // Indented keywords can start a card, but cannot end a COMMENT body.
        if (isColumnZeroKeywordBoundary(text)) {
            if (classifyOpaqueCommentDirective(text)) keywordLine = i;
            break;
        }
        if (shouldYield(text)) {
            await new Promise<void>(resolve => setImmediate(resolve));
            if (![...consumers].some(current => current())) return null;
        }
    }
    if (keywordLine === undefined) return undefined;
    const span: Span = { keywordLine, through };
    // NODE's native reader needs a complete block for its one-record fast path.
    // Avoid a forward search for short prefixes already handled by the bounded reader.
    if (through - keywordLine >= 255 && /^\*NODE(?:\s|$)/i.test(document.lineAt(keywordLine).text)) {
        for (let i = through + 1; i < document.lineCount; i++) {
            const text = document.lineAt(i).text;
            if (text.length > 64 * 1024) return null;
            if (classifyKeywordLine(text).isKeyword) break;
            span.through = i;
            if (shouldYield(text)) {
                await new Promise<void>(resolve => setImmediate(resolve));
                if (![...consumers].some(current => current())) return null;
            }
        }
        span.keywordBlockEnd = span.through;
    }
    state.spans.unshift(span);
    if (state.spans.length > 64) state.spans.pop();
    return span;
}

async function liveSpan(document, line: number, current: () => boolean) {
    let state = states.get(document);
    if (!state || state.version !== document.version || !Number.isInteger(document.version)) {
        state = { version: document.version, spans: [] };
        states.set(document, state);
    }
    while (current()) {
        const cached = cachedSpan(state, line);
        if (cached) return cached;
        const pending = state.scan;
        if (pending) {
            if (pending.through === line) pending.consumers.add(current);
            const result = await pending.done;
            if (pending.through === line) return result;
            continue;
        }
        const consumers = new Set([current]);
        const done = scanBack(document, state, line, consumers);
        state.scan = { through: line, consumers, done };
        try { return await done; }
        finally { state.scan = undefined; }
    }
    return null;
}

export async function resolveFieldLocation(document, position, token?): Promise<FieldLocation |
    { status: 'opaque' | 'outside' | 'cancelled' | 'unavailable' }> {
    const current = createDocumentReadGuard(document, token);
    const line = position.line;
    if (!current()) return { status: 'cancelled' };
    try {
        const span = indexedSpan(document, line) ?? await liveSpan(document, line, current);
        if (!current()) return { status: 'cancelled' };
        if (!span) return { status: span === undefined ? 'outside' : 'unavailable' };
        const keywordText = document.lineAt(span.keywordLine).text;
        const directive = classifyOpaqueCommentDirective(keywordText);
        if (directive && (span.keywordLine !== line || position.character >= directive.tokenEnd))
            return { status: 'opaque' };
        const ordinal = nearbyOrdinal(document, span, line);
        if (span.keywordLine >= HEADER_SCAN_LINES && !ordinal && !await prepareHeader(document, current)) return { status: current() ? 'unavailable' : 'cancelled' };
        if (!current()) return { status: 'cancelled' };
        const location: FieldLocation = { ...span, ordinal, document, version: document.version, line, keywordText, status: 'resolved' };
        if (!directive && line > span.keywordLine) rememberLocation(location);
        return location;
    } catch {
        return { status: 'unavailable' };
    }
}
