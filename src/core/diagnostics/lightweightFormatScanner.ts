'use strict';

import {
    globalInputFormatFromKeywordLine, isDeckHeader, keywordInputFormat,
    stripKeywordInputFormatMarker, type KeywordInputFormatMode,
} from '../parser/inputFormat';
import { isAscii } from 'node:buffer';
import { fixedLayout, type BlockLayout, type FieldGrid } from './formatLayout';
import { nextSolidCard } from '../parser/solidCards';
import { classifyOpaqueCommentDirective, isColumnZeroKeywordBoundary } from '../parser/opaqueCommentRange';
import { isSafeCardGeometry, type CardField } from '../edit/cardCellModel';
const { createPgpScan } = require('../parser/pgp');
const { nativeInputType, placeholder } = require('../../shared/catalogFieldTypeContract');

export const MAX_FORMAT_ISSUES_PER_FILE = 20;

export type FormatIssueCode =
    | 'format-utf8-bom'
    | 'format-leading-nbsp'
    | 'format-keyword-leading-space'
    | 'format-tab'
    | 'format-comment-indent'
    | 'format-solid-blank-continuation'
    | 'format-split-number'
    | 'format-field-overflow';

export type FormatIssueSeverity = 'error' | 'warning';

export interface FormatIssue {
    code: FormatIssueCode;
    severity: FormatIssueSeverity;
    line: number;
    startChar: number;
    endChar: number;
    keyword?: string;
    field?: string;
    colStart?: number;
    colEnd?: number;
    width?: number;
    sample?: string;
}

export interface FileFormatScanSummary {
    issues: FormatIssue[];
    omittedCount: number;
}

// Document-only review. Disk indexes always keep the unfiltered scan.
export type FormatFilter = (issue: FormatIssue, keyword: string, block: number, mode: KeywordInputFormatMode) => boolean;

type BlockTraits = {
    isIncludeOrPath: boolean;
    hasFullHeadingCard1: boolean;
    hasIdHeadingCard1: boolean;
    skipSchemaNumeric: boolean;
};

const BUILTIN_HEADER_KEYWORDS = new Set([
    'KEYWORD', 'KEYWORD_ID', 'KEYWORD_JOBID', 'END', 'TITLE',
    'CASE_BEGIN', 'CASE_END', 'COMMENT', 'COMMENT_NOECHO',
]);

// R16.1.1 accepts indented comments after *KEYWORD, but not in these records.
const STRICT_COMMENT_BLOCKS = new Set([
    'NODE', 'ELEMENT_SOLID', 'ELEMENT_SHELL', 'MAT_ELASTIC', 'SECTION_SOLID',
    'PART', 'TITLE', 'INCLUDE', 'INITIAL_VELOCITY_NODE', 'CONTROL_TIMESTEP',
]);

const NUMERIC_FRAGMENT_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eEdD][+-]?\d+|[+-]\d+)?$/;

function resolvedFieldKind(field: CardField): string {
    const raw = field.displayType !== undefined
        ? field.displayType
        : (nativeInputType(field.t) ?? (typeof field.t === 'string' ? field.t : ''));
    return String(raw || '').toLowerCase();
}

function isStrictlyNumericField(field: CardField): boolean {
    if (!field || field.w >= 40 || placeholder(field.n)) return false;
    if (field.n && String(field.n).toUpperCase().startsWith('PRMR')) return false;
    const kind = resolvedFieldKind(field);
    return kind === 'integer' || kind === 'int' || kind === 'real' || kind === 'float' || kind === 'double';
}

function isRecognizedKeywordName(rawToken: string, customValid?: ReadonlySet<string>): boolean {
    const clean = stripKeywordInputFormatMarker(String(rawToken || '').trim().replace(/^\*/, '').toUpperCase());
    if (!clean || !/^[A-Z0-9][A-Z0-9_+\/-]*$/.test(clean)) return false;
    if (BUILTIN_HEADER_KEYWORDS.has(clean)) return true;
    if (customValid) {
        if (customValid.has(clean)) return true;
        for (const pattern of customValid) {
            if (pattern.endsWith('*') && clean.startsWith(pattern.slice(0, -1))) return true;
        }
    }
    const { isBuiltInKeywordName } = require('../keywordRecognition');
    return isBuiltInKeywordName(clean);
}

