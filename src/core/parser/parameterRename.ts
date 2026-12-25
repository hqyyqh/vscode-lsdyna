import type { ParsedParameterDefinition } from './parameterSyntax';
import { parameterKey, classifyParameterKeyword, isValidParameterName, scanBareParameterReferences } from './parameterSyntax';
import { createParameterLineScanner, type ParameterReference } from './parameterScanner';
import { globalInputFormatFromKeywordLine, type KeywordInputFormatMode } from './inputFormat';
import { classifyKeywordLine } from './keywordLine';
import { createPgpScan } from './pgp';
import { classifyOpaqueCommentDirective, isColumnZeroKeywordBoundary } from './opaqueCommentRange';
const { collectIncludeDirectivesForRename } = require('./includeScanner');
const path = require('path');

/** Matches `isValidParameterName` (`/^[A-Za-z_][A-Za-z0-9_]{0,8}$/`). */
export const MAX_PARAMETER_NAME_LENGTH = 9;

type Token = ParsedParameterDefinition | ParameterReference;
export type Replacement = { start: number; end: number; text: string };

/** Only a standalone token may consume the padding of an entire physical cell. */
export function parameterReplacement(line: string, token: Token, name: string): Replacement | undefined {
    if (!isValidParameterName(name)) return;
    if ('format' in token) {
        if (!token.format.endsWith('fixed'))
            return { start: token.startChar, end: token.startChar + token.length, text: name };
        const width = token.format === 'long-fixed' ? 20 : 10;
        const start = token.sequence * width * 2;
        const prefix = line.slice(start, token.startChar);
        let value = prefix + name;
        if (value.length > width) value = prefix.slice(0, Math.max(prefix.trimEnd().length, width - name.length)) + name;
        if (value.length > width) return;
        return { start, end: start + width, text: value.padEnd(width) };
    }
    if (token.uncertainLayout || token.commaWidth && name.length + (token.negated ? 2 : 1) > token.commaWidth) return;
    if (token.cell) {
        const { start, width } = token.cell;
        const end = Math.min(start + width, line.length);
        if (line.slice(start, end).trim() !== line.slice(token.startChar, token.startChar + token.length)) return;
        const value = (token.syntax === 'bare' ? '' : token.negated ? '-&' : '&') + name;
        if (value.length > width) return;
        // Preserve right alignment, existing indentation and short final cells.
        if (token.startChar + token.length === start + width)
            return { start, end, text: value.padStart(width) };
        const leading = Math.min(token.startChar - start, width - value.length);
        const text = line.slice(start, start + leading) + value;
        return { start, end, text: end - start < width ? text : text.padEnd(width) };
    }
    return { start: token.nameStartChar, end: token.nameStartChar + token.nameLength, text: name };
}

export type Deck = {
    file: string; lines: string[];
    // Disk-only mesh projections retain physical line numbers, with gaps for numeric data.
    retained?: number[]; ordinals?: Map<number, number>;
    directives?: Awaited<ReturnType<typeof collectIncludeDirectivesForRename>>;
};
type ReadDeck = (name: string, directories: string[]) => Promise<Deck>;
export type RenameChange = Replacement & {
    file: string;
    line: number;
    definition: boolean;
    cellStart?: number;
    cellWidth?: number;
};
export type ExcludedEntry = { file: string; line: number; reason: 'local-shadow' | 'other-scope' };
export type ScopedOccurrence = {
    file: string;
    line: number;
    keywordHeader: string;
    definition: boolean;
    token: Token;
    sourceLine: string;
    maxNameLength?: number;
    cellStart?: number;
    cellWidth?: number;
};
export type ParameterRenameScope = {
    root: string;
    from: string;
    selectedOwner: string;
    linked?: ParameterRenameScope[];
    encryptedUsePossible?: boolean;
    visitOrder: string[];
    occurrences: ScopedOccurrence[];
    excluded: ExcludedEntry[];
    occupiedNames: Map<string, { file: string; line: number }>;
    maxAllowedLength: number;
    bottleneck?: { file: string; line: number; keywordHeader: string; cellWidth: number };
    decks: Map<string, Deck>;
    formats: Map<string, KeywordInputFormatMode>;
};
export type EvaluatedRow = {
    line: number;
    keywordHeader: string;
    before: string;
    after: string;
    changes: RenameChange[];
    count: number;
    status: 'ok' | 'overflow';
    overflow?: { used: number; width: number };
};
export type CandidateEvaluation = {
    kind: 'ready' | 'same' | 'invalid' | 'collision' | 'overflow';
    canApply: boolean;
    to: string;
    collision?: { file: string; line: number };
    overflowCount: number;
    changes: RenameChange[];
    rows: Map<string, Map<number, EvaluatedRow>>;
};

