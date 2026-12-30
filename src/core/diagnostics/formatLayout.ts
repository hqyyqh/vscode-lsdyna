import { keywordInputFormat, type KeywordInputFormatMode } from '../parser/inputFormat';
import type { CardField } from '../edit/cardCellModel';
import { isSafeCardGeometry } from '../edit/cardCellModel';
const { nativeInputType, placeholder } = require('../../shared/catalogFieldTypeContract');

export type FieldGrid = {
    bounds: number[];
    intMask: number;
    labels: string[];
};

export function numericGrid(card: CardField[]): FieldGrid | undefined {
    if (!isSafeCardGeometry(card)) return;
    const bounds = [0];
    const labels: string[] = [];
    let intMask = 0;
    for (const [i, f] of card.entries()) {
        const kind = String(f.displayType ?? nativeInputType(f.t) ?? f.t).toLowerCase();
        if (f.p !== bounds[i] || f.w >= 40 || placeholder(f.n) || /^PRMR/i.test(f.n) ||
            !/^(int(eger)?|real|float|double)$/.test(kind)) return;
        if (kind.startsWith('int') && i < 32) intMask |= 1 << i;
        labels.push(f.n);
        bounds[i + 1] = f.p + f.w;
    }
    return { bounds, intMask, labels };
}

export type BlockLayout = {
    single?: FieldGrid;
    at?: (ordinal: number) => FieldGrid | undefined;
    solid?: FieldGrid[];
    next?: (text: string, line: number) => FieldGrid | undefined;
};

/** Only an ordinal reader can be compiled without looking at the data rows. */
function compileLayout(name: string, mode: KeywordInputFormatMode, schema: any) {
    const header = '*' + name;
    const { nativeKeywordReadContext } = require('../semantics/nativeFileReadContext');
    const { nativeFixedFileRecord, nativeReferenceTailBinding, nativeSpellingBinding } = require('../semantics/catalogNativeFileLayout');
    const reading = nativeKeywordReadContext(header, [], mode);
    if (!reading || reading.readInputFailure) return;
    const { kind, fields, readInput } = reading;
    const spelling = nativeSpellingBinding(name);
    if (spelling?.layout || spelling?.prefixCard && spelling.prefixScope !== 'instance') return;
    const title = spelling ? !!spelling.prefixCard : name.endsWith('_TITLE');
    const headerCount = nativeReferenceTailBinding(name)?.headerCount;
    const index = (ordinal: number) => nativeFixedFileRecord(kind, ordinal, title, fields.length, headerCount)?.cardIndex;
    // A repeated catalog tail is usable only with matching physical read slots.
    const entry = schema[name];
    const repeat = kind === null && entry?.r && !entry.tc?.length && !entry.o?.some(o => o.co !== 'pre/1') &&
        entry.c.length === fields.length && fields.every((card, i) => {
            const row = entry.c[i];
            return row.length === card.fields.length && row.every((f, j) => {
                const slot = card.fields[j];
                return f.p === slot.position && f.w === slot.width && f.n === slot.name &&
                    f.t === nativeInputType(slot.type);
            });
        });
    const dynamic = !repeat && index(1) === undefined;
    let order;
    if (dynamic) {
        if (!reading.kind) return;
        const { nativeRepeatedReferenceLayout } = require('../references/registryReferenceScanner');
        const layout = nativeRepeatedReferenceLayout(name, []);
        if (!layout || layout.keywordPrefixCount || layout.kind === 'contact-optional-records') return;
        const { kind, title, cardCount, cardSequence, repeatedTail, tailCardCount, hlcTail } = layout;
        order = { kind, title, cardCount, cardSequence, repeatedTail, tailCardCount, hlcTail };
        const { nativeRepeatedReferenceReader } = require('../references/nativeRecordOrder');
        if (nativeRepeatedReferenceReader(layout, name, readInput)) {
            // Branch controllers read source slots; omit help, addresses and write descriptors.
            order.cards = [...layout.nativeCards].map(([id, card]) => [id, { fields: card.fields.map(
                ({ name, type, position, width, nativeReadGeometry }) => ({ name, type, position, width, nativeReadGeometry })
            ) }]);
        }
    }
    const { formattedReadFields } = require('../edit/keywordRecordSerializer');
    const grids: FieldGrid[] = [];
    for (const card of fields) {
        const spans = formattedReadFields(card.fields, '', readInput);
        const grid = numericGrid(spans.map(f => ({ n: f.name, p: f.position, w: f.width, t: f.type })));
        if (grid) grids[card.cardIndex] = grid;
    }
    if (name === 'ELEMENT_SOLID' || name === 'ELEMENT_SOLID_ORTHO') {
        // The split syntax uses a full node row in place of the inline connectivity.
        const nodes = schema[name].c[1];
        const spans = formattedReadFields(nodes.map(f => ({
            name: f.n, type: f.t, position: f.p, width: f.w,
        })), '', readInput);
        const second = numericGrid(spans.map(f => ({ n: f.name, p: f.position, w: f.width, t: f.type })));
        if (!second || !grids[1]) return;
        grids.splice(2, 0, second);
        return { solid: grids };
    }
    if (dynamic && grids.length) return { grids, order, readInput };
    if (repeat && grids.length) return { repeat: grids, title, count: fields.length };
    if (fields.length === 1 && grids[1] && index(1) === 1 && index(2) === 1) return { single: grids[1] };
    if (grids.length) return { grids, kind, title, count: fields.length, headerCount };
}

