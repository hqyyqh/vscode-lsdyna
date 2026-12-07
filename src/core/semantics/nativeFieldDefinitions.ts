import { nativeInputType } from "../../shared/catalogFieldTypeContract";
import type { KeywordCard, KeywordSchema } from '../keywordSchema';
import { getCatalogInputFormCatalogV4 } from "./catalogInputFormCatalogV4";
import { NATIVE_FILE_SOURCE } from "./catalogNativeFileLayout";
import { nativeAuxiliaryReferenceSource } from './nativeContactOptionalReferences';

const normalize = (value: unknown) => String(value || '').trim().toUpperCase();
const isPlaceholder = (value: unknown) => {
    const s = normalize(value);
    return !s || /^[-_]+$/.test(s) || s === 'UNUSED' || s === 'BLANK' || s === 'NOT USED';
};
let owner: ReturnType<typeof getCatalogInputFormCatalogV4>;
let cache = new WeakMap<KeywordSchema, Map<string, KeywordCard | null>>();

/** Definition authority only. This does not establish a native file/edit binding. */
export function nativeFieldDefinitions(keyword: string, schema: KeywordSchema, card: KeywordCard | null, ordinal?: number): KeywordCard | null {
    const catalog = getCatalogInputFormCatalogV4();
    if (owner !== catalog) { owner = catalog; cache = new WeakMap(); }
    let entries = cache.get(schema);
    if (!entries) cache.set(schema, entries = new Map());
    const key = JSON.stringify([keyword, card, ordinal]);
    if (entries.has(key)) return entries.get(key) ?? null;
    const form = catalog.formForKeyword(keyword);
    if (form?.source?.datasetSha256 !== NATIVE_FILE_SOURCE || form.source.isUnauditedDiagnostic ||
        form.reference.formRuleIds?.length !== 1) return card;
    const rule = form.rules[form.reference.formRuleIds[0]];
    if (!rule?.cards?.length) return card;

    // Case 1: card is null (record sequence truncation: source-bound repeat or fixed tail)
    if (!card) {
        if (ordinal && ordinal >= 1 && ordinal <= rule.cards.length) {
            const nativeCard = rule.cards[ordinal - 1];
            if (nativeCard && nativeCard.cardIndex === ordinal) {
                const result: KeywordCard = nativeCard.fields.map((field: any) => {
                    const width = field.serializationWidth || field.width;
                    const type = nativeInputType(field.type);
                    return {
                        n: field.name,
                        p: field.position,
                        w: width,
                        t: type, nativeTypeCode: field.type,
                        displayType: field.displayType,
                        d: field.defaultValue ?? undefined,
                        e: Array.isArray(field.choices) ? [...field.choices] : undefined,
                        ...(field.help ? { h: field.help } : {}),
                        definitionSource: {
                            datasetSha256: NATIVE_FILE_SOURCE,
                            fieldRecordId: field.fieldRecordId,
                            alignmentMayOmit: field.defaultValue !== undefined && field.defaultValue !== null,
                        },
                    };
                });
                entries.set(key, result);
                if (entries.size > 256) entries.delete(entries.keys().next().value);
                return result;
            }
        }
        return null;
    }

    // Case 2: card is present, match candidate from rule.cards
    let candidate: any = null;
    if (ordinal && ordinal >= 1 && ordinal <= rule.cards.length) {
        const byOrd = rule.cards[ordinal - 1];
        if (byOrd && byOrd.cardIndex === ordinal && byOrd.fields.length === card.length) {
            const geomMatch = byOrd.fields.every((f: any, i: number) =>
                f.position === card[i].p && ((f.serializationWidth || f.width) === card[i].w || f.width === card[i].w));
            const nameMatch = byOrd.fields.every((f: any, i: number) =>
                normalize(f.name) === normalize(card[i].n) || isPlaceholder(f.name));
            const hasNonPlaceholder = byOrd.fields.some((f: any, i: number) =>
                !isPlaceholder(f.name) && normalize(f.name) === normalize(card[i].n)) ||
                byOrd.fields.every((f: any) => isPlaceholder(f.name));
            if (geomMatch && nameMatch && hasNonPlaceholder) {
                candidate = byOrd;
            }
        }
    }
    if (!candidate) {
        const matches = rule.cards.filter((native: any) => native.fields.length === card.length &&
            native.fields.every((field: any, index: number) =>
                (normalize(field.name) === normalize(card[index].n) || isPlaceholder(field.name)) &&
                field.position === card[index].p &&
                ((field.serializationWidth || field.width) === card[index].w || field.width === card[index].w)
            ) &&
            (native.fields.some((field: any, index: number) => !isPlaceholder(field.name) && normalize(field.name) === normalize(card[index].n)) ||
             native.fields.every((field: any) => isPlaceholder(field.name)))
        );
        if (matches.length === 1) candidate = matches[0];
    }
    if (!candidate) {
        // Selector cards carry exact descriptor addresses; shared definitions may supply their values.
        const matches = new Map<string, any>();
        for (const id of form.reference.selectorRuleIds || []) {
            for (const selector of form.rules[id]?.selectors || []) {
                for (const value of selector.values || []) {
                    for (const selected of value.cards || []) {
                        if (selected.fields?.length !== card.length || !selected.fields.every((f: any, i: number) =>
                            normalize(f.name) === normalize(card[i].n) && f.position === card[i].p && f.width === card[i].w)) continue;
                        const fields = selected.fields.map((f: any, i: number) => ({ ...f,
                            fieldRecordId: f.fieldRecordId || selected.fieldAddresses?.[i] }));
                        if (fields.some((f: any) => !f.fieldRecordId)) continue;
                        const shared = nativeAuxiliaryReferenceSource()?.contactOptionalBindings
                            .flatMap((binding: any) => binding.optionalCards || [])
                            .find((c: any) => c.fields.length === fields.length && c.fields.every((f: any, i: number) =>
                                f.fieldRecordId === fields[i].fieldRecordId && f.name === fields[i].name &&
                                f.type === fields[i].type && f.position === fields[i].position && f.width === fields[i].width));
                        if (shared || fields.every((f: any) => Array.isArray(f.choices))) {
                            matches.set(fields.map((f: any) => f.fieldRecordId).join(','), { fields: shared?.fields || fields });
                        }
                    }
                }
            }
        }
        if (matches.size === 1) candidate = [...matches.values()][0];
    }
    if (!candidate) return card;

    const result = card.map((field, index) => {
        const native = candidate.fields[index];
        if (![-2, 0, 1, 2].includes(native.type)) return field;
        const width = native.serializationWidth || native.width || field.w;
        const nativeIsPlaceholder = isPlaceholder(native.name);
        const name = nativeIsPlaceholder ? native.name : (normalize(native.name) === normalize(field.n) ? field.n : native.name);
        const help = nativeIsPlaceholder ? (native.help || 'Unused.') : (native.help ? native.help : field.h);
        return {
            ...field,
            n: name,
            p: field.p,
            w: width,
            t: nativeInputType(native.type), nativeTypeCode: native.type,
            displayType: nativeIsPlaceholder ? '' : native.displayType ?? field.displayType,
            d: native.defaultValue ?? undefined,
            e: Array.isArray(native.choices) ? [...native.choices] : undefined,
            ...(help ? { h: help, hi: nativeIsPlaceholder ? undefined : field.hi } : {}),
            definitionSource: {
                datasetSha256: NATIVE_FILE_SOURCE,
                fieldRecordId: native.fieldRecordId,
                alignmentMayOmit: field.definitionSource?.alignmentMayOmit ?? (field.d !== undefined && field.d !== null),
            },
        };
    });
    entries.set(key, result);
    if (entries.size > 256) entries.delete(entries.keys().next().value);
    return result;
}