type RawOccurrence = { file: string; token: Token; owner: string; line: number; keywordHeader: string };

export class RenameProblem extends Error {
    constructor(public reason: string, public file: string, public line = -1, public detail?: string) { super(reason); }
}

/** Allow caret at token end only when it does not abut another identifier character. */
export function matchesTokenCursor(line: string, token: { startChar: number; length: number }, character: number): boolean {
    const end = token.startChar + token.length;
    if (character >= token.startChar && character < end) return true;
    return character === end && !/[A-Za-z0-9_]/.test(line[character] || '');
}

function cellBounds(sourceLine: string, token: Token): { cellStart?: number; cellWidth?: number; maxNameLength?: number } {
    if ('format' in token && token.format.endsWith('fixed')) {
        const cellWidth = token.format === 'long-fixed' ? 20 : 10;
        const cellStart = token.sequence * cellWidth * 2;
        const prefixLen = sourceLine.slice(cellStart, token.startChar).trimEnd().length;
        return { cellStart, cellWidth, maxNameLength: Math.max(0, cellWidth - prefixLen) };
    }
    if (!('format' in token) && token.cell) {
        const prefixLen = token.syntax === 'bare' ? 0 : token.negated ? 2 : 1;
        return { cellStart: token.cell.start, cellWidth: token.cell.width, maxNameLength: Math.max(0, token.cell.width - prefixLen) };
    }
    if (!('format' in token) && token.commaWidth) {
        const prefixLen = token.negated ? 2 : 1;
        return { cellWidth: token.commaWidth, maxNameLength: Math.max(0, token.commaWidth - prefixLen) };
    }
    return {};
}

function relevantTokens(symbols: ReturnType<ReturnType<typeof createParameterLineScanner>>, names: Set<string>) {
    const tokens: Token[] = [...symbols.definitions, ...symbols.references];
    for (const segment of symbols.expressionSegments) tokens.push(...scanBareParameterReferences(segment, names));
    return tokens.filter(token => names.has(parameterKey(token.name))).sort((a, b) => a.startChar - b.startChar);
}

function buildScopeResult(
    root: string, from: string, selectedOwner: string,
    raw: Iterable<RawOccurrence>, visitOrder: string[],
    ownerInfo: Map<string, { file: string; line: number; local: boolean }>,
    occupiedNames: Map<string, { file: string; line: number }>,
    decks: Map<string, Deck>,
    formats: Map<string, KeywordInputFormatMode>,
): ParameterRenameScope {
    const occurrences: ScopedOccurrence[] = [];
    const excluded = new Map<string, ExcludedEntry>();
    let maxAllowedLength = MAX_PARAMETER_NAME_LENGTH;
    let bottleneck: ParameterRenameScope['bottleneck'];
    for (const { file, line, token, owner, keywordHeader } of raw) {
        if (owner !== selectedOwner) {
            if (!excluded.has(file)) {
                const info = ownerInfo.get(owner);
                excluded.set(file, { file, line: info?.file === file ? info.line : line, reason: info?.local ? 'local-shadow' : 'other-scope' });
            }
            continue;
        }
        const sourceLine = decks.get(file)!.lines[line];
        const bounds = cellBounds(sourceLine, token);
        if (bounds.maxNameLength !== undefined && bounds.maxNameLength < maxAllowedLength) {
            maxAllowedLength = bounds.maxNameLength;
            bottleneck = { file, line, keywordHeader, cellWidth: bounds.cellWidth! };
        }
        occurrences.push({ file, line, keywordHeader, definition: 'format' in token, token, sourceLine, ...bounds });
    }
    return { root, from, selectedOwner, visitOrder, occurrences, excluded: [...excluded.values()], occupiedNames, maxAllowedLength, bottleneck, decks, formats };
}