function classifyBlockTraits(baseWithoutStar: string): BlockTraits {
    const isIncludeOrPath = baseWithoutStar === 'INCLUDE' || baseWithoutStar.startsWith('INCLUDE_') ||
        baseWithoutStar === 'MODULE_PATH' || baseWithoutStar.startsWith('MODULE_PATH_');
    const hasFullHeadingCard1 = baseWithoutStar === 'TITLE' || baseWithoutStar === 'PART' ||
        baseWithoutStar.startsWith('PART_') || baseWithoutStar === 'KEYWORD_ID' ||
        baseWithoutStar === 'KEYWORD_JOBID' || /(?:^|_)TITLE(?:_|$)/.test(baseWithoutStar);
    const hasIdHeadingCard1 = !hasFullHeadingCard1 && /(?:^|_)ID(?:_|$)/.test(baseWithoutStar);
    const skipSchemaNumeric = isIncludeOrPath || baseWithoutStar === 'TITLE' ||
        baseWithoutStar === 'PARAMETER' || baseWithoutStar.startsWith('PARAMETER_') ||
        baseWithoutStar === 'COMMENT' || baseWithoutStar.startsWith('COMMENT_');
    return { isIncludeOrPath, hasFullHeadingCard1, hasIdHeadingCard1, skipSchemaNumeric };
}

function isAsciiDigits(buf: Uint8Array, from: number, to: number): boolean {
    for (let i = from; i < to; i++) {
        if (buf[i] < 0x30 || buf[i] > 0x39) return false;
    }
    return to > from;
}

/** Return the observed comma column, or -1 for fixed-width data. */
function checkSplitOrOverflowOnBufferGrid(
    buf: Uint8Array, start: number, end: number, grid: FieldGrid, line: number,
    pushIssue: (issue: FormatIssue) => void,
): number {
    const { bounds, intMask, labels } = grid;
    const count = labels.length;
    for (let c = 0; c < count; c++) {
        const col0 = bounds[c];
        const cellStart = start + col0;
        if (cellStart >= end) break;
        const col1 = bounds[c + 1];
        const cellEnd = end < start + col1 ? end : start + col1;
        let p = cellStart;
        while (p < cellEnd && buf[p] === 0x20) p++;
        if (p === cellEnd) continue;
        const tokStart = p;
        while (p < cellEnd && buf[p] !== 0x20) p++;
        if (p < cellEnd) {
            while (p < cellEnd && buf[p] === 0x20) p++;
            if (p < cellEnd) {
                if (buf[p] === 0x2c) return p - start;
                if (buf[p] === 0x24) return -1;
                const comma = buf.subarray(start, end).indexOf(0x2c);
                if (comma >= 0) return comma;
                const rawSlice = Buffer.from(buf.subarray(tokStart, cellEnd)).toString('utf8').trimEnd();
                const parts = rawSlice.split(/ +/);
                if (parts.length >= 2 && parts.every(part => NUMERIC_FRAGMENT_RE.test(part))) {
                    if (!isAscii(buf.subarray(start, cellEnd)) || buf.subarray(start, cellEnd).includes(0x24)) return -1;
                    pushIssue({
                        code: 'format-split-number', severity: 'error', line,
                        startChar: tokStart - start, endChar: tokStart - start + rawSlice.length,
                        field: labels[c], colStart: col0 + 1, colEnd: col1, sample: rawSlice,
                    });
                    return -1;
                }
            }
        } else if (end > start + bounds[count] && buf[start + bounds[count]] >= 48 &&
            buf[start + bounds[count]] <= 57 && tokStart === cellStart && cellEnd < end && buf[cellEnd] >= 0x30 && buf[cellEnd] <= 0x39 &&
            c < 32 && (intMask & (1 << c)) !== 0 && isAsciiDigits(buf, cellStart, cellEnd)) {
            const comma = buf.subarray(start, end).indexOf(0x2c);
            if (comma >= 0) return comma;
            const nextColEnd = c + 2 < bounds.length ? start + bounds[c + 2] : cellEnd + (col1 - col0);
            if (end > nextColEnd && buf[nextColEnd - 1] === 0x20 && buf[nextColEnd] >= 48 && buf[nextColEnd] <= 57) {
                if (!isAscii(buf.subarray(start, cellEnd)) || buf.subarray(start, cellEnd).includes(0x24)) return -1;
                let spillEnd = cellEnd + 1;
                while (spillEnd < end && buf[spillEnd] >= 0x30 && buf[spillEnd] <= 0x39) spillEnd++;
                pushIssue({
                    code: 'format-field-overflow', severity: 'warning', line,
                    startChar: col0, endChar: spillEnd - start, field: labels[c], width: col1 - col0,
                });
                return -1;
            }
        }
    }
    const limit = bounds[count];
    if (end > start + limit) {
        let first = start + limit;
        while (first < end && buf[first] === 0x20) first++;
        if (first === end || buf[first] === 0x24) return -1;
        const row = buf.subarray(start, end);
        const comma = row.indexOf(0x2c);
        const comment = row.indexOf(0x24);
        if (comma >= 0 && (comment < 0 || comma < comment)) return comma;
        if (comment >= 0 && comment < first - start) return -1;
        let last = first;
        while (last < end && buf[last] !== 0x20 && buf[last] !== 0x24) last++;
        let token = first;
        while (token > start + bounds[count - 1] && buf[token - 1] !== 0x20) token--;
        if (!NUMERIC_FRAGMENT_RE.test(Buffer.from(buf.subarray(token, last)).toString('latin1'))) return -1;
        if (!isAscii(buf.subarray(start, first))) return -1;
        let prior = start + bounds[count - 1];
        while (prior < start + limit && buf[prior] === 0x20) prior++;
        const extra = prior < start + limit && token === first;
        pushIssue({
            code: 'format-field-overflow', severity: 'warning', line,
            startChar: first - start, endChar: last - start, field: extra ? undefined : labels[count - 1],
            colStart: bounds[count - 1] + 1, colEnd: limit, width: limit - bounds[count - 1],
        });
    }
    return -1;
}

