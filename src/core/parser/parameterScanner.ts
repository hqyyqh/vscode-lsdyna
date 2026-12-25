import { commaRecordSpans } from '../edit/keywordRecordSerializer';
import { classifyKeywordLine } from './keywordLine';
import { FIELD_CONTEXT_LIMITS, type FieldContext } from './fieldContext';
import {
    isDeckHeader, globalInputFormatFromKeywordLine, keywordInputFormat,
    type KeywordInputFormatMode,
} from './inputFormat';
import {
    classifyOpaqueCommentDirective,
    isColumnZeroKeywordBoundary,
} from './opaqueCommentRange';
import {
    ParsedParameterDefinition,
    ParsedParameterReference,
    ParameterKeywordClassification,
    classifyParameterKeyword,
    inlineExpressionSegments,
    parseParameterDataLine,
    scanAmpersandParameterReferences,
    scanBareParameterReferences,
} from './parameterSyntax';

export type ParameterDefinition = ParsedParameterDefinition;
export type ParameterReference = ParsedParameterReference & {
    cell?: { start: number; width: number };
    uncertainLayout?: boolean;
    crossesCell?: boolean;
    fieldName?: string;
    commaWidth?: number;
};
export type ParameterReferenceSyntax = ParameterReference['syntax'];

export interface ParameterSymbolIndex {
    definitions: Map<string, ParameterDefinition[]>;
    definitionList: ParameterDefinition[];
    references: ParameterReference[];
}

function scanCellReferences(text: string, lineIndex: number,
    cells?: Array<{ p: number; w: number; n?: string }>,
): ParameterReference[] {
    if (cells?.length) {
        // Split before matching. Adjacent fixed cells need not contain a space.
        const cuts = [...new Set([0, ...cells.flatMap(c => [c.p, c.p + c.w]), text.length])]
            .filter(pos => pos >= 0 && pos <= text.length).sort((a, b) => a - b);
        // An over-indented final reference may run into the next cell. Keep it available
        // for hover, but never authorize edits across a boundary. A numeric tail can be an ID.
        const raw = scanAmpersandParameterReferences(text, lineIndex);
        const tail = raw.at(-1);
        if (tail && !text.slice(tail.startChar + tail.length).trim() && cuts.some(pos =>
            pos > tail.startChar && pos < tail.startChar + tail.length && /[A-Za-z_]/.test(text[pos])))
            return raw.map(ref => ({ ...ref, uncertainLayout: true, crossesCell: ref === tail }));
        return cuts.slice(1).flatMap((end, index) => {
            const start = cuts[index];
            const owners = cells.filter(c => c.p <= start && c.p + c.w >= end);
            return scanAmpersandParameterReferences(text.slice(start, end), lineIndex).map(ref => ({
                ...ref, startChar: start + ref.startChar, nameStartChar: start + ref.nameStartChar,
                ...(owners.length === 1 && owners[0].p === start && owners[0].p + owners[0].w >= end &&
                    !cells.some(c => c !== owners[0] && c.p < start + owners[0].w && c.p + c.w > start)
                    ? { cell: { start, width: owners[0].w }, ...(owners[0].n ? { fieldName: owners[0].n } : {}) } : { uncertainLayout: true }),
            }));
        });
    }
    return scanAmpersandParameterReferences(text, lineIndex);
}

function addDefinition(
    definitions: Map<string, ParameterDefinition[]>,
    definitionList: ParameterDefinition[],
    definition: ParameterDefinition,
): void {
    const existing = definitions.get(definition.normalizedName);
    if (existing) {
        existing.push(definition);
    } else {
        definitions.set(definition.normalizedName, [definition]);
    }
    definitionList.push(definition);
}

// Every row of a plain *NODE block uses the same capacities. Keep only those
// three layouts, never the record text or a context-dependent keyword card.
const nodeFields = new Map<KeywordInputFormatMode, Array<{ n: string; w: number; p: number }>>();