function ambiguousReference(ref: ParameterReference, from: string, text: string) {
    const name = parameterKey(ref.name);
    if (!ref.uncertainLayout || !name.startsWith(from)) return false;
    // In an unknown fixed layout a numeric suffix may be an adjacent ID.
    return name === from || ref.crossesCell || !text.includes(',') && /^\d+$/.test(ref.name.slice(from.length));
}

function recordNames(symbols: ReturnType<ReturnType<typeof createParameterLineScanner>>, from: string,
    file: string, line: number, used: Map<string, number>, occupiedNames: ParameterRenameScope['occupiedNames']) {
    for (const def of symbols.definitions) {
        if (def.normalizedName === from) continue;
        if (def.options.local) used.set(def.normalizedName, line);
        else if (!occupiedNames.has(def.normalizedName)) occupiedNames.set(def.normalizedName, { file, line });
    }
    for (const ref of symbols.references) {
        const name = parameterKey(ref.name);
        if (name !== from && !used.has(name)) used.set(name, line);
    }
    // A previously unresolved bare reference must not bind to the new name.
    for (const segment of symbols.expressionSegments) {
        for (const [name] of segment.text.toUpperCase().matchAll(/\b[A-Za-z_][A-Za-z0-9_]{0,8}\b/g)) {
            if (name !== from && !used.has(name)) used.set(name, line);
        }
    }
}

function scopeNames(occupiedNames: ParameterRenameScope['occupiedNames']) {
    const relatives = new Map<string, Set<string>>();
    const localNames = new Map<string, Map<string, number>>();
    function enter(file: string, stack: Set<string>) {
        // Files on the same include chain can share a local binding. Siblings cannot.
        if (!relatives.has(file)) relatives.set(file, new Set());
        for (const ancestor of stack) {
            relatives.get(file)!.add(ancestor);
            relatives.get(ancestor)!.add(file);
        }
        if (!localNames.has(file)) localNames.set(file, new Map());
        return localNames.get(file)!;
    }
    function finish(owner: { file: string; local: boolean }) {
        for (const [file, used] of localNames) {
            if (owner.local && !relatives.get(owner.file)!.has(file)) continue;
            for (const [name, line] of used) if (!occupiedNames.has(name)) occupiedNames.set(name, { file, line });
        }
    }
    return { enter, finish };
}

// Entity ID offsets are unrelated to spelling. Check the target parameter on
// its actual data row, independently of the entity indexer's offset diagnostics.
function checkTransformRow(text: string, from: string, refs: ParameterReference[], file: string, line: number) {
    for (const match of text.matchAll(/&([a-z_][a-z0-9_]*)/gi)) {
        if (parameterKey(match[1]) === from && !refs.some(ref => parameterKey(ref.name) === from && !ref.uncertainLayout &&
            ref.startChar <= match.index && ref.startChar + ref.length > match.index))
            throw new RenameProblem('renameTransform', file, line);
    }
}

function directoryPath(directory, root: string, file: string, line: number) {
    if (/[&^]/.test(directory.pathName)) throw new RenameProblem('renameUnsupported', file, line);
    return path.resolve(path.dirname(root), directory.searchPath);
}