function checkSplitOnCardFields(
    text: string, card: CardField[], line: number, pushIssue: (issue: FormatIssue) => void,
): void {
    for (let i = 0; i < card.length; i++) {
        const f = card[i];
        if (f.p >= text.length) break;
        if (!isStrictlyNumericField(f)) continue;
        const cellEnd = Math.min(text.length, f.p + f.w);
        const slice = text.slice(f.p, cellEnd);
        const trimmed = slice.trim();
        if (!trimmed) continue;
        if (trimmed.includes(' ')) {
            const parts = trimmed.split(/ +/);
            if (parts.length >= 2 && parts.every(part => NUMERIC_FRAGMENT_RE.test(part))) {
                const lead = slice.indexOf(parts[0]);
                pushIssue({
                    code: 'format-split-number', severity: 'error', line,
                    startChar: f.p + lead, endChar: f.p + lead + trimmed.length,
                    field: f.n || `#${i + 1}`, colStart: f.p + 1, colEnd: f.p + f.w, sample: trimmed,
                });
                return;
            }
        }
    }
}

function sameNonMeshCellCandidate(s1: number, last2: number, allow16: boolean, allow20: boolean): boolean {
    if (Math.floor(s1 / 10) === Math.floor(last2 / 10)) return true;
    if (Math.floor(s1 / 8) === Math.floor(last2 / 8)) return true;
    if (allow16 && Math.floor(s1 / 16) === Math.floor(last2 / 16)) return true;
    if (allow20 && Math.floor(s1 / 20) === Math.floor(last2 / 20)) return true;
    return false;
}