function recordReferences(context: FieldContext & { currentLine: number }, currentKeyword: ParameterKeywordClassification | null) {
    const { currentText: text, keywordText: header, currentLine: lineIndex, globalInputFormat } = context;
    const references: ParameterReference[] = [];
    const comma = text.includes(',');
    const mode = keywordInputFormat(header, globalInputFormat);
    if (/^\s*\*CONTROL_FORMING_AUTOPOSITION_PARAMETER(?:_SET)?(?:_POSITIVE)?(?:[+%-])?(?:\s|,|$)/i.test(header)) {
        // PORDER is a parameter name without an ampersand (card field 8).
        const width = mode === 'long' ? 20 : 10;
        const field = comma ? text.split(',')[7] : text.slice(7 * width, 8 * width);
        const name = field?.trim();
        if (name && /^[A-Za-z_]\w{0,8}$/.test(name)) {
            const start = comma ? text.split(',').slice(0, 7).join(',').length + 1 : 7 * width;
            const startChar = start + field.indexOf(name);
            references.push({ name, lineIndex, startChar, length: name.length, syntax: 'bare',
                nameStartChar: startChar, nameLength: name.length,
                ...(!comma ? { cell: { start, width } } : {}) });
        }
    }
    if (text.includes('&')) {
        const fixed = !currentKeyword && !comma && !text.includes('=') && !/^\s*\*TITLE\b/i.test(header) && !isDeckHeader(header.trimStart().split(/[\s,]/, 1)[0]);
        const fields = comma && !currentKeyword ? commaRecordSpans(text) : undefined;
        const node = fields && /^\s*\*NODE\s*[%+-]?\s*$/i.test(header);
        let cells = node ? nodeFields.get(mode) : undefined;
        if (!cells && header && (fields || fixed && !text.includes('\t'))) {
            // Use the streaming ordinal even far beyond the interactive lookback budget.
            const schema = require('../keywordSchema');
            // Comma token lengths are not the target field capacities.
            let info = schema.resolveCardFromContext(
                fields ? { ...context, currentText: '' } : context, schema.loadKeywordSchema()).cardInfo;
            // Some short fixed rows also look space-delimited. Only use columns both readings agree on.
            if (info?.inputFormat === 'free') {
                const layout = schema.resolveCardFromContext({ ...context, currentText: '' }, schema.loadKeywordSchema()).cardInfo;
                if (layout && info.card.every(({ p, w }, i) => p >= text.length || layout.card[i] &&
                    p >= layout.card[i].p && p + w <= layout.card[i].p + layout.card[i].w)) info = layout;
            }
            if (info && !info.isTextCard && !['comma', 'free', 'raw'].includes(info.inputFormat))
                cells = info.card;
            if (node && cells?.length) nodeFields.set(mode, cells);
        }
        for (const ref of scanCellReferences(text, lineIndex, fields ? undefined : cells)) {
            if (fixed && !cells?.length || !currentKeyword && !comma && text.includes('=')) ref.uncertainLayout = true;
            if (fields && text.lastIndexOf('<', ref.startChar) <= text.lastIndexOf('>', ref.startChar)) {
                const index = fields.findIndex(field => field.start <= ref.startChar && ref.startChar < field.end);
                if (cells?.[index]?.n) ref.fieldName = cells[index].n;
                ref.commaWidth = cells?.[index]?.w;
                if (!ref.commaWidth) ref.uncertainLayout = true;
            }
            references.push(ref);
        }
    }
    return references;
}

// Keep the keyword prefix even on non-candidate lines during post-edit verification.
function recordHistory() {
    const rows: string[] = [], lines: number[] = [];
    let bytes = 0, retain = false, listPrefix = 0;
    return { rows, lines,
        reset(keyword: string) {
            rows.length = lines.length = bytes = 0;
            retain = keyword !== '*NODE';
            // SET list readers repeat card 2 independently of earlier members.
            listPrefix = /^\*SET_(NODE|PART)_LIST(_TITLE)?$/.test(keyword) ? (keyword.endsWith('_TITLE') ? 2 : 1) : 0;
        },
        append(text: string, line: number, ordinal: number) {
            if (!retain) return ordinal;
            if (listPrefix && rows.length > listPrefix) {
                bytes -= Buffer.byteLength(rows.pop()!);
                lines.pop();
            }
            bytes += Buffer.byteLength(text);
            const gap = ordinal !== rows.length + 1 && !(listPrefix && rows.length === listPrefix);
            if (gap || rows.length >= FIELD_CONTEXT_LIMITS.retainedLines || bytes > FIELD_CONTEXT_LIMITS.bytes) {
                retain = false;
                rows.length = lines.length = 0;
                return ordinal;
            }
            lines.push(line);
            return rows.push(text);
        },
    };
}