function validateInclude(include, file: string, line: number) {
    if (/[&^]/.test(include.fileName)) throw new RenameProblem('renameUnsupported', file, line);
}

function unsupportedScope(text: string, header: string) {
    const kind = classifyParameterKeyword(text)?.kind;
    return kind === 'scope-control' || header.startsWith('*PARAMETER') && !kind ||
        header.startsWith('*CASE') ||
        header.startsWith('*INCLUDE') && !/^\*INCLUDE(?:[+-]|_TRANSFORM|_PATH(?:_RELATIVE)?)?$/.test(header);
}

async function renameDirectives(deck: Deck, cancelled: () => boolean) {
    const directives = deck.directives ??= await collectIncludeDirectivesForRename(deck.lines, path.dirname(deck.file), cancelled, deck.retained)
        .catch(error => { if (cancelled()) throw error; throw new RenameProblem('renameUnsupported', deck.file, 0); });
    return {
        includes: new Map<number, any>(directives.includeEntries.map(item => [item.lineIndex, item])),
        directories: new Map<number, any>(directives.pathEntries.map(item => [item.lineIndex, item])),
    };
}

function checkRenameRow(header: string, text: string, sourceKey: string, file: string, line: number,
    symbols: ReturnType<ReturnType<typeof createParameterLineScanner>>) {
    if (header === '*INCLUDE_TRANSFORM' && text.includes('&'))
        checkTransformRow(text, sourceKey, symbols.references, file, line);
    if (symbols.references.some(ref => ambiguousReference(ref, sourceKey, text)))
        throw new RenameProblem('renameUnsupportedField', file, line, header);
    if (header.startsWith('*PARAMETER') && !symbols.characterLiteral && !symbols.definitions.length &&
        !symbols.expressionSegments.length && text.toUpperCase().includes(sourceKey)) throw new RenameProblem('renameUnsupported', file, line);
    if (text.includes('^') && text.toUpperCase().includes(sourceKey)) throw new RenameProblem('renameUnsupported', file, line);
}