function hasSuspiciousNumericSpacingBytes(
    buf: Uint8Array, start: number, end: number, allow16: boolean, allow20: boolean,
): boolean {
    let prevStart = -1, p = start;
    while (p < end) {
        while (p < end && buf[p] === 0x20) p++;
        if (p >= end || buf[p] === 0x24) break;
        const tokStart = p;
        while (p < end && buf[p] !== 0x20) p++;
        if (prevStart >= 0 && sameNonMeshCellCandidate(prevStart - start, p - 1 - start, allow16, allow20)) {
            return true;
        }
        prevStart = tokStart;
    }
    return false;
}

function findFirstTabSpan(text: string): [number, number] | null {
    const idx = text.indexOf('\t');
    if (idx < 0) return null;
    let end = idx + 1;
    while (end < text.length && text[end] === '\t') end++;
    return [idx, end];
}

function scanLeadingKeywordHeader(text: string, customValid?: ReadonlySet<string>) {
    let i = 0, hasNbsp = false;
    while (i < text.length) {
        const ch = text.charCodeAt(i);
        if (ch === 0x00a0) hasNbsp = true;
        else if (ch !== 0x20 && ch !== 0x09) break;
        i++;
    }
    if (i >= text.length || text.charCodeAt(i) !== 0x2a) return null;
    let end = i + 1;
    while (end < text.length && !/[\s,$]/.test(text[end])) end++;
    if (end <= i + 1 || text.charCodeAt(i + 1) === 0x2a) return null;
    const rawKeyword = text.slice(i, end);
    const recognized = i === 0 || isRecognizedKeywordName(rawKeyword, customValid);
    return { indent: i, rawKeyword, hasNbsp, recognized };
}

export class ByteFormatScanner {
    private block = -1;
    private readonly filter?: FormatFilter;
    private issues: FormatIssue[] = [];
    private omittedCount = 0;
    private ended = false;
    private opaqueActive = false;
    private encrypted = createPgpScan();
    private globalMode: KeywordInputFormatMode = 'standard';
    private effectiveMode: KeywordInputFormatMode = 'standard';
    private baseName = '';
    private keywordText = '';
    private traits: BlockTraits = classifyBlockTraits('');
    private layout?: BlockLayout;
    private beforeFirstKeyword = true;
    private commaColumn = -1;
    private solidCard = 0;
    private dataOrdinal = 0;
    private observedLines: string[] = [];
    private lazySchema: any;
    private customValid?: ReadonlySet<string>;

    constructor(options: ScanOptions = {}, mode: KeywordInputFormatMode = 'standard') {
        this.globalMode = mode;
        this.filter = options.filter;
        this.customValid = options.customValidKeywords;
        this.lazySchema = options.schema;
    }

    private pushIssue = (issue: FormatIssue) => {
        if (issue.line === 0 && this.issues[0]?.code === 'format-utf8-bom') return;
        if (this.filter && !this.filter(issue, this.baseName, this.block, this.effectiveMode)) return;
        if (this.issues.length < MAX_FORMAT_ISSUES_PER_FILE) this.issues.push(issue);
        else this.omittedCount++;
    };

    private enterKeyword(headerText: string, rawKeyword: string) {
        if (isDeckHeader(rawKeyword)) this.globalMode = globalInputFormatFromKeywordLine(headerText, this.globalMode);
        this.effectiveMode = keywordInputFormat(headerText, this.globalMode);
        const upper = stripKeywordInputFormatMarker(rawKeyword.toUpperCase());
        this.baseName = upper.startsWith('*') ? upper.slice(1) : upper;
        this.keywordText = headerText;
        this.traits = classifyBlockTraits(this.baseName);
        this.dataOrdinal = 0;
        this.observedLines = [];
        this.commaColumn = -1;
        this.layout = undefined;
        if (!this.traits.skipSchemaNumeric && !BUILTIN_HEADER_KEYWORDS.has(this.baseName)) {
            this.layout = fixedLayout(this.baseName, headerText, this.globalMode);
        }
        this.solidCard = this.layout?.solid ? 1 : 0;
    }