/** Incremental lexical reader shared by local symbols and on-demand project queries. */
export function createParameterLineScanner(retainExpressionText = true, initialFormat: KeywordInputFormatMode = 'standard') {
    let header = '', keywordLine = -1, ordinal = 0, ended = false;
    let currentKeyword: ParameterKeywordClassification | null = null;
    let currentExpressionDefinition: ParameterDefinition | null = null;
    let globalInputFormat = initialFormat;
    let opaqueActive = false;
    const encrypted = require('./pgp').createPgpScan();
    const history = recordHistory();

    return (text: string, lineIndex: number, candidates = true, dataOrdinal?: number) => {
        const result: { definitions: ParameterDefinition[]; references: ParameterReference[]; characterLiteral?: boolean;
            expressionSegments: ReturnType<typeof inlineExpressionSegments> } =
            { definitions: [], references: [], expressionSegments: [] };
        if (ended) return result;
        if (encrypted(text)) return result;
        if (opaqueActive && !isColumnZeroKeywordBoundary(text)) return result;
        opaqueActive = !!classifyOpaqueCommentDirective(text);
        if (opaqueActive) {
            currentKeyword = null;
            currentExpressionDefinition = null;
            return result;
        }
        if (text.trimStart().startsWith('$')) return result;

        const classification = classifyKeywordLine(text);
        if (classification.isKeyword) {
            header = text;
            ordinal = 0;
            history.reset(classification.normalizedKeyword);
            keywordLine = lineIndex;
            ended = !classification.indent && classification.normalizedKeyword === '*END';
            if (isDeckHeader(classification.normalizedKeyword)) {
                globalInputFormat = globalInputFormatFromKeywordLine(text, globalInputFormat);
            }
            const parameterKeyword = classifyParameterKeyword(text);
            currentKeyword = parameterKeyword &&
                (parameterKeyword.kind === 'definition' || parameterKeyword.kind === 'parameter-type')
                ? parameterKeyword
                : null;
            currentExpressionDefinition = null;
            return result;
        }

        ordinal = dataOrdinal ?? ordinal + 1;
        const dataLineOrdinal = history.append(text, lineIndex, ordinal);
        if (!candidates && !currentKeyword) return result;
        if (text.includes('&') || header.toUpperCase().includes('AUTOPOSITION_PARAMETER'))
            result.references = recordReferences({ currentText: text, currentLine: lineIndex, keywordText: header,
                keywordLine, dataLineOrdinal, observedDataLines: history.rows, recordLines: history.lines, globalInputFormat }, currentKeyword);
        if (!currentKeyword && text.includes('<') && text.includes(',') &&
            !/^\s*\*(?:TITLE\b|DEFINE_FUNCTION|INCLUDE)/i.test(header)) {
            const schema = require('../keywordSchema');
            const info = schema.resolveCardFromContext({ currentText: '', currentLine: lineIndex,
                keywordText: header, keywordLine, dataLineOrdinal, observedDataLines: history.rows,
                recordLines: history.lines, globalInputFormat }, schema.loadKeywordSchema()).cardInfo;
            if (!info?.isTextCard && !(/^\s*\*PART\s*$/i.test(header) && ordinal === 1))
                result.expressionSegments.push(...inlineExpressionSegments(text, lineIndex));
        }
        if (!currentKeyword) return result;

        const parsed = parseParameterDataLine(
            text,
            lineIndex,
            currentKeyword,
            globalInputFormat === 'long',
        );
        if (!currentKeyword.expression && parsed.definitions.some(def => def.format.endsWith('fixed'))) {
            const width = parsed.definitions[0].format === 'long-fixed' ? 20 : 10;
            result.references = scanCellReferences(text, lineIndex,
                parsed.definitions.map(def => ({ p: (def.sequence * 2 + 1) * width, w: width })));
        }
        if (parsed.isContinuation) {
            if (currentExpressionDefinition?.parameterType === 'C') {
                result.characterLiteral = true;
                result.references = [];
            }
            if (currentExpressionDefinition && parsed.expressionSegments[0]) {
                if (retainExpressionText) currentExpressionDefinition.value += `\n${parsed.expressionSegments[0].text}`;
                if (currentExpressionDefinition.parameterType !== 'C') result.expressionSegments.push(...parsed.expressionSegments);
            }
            return result;
        }

        currentExpressionDefinition = null;
        for (const definition of parsed.definitions) {
            result.definitions.push(definition);
            if (definition.expression) currentExpressionDefinition = definition;
        }
        if (currentExpressionDefinition?.parameterType === 'C') result.references = [];
        else result.expressionSegments.push(...parsed.expressionSegments);
        return result;
    };
}

export function scanParameterSymbols(
    lineCount: number,
    readLine: (lineIndex: number) => string,
): ParameterSymbolIndex {
    const definitions = new Map<string, ParameterDefinition[]>();
    const definitionList: ParameterDefinition[] = [];
    const references: ParameterReference[] = [];
    const expressionSegments = [];
    const scan = createParameterLineScanner();
    for (let line = 0; line < lineCount; line++) {
        const result = scan(String(readLine(line) || ''), line);
        for (const definition of result.definitions) addDefinition(definitions, definitionList, definition);
        references.push(...result.references);
        expressionSegments.push(...result.expressionSegments);
    }

    const definedNames = new Set(definitions.keys());
    for (const segment of expressionSegments) {
        references.push(...scanBareParameterReferences(segment, definedNames));
    }

    const uniqueReferences = new Map<string, ParameterReference>();
    for (const reference of references) {
        const key = `${reference.lineIndex}:${reference.startChar}:${reference.length}:${reference.syntax}`;
        if (!uniqueReferences.has(key)) uniqueReferences.set(key, reference);
    }
    const sortedReferences = [...uniqueReferences.values()].sort((left, right) =>
        left.lineIndex - right.lineIndex ||
        left.startChar - right.startChar ||
        left.syntax.localeCompare(right.syntax)
    );
    return { definitions, definitionList, references: sortedReferences };
}