/** Scan in solver order to determine scope, collisions and column budgets. */
export async function inspectParameterScope(
    root: string,
    cursor: { file: string; line: number; character: number },
    from: string,
    read: ReadDeck,
    cancelled = () => false,
    linkedPositions?: Set<string>,
): Promise<ParameterRenameScope> {
    const sourceKey = parameterKey(from);
    const names = new Set([sourceKey]);
    let global: string | undefined, selected: string | undefined, work = 0;
    const stack = new Set<string>();
    const occurrences = new Map<string, RawOccurrence>();
    const exposed = new Set<string>();
    const ownerInfo = new Map<string, { file: string; line: number; local: boolean }>();
    const occupiedNames = new Map<string, { file: string; line: number }>();
    const visitOrder: string[] = [];
    const usage = scopeNames(occupiedNames);
    const decks = new Map<string, Deck>();
    const formats = new Map<string, KeywordInputFormatMode>();
    const visit = async (deck: Deck, inherited: string | undefined, mode: KeywordInputFormatMode, paths: string[]) => {
        const { file, lines } = deck;
        const fail = (reason: string, line = -1): never => { throw new RenameProblem(reason, file, line); };
        if (stack.has(file) || formats.has(file) && formats.get(file) !== mode) fail('renameAmbiguous');
        visitOrder.push(file);
        stack.add(file);
        const used = usage.enter(file, stack);
        decks.set(file, deck);
        formats.set(file, mode);
        const scan = createParameterLineScanner(false, mode);
        const { includes, directories } = await renameDirectives(deck, cancelled);
        const localPaths: string[] = [];
        let local: string | undefined, header = '', opaque = false;
        const encrypted = createPgpScan(opening => {
            const owner = local || inherited || global;
            if (opening && owner) exposed.add(owner);
        });
        for (let index = 0; index < (deck.retained || lines).length; index++) {
            const line = deck.retained ? deck.retained[index] : index;
            if (++work % 2048 === 0) await new Promise<void>(resolve => setImmediate(resolve));
            if (cancelled()) throw new Error('cancelled');
            const text = lines[line];
            if (encrypted(text)) continue;
            if (opaque && !isColumnZeroKeywordBoundary(text)) continue;
            opaque = !!classifyOpaqueCommentDirective(text);
            const keyword = classifyKeywordLine(text);
            if (keyword.isKeyword) {
                if (!keyword.indent && keyword.normalizedKeyword === '*END') break;
                header = keyword.normalizedKeyword!;
                mode = globalInputFormatFromKeywordLine(text, mode);
                if (unsupportedScope(text, header)) fail('renameUnsupported', line);
            }
            const symbols = scan(text, line, true, deck.ordinals?.get(line));
            if (opaque || keyword.isKeyword || /^\s*\$/.test(text)) continue;
            const directory = directories.get(line);
            if (directory) localPaths.push(directoryPath(directory, root, file, line));
            const include = includes.get(line);
            if (include) {
                validateInclude(include, file, line);
                const child = await read(include.fileName, [path.dirname(file), ...localPaths, ...paths]);
                await visit(child, local || inherited, include.inputFormatOverride || mode, [...localPaths, ...paths]);
                continue;
            }
            checkRenameRow(header, text, sourceKey, file, line, symbols);
            recordNames(symbols, sourceKey, file, line, used, occupiedNames);
            for (const token of relevantTokens(symbols, names)) {
                const key = JSON.stringify([file, line, token.startChar]);
                if ('format' in token) {
                    if (token.options.mutable || token.parameterType === 'C' || token.parameterUsageType) fail('renameUnsupported', line);
                    if (token.options.local) {
                        // DFLAG may ignore a nested duplicate. Renaming its parent could activate it.
                        if (local || inherited) fail('renameDuplicateLocal', line);
                        local = key;
                        ownerInfo.set(key, { file, line, local: true });
                    } else {
                        if (global || local || inherited) fail('renameAmbiguous', line);
                        global = key;
                        ownerInfo.set(key, { file, line, local: false });
                    }
                }
                const owner = local || inherited || global;
                const previous = occurrences.get(key);
                if (!owner || previous && previous.owner !== owner) fail('renameAmbiguous', line);
                occurrences.set(key, { file, line, token, owner, keywordHeader: header });
                if (linkedPositions?.has(key) || cursor.file === file && cursor.line === line && matchesTokenCursor(text, token, cursor.character)) {
                    if (selected && selected !== owner) fail('renameAmbiguous', line);
                    selected = owner;
                }
            }
        }
        stack.delete(file);
    };
    await visit(await read(root, []), undefined, 'standard', []);
    if (!selected) throw new RenameProblem('cannotRenameSymbol', cursor.file, cursor.line);
    usage.finish(ownerInfo.get(selected)!);
    return { ...buildScopeResult(root, from, selected, occurrences.values(), visitOrder, ownerInfo, occupiedNames, decks, formats),
        encryptedUsePossible: exposed.has(selected) };
}

function appendRowGroup(rows: Map<string, Map<number, EvaluatedRow>>, occ: ScopedOccurrence): EvaluatedRow {
    let group = rows.get(occ.file);
    if (!group) rows.set(occ.file, group = new Map());
    let row = group.get(occ.line);
    if (!row) {
        row = { line: occ.line, keywordHeader: occ.keywordHeader, before: occ.sourceLine, after: occ.sourceLine, count: 0, changes: [], status: 'ok' };
        group.set(occ.line, row);
    }
    row.count++;
    return row;
}

function illustrativeChange(occ: ScopedOccurrence, to: string): Replacement {
    const token = occ.token;
    if (occ.cellStart !== undefined) {
        const start = occ.cellStart;
        const prefix = 'format' in token ? occ.sourceLine.slice(start, token.startChar).trimEnd()
            : token.syntax === 'bare' ? '' : token.negated ? '-&' : '&';
        return { start, end: Math.min(start + occ.cellWidth!, occ.sourceLine.length), text: prefix + to };
    }
    const start = 'format' in token ? token.startChar : token.nameStartChar;
    return { start, end: start + ('format' in token ? token.length : token.nameLength), text: to };
}

