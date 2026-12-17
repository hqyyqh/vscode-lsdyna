import { keywordDataPath } from "../keywordDataPath";
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { getReferenceRuleCatalog } = require('./referenceRuleCatalog');
const nativeFileLayout = require("../semantics/catalogNativeFileLayout");

export function normalizeKeyword(value) {
    return String(value || '').trim().replace(/^\*/, '').toUpperCase().split(/[\s,$]/)[0]
        .replace(/[+%\-]$/, '');
}

export function lsppReferenceRecordsForKeyword(keyword) {
    const normalized = normalizeKeyword(keyword);
    const binding = nativeFileLayout.nativeSpellingBinding(normalized);
    const original = binding?.referenceKeyword || binding?.baseKeyword;
    return getReferenceRuleCatalog().records(normalized) || getReferenceRuleCatalog().records(original) || [];
}

function loadCatalogBlockedReferences() {
    const descriptor = getReferenceRuleCatalog().metadata('lsppBlockedReferences');
    if (typeof descriptor?.file !== 'string' || !descriptor.file ||
        !/^[0-9a-f]{64}$/.test(descriptor.sha256 || '') ||
        !Number.isSafeInteger(descriptor.compressedBytes) || descriptor.compressedBytes <= 0) {
        throw new Error('reference blocker runtime integrity mismatch');
    }
    const encoded = fs.readFileSync(keywordDataPath('references/' + path.basename(descriptor.file)));
    if (encoded.length !== descriptor.compressedBytes ||
        crypto.createHash('sha256').update(encoded).digest('hex') !== descriptor.sha256) {
        throw new Error('reference blocker runtime integrity mismatch');
    }
    const payload = JSON.parse(zlib.gunzipSync(encoded));
    if (payload?.schemaVersion !== 1 || payload?.kind !== 'dynasense-lspp-reference-blockers' ||
        !payload.blockedReferences) {
        throw new Error('Invalid reference blocker runtime');
    }
    return payload.blockedReferences;
}

const LSPP_BLOCKED_REFERENCES = loadCatalogBlockedReferences();

export function lsppBlockedRecordsForKeyword(keyword) {
    return LSPP_BLOCKED_REFERENCES[normalizeKeyword(keyword)] || [];
}

export function getCatalogFieldReferenceInfo({ keyword, cardIndex, field }) {
    const records = lsppReferenceRecordsForKeyword(keyword);
    let record;
    const selected = getReferenceRuleCatalog().matchRecord(records, field?.referenceRecord);
    if (selected) record = selected;
    else if (field?.nativeIdentity) {
        // Native field addresses belong to the file reader's pool, not a manual composition.
        const form = require("../semantics/catalogInputFormCatalogV4").getCatalogInputFormCatalogV4()
            .formForKeyword(nativeFileLayout.nativeFileCatalogKeyword(normalizeKeyword(keyword)), false);
        if (field.nativeIdentity.source !== form?.source.datasetSha256) return null;
        const card = require('../semantics/nativeFileReadContext')
            .nativeKeywordReadContext('*' + normalizeKeyword(keyword), [], 'standard')?.cards.get(field.nativeIdentity.cardIndex);
        if (!card?.fields.some(candidate => candidate.fieldRecordId === field.nativeIdentity.fieldRecordId)) return null;
        const candidates = records.filter(candidate => normalizeKeyword(candidate.fieldName) === normalizeKeyword(field.n) &&
            candidate.nativeSources?.some(source => source.cardSetId === form.rules[
                form.reference.formRuleIds?.[0] as string]?.cardSetId &&
                source.fieldRecordId === field.nativeIdentity.fieldRecordId &&
                source.cardAddress === card.cardRecordId));
        const unique = [...new Map(candidates.map(candidate => [JSON.stringify({ relation: candidate.relation,
            sibling: candidate.siblingTargetBinding }), candidate])).values()];
        if (unique.length !== 1) return null;
        record = unique[0];
    } else record = records.find(candidate =>
        !candidate.nativeLayout &&
        candidate.cardIndex === cardIndex &&
        normalizeKeyword(candidate.fieldName) === normalizeKeyword(field?.n) &&
        candidate.fieldType === field?.t && candidate.position === field?.p &&
        candidate.width === field?.w
    );
    if (!record) return null;
    const coordinateId = `lspp:${record.linkCode}:${normalizeKeyword(keyword)}:${cardIndex}:` +
        `${record.fieldIndex}${record.nativeLayout ? ':' + record.nativeLayout.fieldRecordId : ''}`;
    return {
        ...record,
        ...relationNamespaces(record.relation),
        conditional: !!record.siblingTargetBinding || !!record.relation?.branches?.length || !!record.relation?.targetSearch,
        definitionRegistry: {
            selectorSource: "keyword-catalog",
            authoringRelationId: coordinateId,
            coordinateId,
            sourceRuleId: coordinateId,
            decisionId: null,
            operationalProjection: {
                ...(record.siblingTargetBinding ? { siblingTargetBinding: record.siblingTargetBinding } : {}),
                directTargetFormats: {
                    standard: { mode: 'fixed', position: record.position, width: record.width },
                    i10: { mode: 'fixed', position: record.position, width: record.width },
                    long: { mode: 'fixed', position: record.position * 2, width: record.width * 2 },
                    comma: { mode: 'comma', fieldIndex: record.fieldIndex },
                },
            },
        },
    };
}

export function nativeReferenceCoversField({ keyword, cardIndex, field }) {
    // Native file layouts select the physical descriptor, including variant cards.
    // An older name-based projection can flatten that field onto a different row.
    return [...lsppReferenceRecordsForKeyword(keyword), ...lsppBlockedRecordsForKeyword(keyword)].some(record => (record.cardIndex === cardIndex || record.nativeLayout) &&
        normalizeKeyword(record.fieldName) === normalizeKeyword(field?.n) &&
        record.position === field?.p && record.width === field?.w &&
        (record.fieldType === field?.t || ['real', 'float'].includes(field?.t) &&
            (record.fieldType === 'real' || record.nativeFieldType === -1)));
}

export function relationNamespaces(value, targetKinds = new Set(), targetDefinitions = new Set(), seen = new Set()) {
    const collect = value => {
        if (!value || typeof value !== 'object' || seen.has(value)) return;
        seen.add(value);
        for (const kind of value.targetKinds || []) {
            const normalized = String(kind || '').trim();
            if (normalized) targetKinds.add(normalized);
        }
        if (targetDefinitions) {
            for (const keyword of [...(value.targetKeywords || []), ...(value.targetDefinitions || [])]) {
                const normalized = normalizeKeyword(keyword);
                if (normalized) targetDefinitions.add(normalized);
            }
        }
        for (const child of Object.values(value)) {
            if (child && typeof child === 'object') collect(child);
        }
    };
    collect(value);
    return { targetKinds: [...targetKinds].sort(), targetDefinitions: targetDefinitions ? [...targetDefinitions].sort() : [] };
}