    private separateSolidNodes(buf: Uint8Array, start: number, end: number): boolean {
        const width = this.layout!.solid![1].bounds[2];
        let commas = 0, hasNodes = false;
        for (let i = start; i < end; i++) {
            if (buf[i] === 0x24) break;
            if (buf[i] === 0x2c && ++commas > 1) return false;
            if (i >= start + width && buf[i] !== 0x20 && buf[i] !== 0x09) hasNodes = true;
        }
        return commas === 1 || !hasNodes;
    }

    private checkDataTabs(text: string, line: number) {
        const content = text.trimEnd();
        const idHeading = this.traits.hasIdHeadingCard1 && this.dataOrdinal === 1;
        const limit = idHeading ? (this.effectiveMode === 'long' ? 20 : 10) : content.length;
        // Tabs separating free-format fields are accepted. A tab before the first ID is not.
        const span = findFirstTabSpan(content.includes(',') ? content.split(',', 1)[0] : content);
        if (span && span[0] < limit) {
            this.pushIssue({ code: 'format-tab', severity: 'error', line, startChar: span[0], endChar: span[1] });
        }
    }

    acceptMeshFastRow(buf: Uint8Array, start: number, rawEnd: number, line: number, chunkHasTab: boolean, _chunkHasParam: boolean) {
        if (this.ended || this.opaqueActive) return;
        this.dataOrdinal++;
        if (!this.layout) {
            this.inspectVariableRow(Buffer.from(buf.buffer, buf.byteOffset + start, rawEnd - start), line, chunkHasTab);
            return;
        }
        // A comma anywhere on this row rules out fixed columns. Adjacent mesh IDs often have the same width.
        if (!chunkHasTab && !this.layout.next && !this.solidCard && this.commaColumn >= 0 &&
            start + this.commaColumn < rawEnd && buf[start + this.commaColumn] === 0x2c) return;
        const end = rawEnd > start && buf[rawEnd - 1] === 0x0d ? rawEnd - 1 : rawEnd;
        const card = this.solidCard;
        if (card) this.solidCard = nextSolidCard(card, this.baseName === 'ELEMENT_SOLID_ORTHO',
            card === 1 && this.separateSolidNodes(buf, start, end));
        const dynamic = this.layout.next?.(Buffer.from(buf.buffer, buf.byteOffset + start, end - start).toString('latin1'), line);
        if (this.traits.hasFullHeadingCard1 && this.dataOrdinal === 1) return;
        if (chunkHasTab && (start === 0 && end === buf.length ? buf : buf.subarray(start, end)).includes(0x09)) {
            this.checkDataTabs(Buffer.from(buf.subarray(start, end)).toString('utf8'), line);
            return;
        }
        const grid = dynamic || this.layout.single || this.layout.solid?.[card] || this.layout.at?.(this.dataOrdinal);
        if (!grid) return;
        this.commaColumn = checkSplitOrOverflowOnBufferGrid(buf, start, end, grid, line, this.pushIssue);
    }

    private tryAcceptKeywordHeader(lineBuf: Buffer, line: number): boolean {
        const text = lineBuf.toString('utf8');
        const header = scanLeadingKeywordHeader(text, this.customValid);
        if (!header || !header.recognized) return false;
        this.beforeFirstKeyword = false;
        const beforeComment = text.split('$')[0];
        this.block = line;
        this.enterKeyword(beforeComment, header.rawKeyword);
        const tabs = findFirstTabSpan(isDeckHeader(header.rawKeyword) || header.rawKeyword.toUpperCase() === '*MAT_ELASTIC'
            ? beforeComment : beforeComment.trimEnd());
        if (header.hasNbsp) {
            this.pushIssue({ code: 'format-leading-nbsp', severity: 'error', line, startChar: 0, endChar: header.indent + header.rawKeyword.length });
        } else if (tabs) {
            this.pushIssue({ code: 'format-tab', severity: 'error', line, startChar: tabs[0], endChar: tabs[1], keyword: header.rawKeyword });
        } else if (header.indent > 0) {
            this.pushIssue({
                code: 'format-keyword-leading-space', severity: 'error', line,
                startChar: 0, endChar: header.indent + header.rawKeyword.length,
                keyword: `*${stripKeywordInputFormatMarker(header.rawKeyword.slice(1).toUpperCase())}`,
            });
        }
        if (header.indent === 0 && header.rawKeyword.toUpperCase() === '*END') { this.ended = true; return true; }
        if (classifyOpaqueCommentDirective(lineBuf)) {
            this.opaqueActive = true; this.baseName = ''; this.layout = undefined; this.solidCard = 0;
            return true;
        }
        return true;
    }