/** Phase 2: pure synchronous evaluation for instant live-preview feedback. */
// Input changes only need the constraints already collected by the scope scan.
export function checkRenameName(scope: ParameterRenameScope, to: string): Pick<CandidateEvaluation, 'kind' | 'collision'> {
    if (to === scope.from) return { kind: 'same' };
    if (!isValidParameterName(to)) return { kind: 'invalid' };
    const collision = scope.occupiedNames.get(parameterKey(to));
    if (collision) return { kind: 'collision', collision };
    return { kind: to.length > scope.maxAllowedLength ? 'overflow' : 'ready' };
}

export function evaluateRenameCandidate(scope: ParameterRenameScope, to: string): CandidateEvaluation {
    const rows = new Map<string, Map<number, EvaluatedRow>>();
    const check = checkRenameName(scope, to);
    const changes: RenameChange[] = [];
    let overflowCount = 0;
    for (const occ of scope.occurrences) {
        const row = appendRowGroup(rows, occ);
        if (check.kind === 'same' || check.kind === 'invalid') continue;
        const rep = parameterReplacement(occ.sourceLine, occ.token, to);
        const replacement = rep ?? illustrativeChange(occ, to);
        if (!rep) {
            overflowCount++;
            row.status = 'overflow';
            const width = occ.cellWidth;
            const excess = to.length - (occ.maxNameLength ?? to.length);
            if (width && excess > 0 && (!row.overflow || excess > row.overflow.used - row.overflow.width))
                row.overflow = { used: width + excess, width };
        }
        const change = { file: occ.file, line: occ.line, definition: occ.definition, ...replacement, cellStart: occ.cellStart, cellWidth: occ.cellWidth };
        row.changes.push(change);
        if (rep) changes.push(change);
    }
    for (const group of rows.values()) for (const row of group.values()) {
        for (let j = row.changes.length - 1; j >= 0; j--) {
            const c = row.changes[j];
            row.after = row.after.slice(0, c.start) + c.text + row.after.slice(c.end);
        }
    }
    const kind = check.kind === 'ready' && overflowCount ? 'overflow' : check.kind;
    return { kind, canApply: kind === 'ready', to, collision: check.collision, overflowCount, changes, rows };
}

/** Reparse the exact edited lines with the original input format before committing any edit. */
export async function verifyRows(
    changes: RenameChange[], decks: Map<string, Deck>, formats: Map<string, KeywordInputFormatMode>,
    names: Set<string>, to: string, cancelled: () => boolean,
) {
    const rows = new Map<string, Map<number, { before: string; after: string; changes: RenameChange[] }>>();
    for (const change of changes) {
        const { file, line } = change;
        if (!rows.has(file)) rows.set(file, new Map());
        const group = rows.get(file)!;
        const before = decks.get(file)!.lines[line];
        if (!group.has(line)) group.set(line, { before, after: before, changes: [] });
        group.get(line)!.changes.push(change);
    }
    for (const [file, group] of rows) {
        const scan = createParameterLineScanner(false, formats.get(file));
        const lines = decks.get(file)!.lines;
        const { retained, ordinals } = decks.get(file)!;
        for (let n = 0; n < (retained || lines).length; n++) {
            const i = retained ? retained[n] : n;
            if (n % 2048 === 0) await new Promise<void>(resolve => setImmediate(resolve));
            if (cancelled()) throw new Error('cancelled');
            const row = group.get(i);
            if (!row) { scan(lines[i], i, false, ordinals?.get(i)); continue; }
            let end = row.before.length;
            const conflict = () => new RenameProblem('renameUnsupported', file, i);
            for (const c of row.changes.slice().reverse()) {
                if (c.end > end) throw conflict();
                row.after = row.after.slice(0, c.start) + c.text + row.after.slice(c.end);
                end = c.start;
            }
            const parsed = relevantTokens(scan(row.after, i, true, ordinals?.get(i)), names);
            if (parsed.length !== row.changes.length || parsed.some((t, j) =>
                t.name !== to || ('format' in t) !== row.changes[j].definition)) throw conflict();
        }
    }
    return rows;
}

