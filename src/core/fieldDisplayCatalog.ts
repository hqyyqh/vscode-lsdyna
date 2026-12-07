import * as fs from 'node:fs';
import * as path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { buildingKeywordData } from './keywordDataPath';
import type { KeywordEntry, KeywordCard } from './keywordSchema';

const filename = 'field-display-types.json.gz';
type Plan = Array<[string[], number, number]>;
type Catalog = { version: number; registrations: Record<string, Record<string, number>>;
    supplemental: Record<string, Record<string, number>>; schemaVariants: Record<string, Record<string, number>>; plans: Plan[]; rows: string[][] };
let selected: Catalog | undefined;
function decode(bytes: Buffer): Catalog {
    const table = JSON.parse(gunzipSync(bytes).toString());
    if (table?.version !== 1 || !table.registrations || !table.supplemental || !table.schemaVariants || !Array.isArray(table.plans) ||
        !Array.isArray(table.rows)) throw Error('Invalid field display catalog');
    return table;
}
function portablePath() { return path.join(__dirname,'../runtime',filename); }
function catalog() { return selected ??= decode(fs.readFileSync(portablePath())); }

const projectedSchemas = new WeakMap<KeywordEntry, WeakMap<object, KeywordEntry>>();

export function schemaVariant(spelling: string, entry: KeywordEntry): KeywordEntry {
    const table = catalog();
    const layout = table.schemaVariants[spelling];
    if (!layout) return entry;
    let variants = projectedSchemas.get(entry);
    if (!variants) projectedSchemas.set(entry, variants = new WeakMap());
    const existing = variants.get(layout);
    if (existing) return existing;

    const card = (fields: KeywordCard, key: string) => {
        const types = table.rows[layout[key]];
        if (!types) return fields;
        if (types.length !== fields.length) throw Error('Schema field display layout mismatch');
        return fields.every((f, i) => f.displayType === types[i]) ? fields :
            fields.map((field, i) => ({ ...field, displayType: types[i] }));
    };
    const projected = { ...entry,
        c: (entry.c || []).map((fields, i) => card(fields, 'base/' + (i + 1))),
        ...(entry.o && { o: entry.o.map(option => ({ ...option, c: option.c?.map((fields, i) =>
            card(fields, 'option:' + option.n + '/' + (i + 1))) })) }),
        ...(entry.tc && { tc: entry.tc.map(text => ({ ...text, f: card(text.f, 'text:' + text.name + '/1') })) }),
    };
    variants.set(layout, projected);
    return projected;
}

export function ruleTypePlan(keyword: string, base: string, slot: string): number | undefined {
    const bySpelling = catalog().registrations;
    return (bySpelling[keyword + '/' + base] ?? bySpelling[base])?.[slot];
}

/** Only clone the branches touched by the projection, preserving shared raw rules. */
export function typeNativeRule(rule: any, id: number | undefined) {
    if (id === undefined) return rule;
    const table=catalog(), result={...rule};
    for (const [route, row, input] of table.plans[id]) {
        let source=rule, node=result;
        for (const key of route) {
            source=source[key];
            if (node[key] === source) node[key]=Array.isArray(source) ? [...source] : {...source};
            node=node[key];
        }
        const types=table.rows[row], inputs=table.rows[input];
        if (node.fields.length !== types.length) throw Error('Field display layout mismatch');
        node.fields=node.fields.map((field,i)=>({...field, displayType:types[i], inputDisplayType:inputs[i]}));
    }
    return result;
}

/** Supplemental file readers and option grammars retain their own record identity. */
export function supplementalTypes(keyword: string, record: string): string[] | undefined {
    if (!keyword || buildingKeywordData()) return undefined;
    const table = catalog();
    const row = table.supplemental[keyword.replace(/^\*/, '').toUpperCase()]?.[record];
    return row === undefined ? undefined : table.rows[row];
}

export function typeReaderCard(keyword: string, group: string, card: any) {
    const types = supplementalTypes(keyword, group + '/' + card.cardIndex);
    if (!types) return card;
    if (types.length !== card.fields.length) throw Error('Reader field display layout mismatch');
    return { ...card, fields: card.fields.map((field, i) => ({ ...field, displayType: types[i] })) };
}