    private inspectNonMeshSchemaRow(lineBuf: Buffer, line: number) {
        // Only unresolved variable records need the bounded context probe.
        if (this.traits.skipSchemaNumeric || this.dataOrdinal > 16) return;
        if (lineBuf.includes(0x2c) || !isAscii(lineBuf)) {
            if (this.observedLines.length < 16) this.observedLines.push(lineBuf.toString('utf8'));
            return;
        }
        const allow16 = this.baseName.startsWith('ELEMENT_');
        const allow20 = this.effectiveMode === 'long' || this.baseName.startsWith('DEFINE_');
        if (!hasSuspiciousNumericSpacingBytes(lineBuf, 0, lineBuf.length, allow16, allow20)) {
            if (this.observedLines.length < 16) this.observedLines.push(lineBuf.toString('utf8'));
            return;
        }
        const text = lineBuf.toString('utf8');
        this.observedLines.push(text);
        const ks = require('../keywordSchema');
        this.lazySchema ??= ks.loadKeywordSchema(() => 'en') || {};
        const res = ks.resolveCardFromContext({
            keywordText: this.keywordText, currentText: text, dataLineOrdinal: this.dataOrdinal,
            observedDataLines: this.observedLines, globalInputFormat: this.globalMode,
        }, this.lazySchema, null, this.effectiveMode === 'standard' ? false : 'cell-edit');
        if (res.status === 'resolved' && res.cardInfo && !res.cardInfo.isTextCard && isSafeCardGeometry(res.cardInfo.card)) {
            checkSplitOnCardFields(text, res.cardInfo.card, line, this.pushIssue);
        }
    }

    acceptLineBuffer(rawBuffer: Buffer, line: number, chunkHasTab = true, pgpActive?: boolean) {
        if (this.ended) return;
        let lineBuf = rawBuffer.length > 0 && rawBuffer[rawBuffer.length - 1] === 0x0d
            ? rawBuffer.subarray(0, rawBuffer.length - 1) : rawBuffer;
        if (line === 0 && lineBuf.length >= 3 && lineBuf[0] === 0xef && lineBuf[1] === 0xbb && lineBuf[2] === 0xbf) {
            lineBuf = lineBuf.subarray(3);
            this.pushIssue({ code: 'format-utf8-bom', severity: 'error', line: 0, startChar: 0, endChar: Math.min(1, lineBuf.length) });
        }
        const isPgp = pgpActive !== undefined ? pgpActive : this.encrypted(lineBuf);
        if (isPgp) { this.opaqueActive = false; this.solidCard = 0; this.layout = undefined; this.baseName = ''; return; }
        if (this.opaqueActive) {
            if (!isColumnZeroKeywordBoundary(lineBuf)) return;
            this.opaqueActive = false;
        }

        let ws = 0;
        while (ws < lineBuf.length && (lineBuf[ws] === 0x20 || lineBuf[ws] === 0x09)) ws++;
        if (lineBuf[ws] === 0x24) {
            if (ws && (this.beforeFirstKeyword || STRICT_COMMENT_BLOCKS.has(this.baseName))) {
                this.pushIssue({ code: 'format-comment-indent', severity: 'error', line, startChar: 0, endChar: ws + 1 });
            }
            return;
        }
        if (ws === lineBuf.length) {
            if (this.solidCard === 2 && this.baseName === 'ELEMENT_SOLID') {
                this.pushIssue({ code: 'format-solid-blank-continuation', severity: 'error', line, startChar: 0, endChar: lineBuf.length });
                this.solidCard = 1;
            }
            return;
        }

        const firstByte = lineBuf[ws];
        const maybeHeader = firstByte === 0x2a || (firstByte === 0xc2 && lineBuf.includes(0x2a));
        // Function bodies are free text and may contain indented multiplication or tabs.
        if (this.baseName === 'DEFINE_FUNCTION' && this.dataOrdinal >= 1 && lineBuf[0] !== 0x2a) return;
        const inTitleLine1 = this.traits.hasFullHeadingCard1 && this.dataOrdinal === 0 && lineBuf[0] !== 0x2a;
        if (maybeHeader && !inTitleLine1 && this.tryAcceptKeywordHeader(lineBuf, line)) return;
        if (!this.baseName) return;

        if (this.traits.isIncludeOrPath) return;
        if (this.layout) {
            this.acceptMeshFastRow(lineBuf, 0, lineBuf.length, line, chunkHasTab, true);
            return;
        }
        this.dataOrdinal++;
        this.inspectVariableRow(lineBuf, line, chunkHasTab);
    }