// Replay the same include visits against the proposed texts before issuing a workspace edit.
export async function verifyRename(scope: ParameterRenameScope, ev: CandidateEvaluation, cancelled: () => boolean) {
    if (scope.linked) {
        for (const part of scope.linked) {
            const candidate = evaluateRenameCandidate(part, ev.to);
            if (!candidate.canApply) throw new RenameProblem('renameAmbiguous', part.root);
            const checked = await verifyRename(part, candidate, cancelled);
            for (const [file, group] of checked) for (const [line, row] of group) {
                if (ev.rows.get(file)?.get(line)?.after !== row.after)
                    throw new RenameProblem('renameAmbiguous', file, line);
            }
        }
        return ev.rows;
    }
    const rows = await verifyRows(ev.changes, scope.decks, scope.formats, new Set([parameterKey(scope.from), parameterKey(ev.to)]), ev.to, cancelled);
    const definition = scope.occurrences.find(o => o.definition)!;
    const fail = () => new RenameProblem('renameAmbiguous', definition.file, definition.line);
    const edited = new Map<string, Deck>();
    for (const [file, changes] of rows) {
        const deck = scope.decks.get(file)!;
        const lines = deck.retained ? Object.assign([], deck.lines) : deck.lines.slice();
        for (const [line, row] of changes) lines[line] = row.after;
        edited.set(file, { ...deck, lines, directives: undefined });
    }
    const row = rows.get(definition.file)!.get(definition.line)!;
    const def = row.changes.find(c => c.definition)!;
    const character = def.start + def.text.lastIndexOf(ev.to);
    let index = 0;
    const check = await inspectParameterScope(scope.root, { ...definition, character }, ev.to, async () => {
        const file = scope.visitOrder[index++];
        if (!file) throw fail();
        return edited.get(file) ?? scope.decks.get(file)!;
    }, cancelled);
    if (index !== scope.visitOrder.length || check.occurrences.length !== scope.occurrences.length ||
        check.occurrences.some((o, i) => {
            const previous = scope.occurrences[i];
            return previous.file !== o.file || previous.line !== o.line || previous.definition !== o.definition;
        })) throw fail();
    return rows;
}

/** Compatibility wrapper preserving single-call planning and exact error semantics. */
export async function planParameterRename(
    root: string, cursor: { file: string; line: number; character: number },
    from: string, to: string, read: ReadDeck, cancelled = () => false,
) {
    if (!isValidParameterName(to) || from === to) throw new RenameProblem('invalidParameterName', cursor.file, cursor.line);
    const scope = await inspectParameterScope(root, cursor, from, read, cancelled);
    const evaluated = evaluateRenameCandidate(scope, to);
    if (evaluated.kind === 'collision' && evaluated.collision) {
        throw new RenameProblem('renameCollision', evaluated.collision.file, evaluated.collision.line);
    }
    if (evaluated.kind === 'overflow') {
        const first = scope.occurrences.find(occ => !parameterReplacement(occ.sourceLine, occ.token, to))!;
        const wide = !('format' in first.token) && first.token.cell &&
            first.token.cell.width < to.length + (first.token.negated ? 2 : 1);
        throw new RenameProblem(wide ? 'cellInputTooWide' : 'renameUnsupported', first.file, first.line);
    }
    const rows = await verifyRename(scope, evaluated, cancelled);
    return { changes: evaluated.changes, excluded: scope.excluded, rows };
}