export function compileFormatLayouts() {
    const schema = require('../keywordSchema').loadKeywordSchema();
    const layouts = Object.create(null);
    const { keywords } = require('../../runtime/lspp-input-form/manifest.json');
    const names = [...new Set([...Object.keys(schema), ...Object.keys(keywords)])];
    // Keep all spellings from one compressed shard together during generation.
    for (const name of names.sort((a, b) => (keywords[a]?.shard || '').localeCompare(keywords[b]?.shard || ''))) {
        const standard = compileLayout(name, 'standard', schema);
        if (!standard) continue;
        layouts[name] = { standard, i10: compileLayout(name, 'i10', schema), long: compileLayout(name, 'long', schema) };
    }
    return layouts;
}

if (require.main === module) process.stdout.write(JSON.stringify(compileFormatLayouts()));

export function fixedLayout(name: string, header: string, mode: KeywordInputFormatMode): BlockLayout | undefined {
    const input = keywordInputFormat(header, mode);
    if (input === 'i10' && mode === 'long') return;
    const entry = require('./formatLayouts.json')[name]?.[input];
    if (!entry || entry.solid) return entry;
    if (entry.single) return entry;
    const { grids, kind, title, count, headerCount } = entry;
    if (entry.order) {
        const { nativeRepeatedReferenceReader, nativeRepeatedReferenceRecord } = require('../references/nativeRecordOrder');
        const order = entry.order;
        if (order.cards) {
            const reader = nativeRepeatedReferenceReader({ ...order, nativeCards: new Map(order.cards) }, name, entry.readInput);
            return { next: (text, line) => grids[reader.next(text, line)?.cardIndex] };
        }
        if (order.kind.startsWith('set-general-')) {
            let ordinal = 0;
            return { next: text => grids[nativeRepeatedReferenceRecord(order, ++ordinal, order.title, text)?.cardIndex] };
        }
        return { at: ordinal => grids[nativeRepeatedReferenceRecord(order, ordinal, order.title)?.cardIndex] };
    }
    if (entry.repeat) return { at: ordinal => entry.repeat[Math.min(count, ordinal - Number(title))] };
    const { nativeFixedFileRecord } = require('../semantics/catalogNativeFileLayout');
    const at = (ordinal: number) => {
        const record = nativeFixedFileRecord(kind, ordinal, title, count, headerCount);
        return record && grids[record.cardIndex];
    };
    return { at };
}