    private inspectVariableRow(lineBuf: Buffer, line: number, chunkHasTab: boolean) {
        if (this.traits.hasFullHeadingCard1 && this.dataOrdinal === 1) {
            this.observedLines.push(lineBuf.toString('utf8'));
            return;
        }
        if (chunkHasTab && lineBuf.includes(0x09)) {
            if (this.observedLines.length < 16) this.observedLines.push(lineBuf.toString('utf8'));
            this.checkDataTabs(lineBuf.toString('utf8'), line);
            return;
        }
        this.inspectNonMeshSchemaRow(lineBuf, line);
    }

    finish(): FileFormatScanSummary {
        return { issues: this.issues, omittedCount: this.omittedCount };
    }
}

type ScanOptions = { customValidKeywords?: ReadonlySet<string>; schema?: any; filter?: FormatFilter; modes?: KeywordInputFormatMode[] };

export function createByteFormatScanner(options: ScanOptions = {}) {
    const modes = options.modes || [];
    if (modes.length < 2) return new ByteFormatScanner(options, modes[0]);
    // Intersect before capping. A mode-specific warning must not consume a shared warning's slot.
    const matches = new Map<string, number>();
    const scans = modes.map((mode, i) => new ByteFormatScanner({ ...options, filter(issue, name, block, format) {
        const key = JSON.stringify(issue);
        if (i && matches.get(key) !== i) return false;
        matches.set(key, i + 1);
        return i === modes.length - 1 && (!options.filter || options.filter(issue, name, block, format));
    } }, mode));
    return {
        acceptLineBuffer(...args: Parameters<ByteFormatScanner['acceptLineBuffer']>) {
            matches.clear();
            for (const scan of scans) scan.acceptLineBuffer(...args);
        },
        acceptMeshFastRow(...args: Parameters<ByteFormatScanner['acceptMeshFastRow']>) {
            matches.clear();
            for (const scan of scans) scan.acceptMeshFastRow(...args);
        },
        finish: () => scans.at(-1).finish(),
    };
}

export async function collectDocumentFormatIssuesAsync(
    lineCount: number,
    readLine: (line: number) => string,
    options: {
        customValidKeywords?: ReadonlySet<string>;
        hasUtf8Bom?: boolean;
        modes?: KeywordInputFormatMode[];
        schema?: any;
        shouldCancel?: () => boolean;
        filter?: FormatFilter;
    } = {},
): Promise<FileFormatScanSummary | null> {
    const scanner = createByteFormatScanner(options);
    let sliceStart = performance.now();
    for (let i = 0; i < lineCount; i++) {
        if ((i & 511) === 0) {
            if (options.shouldCancel?.()) return null;
            if (i > 0 && performance.now() - sliceStart >= 6) {
                await new Promise<void>(resolve => setImmediate(resolve));
                if (options.shouldCancel?.()) return null;
                sliceStart = performance.now();
            }
        }
        let text = readLine(i);
        if (i === 0 && options.hasUtf8Bom && text.charCodeAt(0) !== 0xfeff) text = '\ufeff' + text;
        scanner.acceptLineBuffer(Buffer.from(text, 'utf8'), i);
    }
    return options.shouldCancel?.() ? null : scanner.finish();
}
