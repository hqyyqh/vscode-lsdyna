'use strict';
// Public deterministic compiler; external collection and certification are separate.
const crypto = require('crypto');

const fs = require('fs');

const path = require('path');

const zlib = require('zlib');

const repoRoot = path.resolve(__dirname, "../..");

const manualRuntimePath = path.join(repoRoot, 'keywords/runtime/manual-semantics');

const schemaHelpers = () => require("../../out/core/keywordSchema");

const DRAWABLE_DEFINITIONS = new Set([
    'DEFINE_CURVE',
    'DEFINE_CURVE_FUNCTION',
    'DEFINE_CURVE_FUNCTION_TITLE',
    'DEFINE_CURVE_TITLE',
    'DEFINE_TABLE',
    'DEFINE_TABLE_2D',
    'DEFINE_TABLE_2D_TITLE',
    'DEFINE_TABLE_3D',
    'DEFINE_TABLE_3D_TITLE',
    'DEFINE_TABLE_4D',
    'DEFINE_TABLE_4D_TITLE',
    'DEFINE_TABLE_TITLE',
]);

const ON_DEMAND_TARGET_KINDS = new Set(['node', 'element']);

const REGISTRY_OWNED_DEFINITIONS = new Set(['SET_PART']);

function normalizeKeywordName(value) {
    return String(value || '').trim().replace(/^\*/, '').toUpperCase().split(/[\s,$]/)[0].replace(/\+$/, '');
}

function normalizeFieldName(value) {
    return String(value || '').trim().toUpperCase();
}

function sha256(value) {
    return crypto.createHash('sha256').update(value).digest('hex');
}

function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
    }
    return value;
}

function compactBlockedReferences(blocked) {
    const byKeyword = {};
    for (const item of blocked || []) {
        const coordinates = item.sourceCoordinates || [];
        for (const coordinate of coordinates) {
            const keyword = normalizeKeywordName(coordinate.keyword);
            if (!keyword) continue;
            const record = {
                reason: item.reason,
                linkCode: item.linkCode,
                mode: item.mode,
                ...(item.optionValue !== undefined ? { optionValue: item.optionValue } : {}),
                ...(item.targetKind ? { targetKind: item.targetKind } : {}),
                ...(item.targetKeywords?.length ? { targetKeywords: item.targetKeywords } : {}),
                ...Object.fromEntries(Object.entries(coordinate).filter(([key]) => key !== 'keyword')),
            };
            if (!byKeyword[keyword]) byKeyword[keyword] = [];
            const key = JSON.stringify(record);
            if (!byKeyword[keyword].some(candidate => JSON.stringify(candidate) === key)) {
                byKeyword[keyword].push(record);
            }
        }
    }
    return Object.fromEntries(Object.entries(byKeyword).sort(([a], [b]) => a.localeCompare(b)));
}

function writeBlockedRuntime(blockedReferences, destinationPath) {
    const payload = canonical({
        schemaVersion: 1,
        kind: 'dynasense-lspp-reference-blockers',
        blockedReferences,
    });
    const encoded = require('./deterministic-gzip.cjs')(Buffer.from(`${JSON.stringify(payload)}\n`), { level: 9 });
    fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
    fs.writeFileSync(destinationPath, encoded);
    return {
        file: "keywords/runtime/references/lspp_reference_blockers.runtime.json.gz",
        sha256: sha256(encoded),
        compressedBytes: encoded.length,
        keywordCount: Object.keys(blockedReferences).length,
        recordCount: Object.values(blockedReferences).reduce((sum, records) => sum + records.length, 0),
    };
}

function isWithin(parent, child) {
    const relative = path.relative(path.resolve(parent), path.resolve(child));
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function readManualRuntime(runtimeRoot = manualRuntimePath) {
    const manifestPath = path.join(runtimeRoot, 'manifest.json');
    const manifestBytes = fs.readFileSync(manifestPath);
    const manifest = JSON.parse(manifestBytes.toString('utf8'));
    if (!manifest || manifest.schemaVersion !== 1 ||
        manifest.kind !== 'dynasense-manual-semantic-runtime' ||
        manifest.compression !== 'gzip-json' || !manifest.shards) {
        throw new Error(`Unsupported manual semantic runtime: ${runtimeRoot}`);
    }
    const rules = [];
    for (const [shardId, descriptor] of Object.entries(manifest.shards).sort(([a], [b]) => a.localeCompare(b))) {
        const shardPath = path.resolve(runtimeRoot, descriptor.file);
        if (!isWithin(runtimeRoot, shardPath)) {
            throw new Error(`Unsafe manual semantic shard path: ${descriptor.file}`);
        }
        const encoded = fs.readFileSync(shardPath);
        if (encoded.length !== descriptor.compressedBytes || sha256(encoded) !== descriptor.sha256) {
            throw new Error(`Manual semantic shard integrity mismatch: ${shardId}`);
        }
        const plain = zlib.gunzipSync(encoded);
        const payload = JSON.parse(plain.toString('utf8'));
        if (plain.length !== descriptor.uncompressedBytes ||
            payload.schemaVersion !== 1 || payload.kind !== 'dynasense-manual-semantic-shard' ||
            payload.shard !== shardId || !Array.isArray(payload.rules) ||
            payload.rules.length !== descriptor.rules) {
            throw new Error(`Invalid manual semantic shard payload: ${shardId}`);
        }
        rules.push(...payload.rules);
    }
    return {
        manifest,
        manifestSha256: sha256(manifestBytes),
        rules,
    };
}

function schemaVariants(schema, helpers = schemaHelpers()) {
    const {lookupKeywordSchema} = helpers;
    const byCanonical = new Map();
    for (const keyword of Object.keys(schema).sort()) {
        const lookup = lookupKeywordSchema(keyword, schema);
        if (!lookup) continue;
        const canonical = normalizeKeywordName(lookup.canonicalName);
        if (!byCanonical.has(canonical)) byCanonical.set(canonical, []);
        byCanonical.get(canonical).push({ keyword: normalizeKeywordName(keyword), lookup });
    }
    return byCanonical;
}

function locateDefinitionField(lookup, fieldName, selector = null, helpers = schemaHelpers()) {
    const {getRenderedCards} = helpers;
    const target = normalizeFieldName(selector?.fieldName || fieldName);
    const matches = [];
    const cards = getRenderedCards(lookup.entry, lookup.activeOptions);
    for (let cardOffset = 0; cardOffset < cards.length; cardOffset++) {
        for (let fieldIndex = 0; fieldIndex < (cards[cardOffset] || []).length; fieldIndex++) {
            const field = cards[cardOffset][fieldIndex];
            if (normalizeFieldName(field?.n) !== target) continue;
            if (selector && (
                fieldIndex !== selector.fieldIndex ||
                String(field.t || '').trim().toLowerCase() !== String(selector.fieldType || '').trim().toLowerCase() ||
                field.p !== selector.position ||
                field.w !== selector.width
            )) continue;
            matches.push({
                cardIndex: cardOffset + 1,
                fieldIndex,
                fieldName: target,
                fieldType: field.t,
                position: field.p,
                width: field.w,
            });
        }
    }
    return matches.length === 1 ? { descriptor: matches[0], matches } : { descriptor: null, matches };
}

function definitionTarget(rule, schema, fallbackTarget, helpers = schemaHelpers()) {
    const {lookupKeywordSchema} = helpers;
    const targetKind = rule.relation?.targetKind || null;
    const targetKeywords = (rule.relation?.targetKeywords || []).map(normalizeKeywordName).filter(Boolean);
    const declaredTarget = targetKeywords[0] || fallbackTarget || normalizeKeywordName(rule.keyword);
    const targetLookup = lookupKeywordSchema(declaredTarget, schema);
    return {
        targetKind,
        target: normalizeKeywordName(targetLookup?.canonicalName || declaredTarget),
    };
}

function applyUserReferenceExclusions(handoff, policy) {
    const { contentSha256, ...core } = policy || {};
    const { contentSha256: handoffHash, ...handoffCore } = handoff || {};
    const hashRecord = value => sha256(JSON.stringify(canonical(value)));
    const invalid = () => { throw new Error('User reference exclusion identity mismatch'); };
    if (core.schemaVersion !== 1 || core.kind !== 'dynasense-user-reference-exclusions' ||
        core.authority !== 'explicit-user-decision' || hashRecord(core) !== contentSha256 ||
        core.handoffContentSha256 !== handoffHash || hashRecord(handoffCore) !== handoffHash || !Array.isArray(core.excludedBlocked) ||
        !Array.isArray(core.excludedReferences)) invalid();
    const blocked = new Set(core.excludedBlocked), references = structuredClone(handoff.references);
    if (blocked.size !== core.excludedBlocked.length || handoff.blocked.length !== blocked.size ||
        handoff.blocked.some(record => !blocked.has(hashRecord(record)))) invalid();
    for (const exclusion of core.excludedReferences) {
        const matches = (references[exclusion.keyword] || []).filter(record => hashRecord(record) === exclusion.recordSha256);
        if (matches.length !== 1 || matches[0].fieldName !== exclusion.fieldName || exclusion.disposition !== 'user-excluded') invalid();
        matches[0].relation = { kind: 'non-reference', otherwise: 'non-reference', targetKinds: [], targetKeywords: [] };
        matches[0].userExclusion = { status: 'user-excluded', policyContentSha256: contentSha256 };
    }
    for (const binding of core.confirmedReferenceBindings || []) {
        const matches = (references[binding.keyword] || []).filter(record => hashRecord(record) === binding.recordSha256);
        if (matches.length !== 1 || matches[0].fieldName !== binding.fieldName) invalid();
        Object.assign(matches[0], { relation: binding.relation, siblingTargetBinding: binding.siblingTargetBinding,
            userReferenceDecision: { sourceKind: binding.sourceKind, policyContentSha256: contentSha256, nativeConsumerVerified: false } });
    }
    return { references, blocked: handoff.blocked.filter(record => !blocked.has(hashRecord(record))),
        policy: { contentSha256, excludedSourceBranches: blocked.size, excludedPublishedFields: core.excludedReferences.length,
            confirmedReferenceBindings: core.confirmedReferenceBindings?.length || 0,
            status: 'user-excluded', completenessClaim: false } };
}

function buildIndex(schema, semanticRules, source = {}, lsppHandoff = null, helpers = schemaHelpers(), userExclusions = null, formKeywords = {},
    contactForm = keyword => require('../../out/core/semantics/catalogInputFormCatalogV4').getCatalogInputFormCatalogV4().formForKeyword(keyword, false),
    optionSpellingIndex = {}) {
    const projection = userExclusions ? applyUserReferenceExclusions(lsppHandoff, userExclusions) : lsppHandoff;
    const {lookupKeywordSchema} = helpers;
    // Runtime classification follows the consumer namespace. The original handoff
    // and its upstream source/content identities remain unchanged.
    const runtimeDescriptor = descriptor => Object.hasOwn(descriptor, 'source')
        ? { ...descriptor, source: "keyword-catalog" } : { ...descriptor };
    const variants = schemaVariants(schema, helpers);
    const descriptors = {};
    const blocked = [];

    for (const rule of (semanticRules || []).filter(item => item?.kind === 'entity-definition')) {
        const sourceLookup = lookupKeywordSchema(rule.keyword, schema);
        const canonical = normalizeKeywordName(sourceLookup?.canonicalName || rule.keyword);
        const candidates = variants.get(canonical) || [];
        if (candidates.length === 0) {
            blocked.push({
                ruleId: rule.ruleId,
                keyword: normalizeKeywordName(rule.keyword),
                fieldName: normalizeFieldName(rule.field),
                reason: 'keyword-not-in-field-schema',
            });
            continue;
        }
        const target = definitionTarget(rule, schema, canonical, helpers);
        for (const candidate of candidates) {
            const located = locateDefinitionField(candidate.lookup, rule.field, rule.selector, helpers);
            if (!located.descriptor || located.descriptor.fieldType !== 'integer') {
                blocked.push({
                    ruleId: rule.ruleId,
                    keyword: candidate.keyword,
                    fieldName: normalizeFieldName(rule.field),
                    reason: !located.descriptor
                        ? located.matches.length > 1 ? 'field-layout-ambiguous' : 'field-not-in-rendered-schema'
                        : 'definition-id-not-integer',
                    matches: located.matches,
                });
                continue;
            }
            descriptors[candidate.keyword] = {
                target: target.target,
                ...(target.targetKind ? { targetKind: target.targetKind } : {}),
                ...located.descriptor,
                ruleId: rule.ruleId,
                evidenceIds: (rule.evidence || []).map(item => item.evidenceId).filter(Boolean),
            };
        }
    }

    const lsppDescriptors = {};
    for (const [keyword, descriptor] of Object.entries(lsppHandoff?.definitions || {})) {
        if (REGISTRY_OWNED_DEFINITIONS.has(keyword)) continue;
        const lookup = lookupKeywordSchema(keyword, schema);
        const located = lookup && locateDefinitionField(lookup, descriptor.fieldName, descriptor, helpers);
        if (located?.descriptor?.fieldType === 'integer' && located.descriptor.cardIndex === descriptor.cardIndex) {
            lsppDescriptors[keyword] = { ...runtimeDescriptor(descriptor), ...located.descriptor };
        } else if (!lookup && sourceBoundDefinition(descriptor, lsppHandoff.source)) {
            // A pinned file-reader selector can cover a native spelling absent
            // from the independent editor schema (for example a TITLE alias).
            lsppDescriptors[keyword] = runtimeDescriptor(descriptor);
        }
    }
    const mergedDescriptors = { ...descriptors };
    // Keep semantic evidence while retaining the schema-matched native
    // namespace and selector. A semantic rule may omit its targetKind.
    for (const [keyword, descriptor] of Object.entries(lsppDescriptors)) {
        mergedDescriptors[keyword] = { ...descriptors[keyword], ...descriptor };
    }
    for (const keyword of new Set([...Object.keys(schema), ...Object.keys(formKeywords)])) {
        if (!keyword.startsWith('CONTACT_') || mergedDescriptors[keyword]) continue;
        const suffix = keyword.split('_').find(token => token === 'ID' || token === 'TITLE');
        if (!suffix) continue;
        const form = formKeywords[keyword] && contactForm(keyword);
        const prefix = (form?.reference.selectorRuleIds || []).flatMap(id => form.rules[id].selectors || [])
            .filter(selector => selector.placement === 'before-base' && selector.parserCallOrder === 0)
            .flatMap(selector => selector.values.filter(value => value.keywordSuffix === '_' + suffix))
            .flatMap(value => value.cards);
        let cardIndex = 0, fields;
        if (prefix.length) {
            // A verified raw TITLE card has no contact number, even if its text is numeric.
            if (prefix.length !== 1 || !prefix[0].fields.some(f => f.name === 'TITLE' && f.type === 0)) continue;
            fields = prefix[0].fields.map(f => ({ n: f.name, p: f.position, w: f.width, t: f.type === 1 ? 'integer' : 'other' }));
        } else {
            const lookup = lookupKeywordSchema(keyword, schema);
            if (!lookup?.activeOptions?.includes('ID')) continue;
            const cards = helpers.getRenderedCards(lookup.entry, lookup.activeOptions);
            cardIndex = cards.findIndex(card => card.some(f => f.n === 'HEADING' && f.t === 'string') &&
                card.some(f => f.n === 'CID' && f.t === 'integer'));
            if (cardIndex < 0) continue;
            fields = cards[cardIndex];
        }
        const fieldIndex = fields.findIndex(f => f.n === 'CID' && f.t === 'integer');
        if (fieldIndex < 0) continue;
        const field = fields[fieldIndex];
        mergedDescriptors[keyword] = { target: keyword, targetKind: 'contact', cardIndex: cardIndex + 1,
            fieldIndex, fieldName: field.n, fieldType: field.t, position: field.p, width: field.w };
    }
    // Reviewed owning fields. Supplemental material cards can use the same MID as a reference.
    for (const keyword of Object.keys(schema)) {
        if (mergedDescriptors[keyword]) continue;
        let fieldName, targetKind;
        if (keyword.startsWith('RIGIDWALL_') && keyword.split('_').includes('ID')) {
            fieldName = 'ID'; targetKind = 'rigidwall';
        } else if (keyword.startsWith('EFV_EOS_')) {
            fieldName = 'EOSID'; targetKind = 'efv-eos';
        } else if (keyword.startsWith('EFV_STRENGTH_')) {
            fieldName = 'STRID'; targetKind = 'efv-strength';
        } else if (keyword.startsWith('EFV_FAILURE_') && !keyword.startsWith('EFV_FAILURE_ADD_')) {
            fieldName = 'FAILID'; targetKind = 'efv-failure';
        } else if (keyword.startsWith('AIRBAG_') && keyword.split('_').includes('ID')
            && !keyword.startsWith('AIRBAG_REFERENCE_GEOMETRY')) {
            fieldName = 'ID'; targetKind = 'airbag-id';
        } else if (keyword === 'INTERFACE_DE_HBOND') {
            fieldName = 'ID'; targetKind = 'interface-id';
        } else continue;
        const lookup = lookupKeywordSchema(keyword, schema);
        const header = helpers.getRenderedCards(lookup.entry, lookup.activeOptions)[0];
        const field = header?.[0];
        if (field?.n !== fieldName || field.t !== 'integer') continue;
        if (targetKind === 'airbag-id' && header[1]?.n !== 'TITLE') continue;
        mergedDescriptors[keyword] = { target: keyword, targetKind, cardIndex: 1, fieldIndex: 0,
            fieldName, fieldType: field.t, position: field.p, width: field.w };
    }
    const headerFamilies = [
        ['material', 'MID', ['MAT_000', 'MAT_002_ANIS', 'MAT_002_SUNIL', 'MAT_100_DAMAGE', 'MAT_165B', 'MAT_217_ANIS', 'MAT_ANISOTROPIC_ELASTIC', 'MAT_ANISOTROPIC_ELASTIC_PHASE_CHANGE', 'MAT_COMPOSITE_FAILURE_SUNIL', 'MAT_PLASTIC_NONLINEAR_KINEMATIC_B', 'MAT_PML_ANISOTROPIC_ELASTIC', 'MAT_SPOTWELD_DAMAGE_FAILURE']],
        ['section', 'SECID', ['SECTION_EFV', 'SECTION_SHELL_EFG', 'SECTION_SHELL_THERMAL', 'SECTION_SHELL_XFEM', 'SECTION_SOLID_EFG', 'SECTION_SOLID_MISC', 'SECTION_SOLID_SPG']],
        ['segment-set', 'SID', ['SET_2D_SEGMENT', 'SET_2D_SEGMENT_COLLECT', 'SET_2D_SEGMENT_SET', 'SET_2D_SEGMENT_SET_COLLECT', 'SET_SEGMENT_ADD', 'SET_SEGMENT_INTERSECT']],
        ['beam-set', 'SID', ['SET_BEAM_ADD']],
        ['box-set', 'SID', ['SET_BOX']],
        ['point-set', 'SID', ['SET_POINT_LIST']],
        ['peri-laminate-set', 'SID', ['SET_PERI_LAMINATE']],
        ['node-set', 'SID', ['SET_NODE_ADD', 'SET_NODE_ADD_ADVANCED']],
        ['shell-set', 'SID', ['SET_SHELL_ADD', 'SET_SHELL_INTERSECT']],
        ['solid-set', 'SID', ['SET_SOLID_ADD']],
        ['part-set', 'SID', ['SET_PART_ADD']],
        ['hourglass', 'HGID', ['HOURGLASS']],
        ['box', 'BOXID', ['DEFINE_BOX_ADAPTIVE_LOCAL', 'DEFINE_BOX_COARSEN_LOCAL', 'DEFINE_BOX_DRAWBEAD_LOCAL', 'DEFINE_BOX_SPH_LOCAL']],
        ['coordinate-system', 'CID', ['DEFINE_COORDINATE_SYSTEM_IGES']],
        ['point-cloud', 'FID', ['DEFINE_POINT_CLOUD']],
        ['vector', 'VID', ['DEFINE_VECTOR_NODES']],
        ['point-cloud-field', 'FID', ['DEFINE_FIELD']],
        ['trim-curve', 'TCID', ['DEFINE_CURVE_TRIM', 'DEFINE_CURVE_TRIM_2D', 'DEFINE_CURVE_TRIM_3D', 'DEFINE_CURVE_TRIM_NEW']],
        ['connection', 'CON_ID', ['DEFINE_CONNECTION_PROPERTIES']],
        ['filter', 'ID', ['DEFINE_FILTER']],
        ['ispg-surface-coupling', 'CPL_ID', ['DEFINE_ISPG_TO_SURFACE_COUPLING']],
        ['pblast-air-geometry', 'GID', ['DEFINE_PBLAST_AIRGEO']],
        ['fiber-set', 'IDF', ['DEFINE_FIBERS']],
        ['haz-properties', 'ID_HAZ', ['DEFINE_HAZ_PROPERTIES']],
        ['stochastic-variation', 'ID_SV', ['DEFINE_STOCHASTIC_VARIATION']],
        ['external-variable', 'VID', ['LOAD_EXTERNAL_VARIABLE']],
        ['pyrotechnic-actuator', 'ID', ['LOAD_PYRO_ACTUATOR']],
    ];
    for (const type of ['EDGE', 'FACE', 'POINT']) {
        const prefix = 'SET_IGA_' + type + '_';
        const bases = Object.keys(schema).filter(keyword => {
            if (!keyword.startsWith(prefix)) return false;
            const variant = keyword.slice(prefix.length);
            if (type === 'POINT') return /^UVW_(?:COLLECT|LIST_COLLECT|LIST_GENERATE(?:_INCREMENT)?(?:_COLLECT)?)$/.test(variant);
            return /^(UVW|XYZ)(?:_LIST(?:_GENERATE(?:_INCREMENT)?)?)?(?:_COLLECT)?$/.test(variant) &&
                variant !== 'XYZ_LIST_GENERATE_INCREMENT_COLLECT';
        });
        headerFamilies.push(['iga-' + type.toLowerCase() + '-set', 'SID', bases]);
    }
    for (const [targetKind, field, bases] of headerFamilies) {
        for (const base of bases) for (const keyword of [base, base + '_TITLE']) {
            if (!Object.hasOwn(schema, keyword) || mergedDescriptors[keyword]) continue;
            const lookup = lookupKeywordSchema(keyword, schema);
            const { descriptor } = locateDefinitionField(lookup, field, null, helpers);
            if (descriptor?.fieldType !== 'integer') throw new Error('Missing definition field: ' + keyword + '.' + field);
            mergedDescriptors[keyword] = { ...descriptor, target: keyword, targetKind };
        }
    }
    // These native SET spellings share an owning header, including aliases absent from the editor schema.
    const nativeSetKinds = {
        'beam-set': ['SET_BEAM_LIST'], 'discrete-set': ['SET_DISCRETE_LIST'],
        'node-set': ['SET_NODE_INTERSECT', 'SET_NODES', 'SET_NODES_COLLECT', 'SET_NODES_LIST', 'SET_NODES_LIST_COLLECT'],
        'part-set': ['SET_PART_COLLECTION', 'SET_PART_LIST_COLLEC', 'SET_PART_LIST_COLLECTION', 'SET_PROPERTY'],
        'segment-set': ['SET_SEGMENT_LIST', 'SET_SEGMENT_N8'], 'shell-set': ['SET_SHELL', 'SET_SHELL_COLLECT'],
        'solid-set': ['SET_SOLID_GENERATE_INCREMENT_COLLECT', 'SET_SOLID_INTERSECT', 'SET_SOLID_LIST'],
        'tshell-set': ['SET_TSHELL_COLLECT', 'SET_TSHELL_GENERAL_COLLECT', 'SET_TSHELL_GENERATE_COLLECT'],
    };
    for (const [targetKind, bases] of Object.entries(nativeSetKinds)) {
        for (const keyword of bases) {
            if (!formKeywords[keyword] || mergedDescriptors[keyword]) continue;
            const form = contactForm(keyword);
            if (!form || form.reference.formRuleIds.length !== 1) continue;
            const field = form.rules[form.reference.formRuleIds[0]].cards[0]?.fields[0];
            if (field?.name !== (keyword === 'SET_NODE_INTERSECT' ? 'NSID' : 'SID') || field.type !== 1) continue;
            mergedDescriptors[keyword] = { target: keyword, targetKind, cardIndex: 1, fieldIndex: 0,
                fieldName: field.name, fieldType: 'integer', position: field.position, width: field.width };
        }
    }
    // Manual ID cards precede the load/boundary payload for these exact options.
    const optionalIdHeaders = {
        'database-cross-section': ['DATABASE_CROSS_SECTION_PLANE_ID', 'DATABASE_CROSS_SECTION_SET_ID'],
        'pore-pressure-boundary': ['BOUNDARY_PWP_NODE_ID', 'BOUNDARY_PWP_SET_ID', 'BOUNDARY_PWP_TABLE_ID', 'BOUNDARY_PWP_TABLE_SET_ID'],
        'segment-load': ['LOAD_SEGMENT_ID', 'LOAD_SEGMENT_SET_ID', 'LOAD_SEGMENT_NONUNIFORM_ID', 'LOAD_SEGMENT_SET_NONUNIFORM_ID'],
        'shell-load': ['LOAD_SHELL_ELEMENT_ID', 'LOAD_SHELL_SET_ID', 'LOAD_NURBS_SHELL_ID'],
        'ale-convection': ['LOAD_ALE_CONVECTION_ID'],
        'expansion-pressure': ['LOAD_EXPANSION_PRESSURE_ID'],
    };
    for (const [targetKind, keywords] of Object.entries(optionalIdHeaders)) {
        for (const keyword of keywords) {
            if (!formKeywords[keyword] || mergedDescriptors[keyword]) continue;
            mergedDescriptors[keyword] = { target: keyword, targetKind, cardIndex: 1,
                fieldIndex: 0, fieldName: targetKind === 'database-cross-section' ? 'CSID' : 'ID',
                fieldType: 'integer', position: 0, width: 10 };
        }
    }
    for (const keyword of Object.keys(formKeywords)) {
        if (keyword.startsWith('ELEMENT_') && keyword.endsWith('_TITLE') && !mergedDescriptors[keyword]) {
            const native = require('../../out/core/semantics/catalogNativeFileLayout');
            const binding = native.nativeSpellingBinding(keyword);
            const owner = mergedDescriptors[binding?.baseKeyword];
            // Some native TITLE aliases only change the displayed keyword. The first physical row is an element.
            if (binding?.displayOnly && !binding.prefixCard && owner?.fieldName === 'EID') {
                const form = contactForm(keyword);
                const raw = form?.reference.formRuleIds.length === 1 && form.rules[form.reference.formRuleIds[0]];
                const rule = raw && { ...raw, catalogSource: form.source };
                if (rule && native.nativeFileLayoutKind(rule, keyword) === 'element-fixed') {
                    const cards = native.nativeFileLayoutCards(rule, keyword), field = cards[0]?.fields[0];
                    if (field?.name === 'EID' && field.type === 1 && field.position === owner.position &&
                        field.width === owner.width && cards.length > 0) {
                        mergedDescriptors[keyword] = { target: keyword, targetKind: owner.targetKind, cardIndex: 1,
                            fieldIndex: 0, fieldName: 'EID', fieldType: 'integer', position: field.position,
                            width: field.width, recordMode: 'repeat-data-record-template', dataRecordOrdinal: 0,
                            recordStride: cards.length };
                    }
                }
            }
        }
        if (!mergedDescriptors[keyword] && /^INTERFACE_SSI(?:_AUX_EMBEDDED|_STATIC)?(?:_CONSTRAINED_OFFSET|_OFFSET)?_ID$/.test(keyword)) {
            const form = contactForm(keyword);
            const cards = (form?.reference.selectorRuleIds || []).flatMap(id => form.rules[id].selectors)
                .filter(s => s.placement === 'before-base').flatMap(s => s.values)
                .filter(v => v.keywordSuffix === '_ID').flatMap(v => v.cards);
            const field = cards[0]?.fields[0];
            if (cards.length === 1 && field?.name === 'ID' && field.type === 1 && cards[0].fields[1]?.name === 'HEADING') {
                mergedDescriptors[keyword] = { target: keyword, targetKind: 'interface-ssi', cardIndex: 1,
                    fieldIndex: 0, fieldName: field.name, fieldType: 'integer', position: field.position, width: field.width };
            }
        }
        if (!keyword.endsWith('_TITLE') || keyword.startsWith('CONTACT_') || mergedDescriptors[keyword]) continue;
        const base = keyword.slice(0, -6), owner = mergedDescriptors[base];
        if (!owner?.targetKind || owner.cardIndex !== 1) continue;
        const form = contactForm(keyword);
        if (form?.reference.aliasOf !== base || form.reference.formRuleIds.length !== 1) continue;
        const { reference, rules } = form;
        const field = rules[reference.formRuleIds[0]].cards[0]?.fields[owner.fieldIndex];
        if (field?.name !== owner.fieldName || field.type !== 1 ||
            field.position !== owner.position || field.width !== owner.width) continue;
        const prefix = require('../../out/core/semantics/catalogNativeFileLayout').nativeFilePrefixBinding(keyword);
        if (prefix?.noPrefixRepeatEvidence && !prefix.prefixCard && prefix.baseKeyword === base) {
            mergedDescriptors[keyword] = { target: keyword, targetKind: owner.targetKind, cardIndex: 1,
                fieldIndex: owner.fieldIndex, fieldName: owner.fieldName, fieldType: owner.fieldType,
                position: owner.position, width: owner.width, recordMode: 'repeat-all-data-records',
                ...(owner.formatContracts ? { formatContracts: owner.formatContracts } : {}) };
            continue;
        }
        if (['node', 'element', 'curve', 'table'].includes(owner.targetKind) ||
            (owner.recordMode && owner.recordMode !== 'exact-data-record-ordinal')) continue;
        const rawTitle = prefix?.prefixFormat === 'raw' && prefix.prefixCard?.fields?.[0]?.name === 'TITLE';
        const efvHeading = ['efv-eos', 'efv-strength', 'efv-failure'].includes(owner.targetKind) &&
            prefix?.baseKeyword === base && prefix.prefixFormat === 'input' &&
            prefix.prefixCard?.fields[0]?.name === 'ID' && prefix.prefixCard.fields[1]?.name === 'HEADING';
        if (!rawTitle && !efvHeading) continue;
        mergedDescriptors[keyword] = { target: keyword, targetKind: owner.targetKind, cardIndex: 2,
            fieldIndex: owner.fieldIndex, fieldName: owner.fieldName, fieldType: owner.fieldType,
            position: owner.position, width: owner.width,
            ...(owner.formatContracts ? { formatContracts: owner.formatContracts, recordMode: owner.recordMode,
                dataRecordOrdinal: 1 } : {}) };
    }
    // AIRBAG_PARTICLE manual, cards MPP and ID. Both ID and TITLE carry BAGID.
    for (const spelling of Object.keys(optionSpellingIndex)) {
        const keyword = normalizeKeywordName(spelling);
        const match = /^AIRBAG_PARTICLE(_MPP)?(?:_DECOMPOSITION)?_(?:ID|TITLE)(?:_(?:INFLATION|JET|MOLEFRACTION))?(?:_SEGMENT)?(?:_TIME)?$/.exec(keyword);
        if (mergedDescriptors[keyword]) continue;
        if (match || keyword === 'AIRBAG_CPG_TITLE') {
            mergedDescriptors[keyword] = { target: keyword, targetKind: 'airbag-id', cardIndex: match?.[1] ? 2 : 1,
                fieldIndex: 0, fieldName: 'BAGID', fieldType: 'integer', position: 0, width: 10 };
        }
        // Both joint families read JID first when ID occurs, regardless of the order of LOCAL and FAILURE.
        if (/^CONSTRAINED_JOINT_(?:COOR_)?(?:SPHERICAL|REVOLUTE|CYLINDRICAL|PLANAR|UNIVERSAL|TRANSLATIONAL(?:_MOTOR)?|LOCKING|ROTATIONAL_MOTOR|GEARS|RACK_AND_PINION|CONSTANT_VELOCITY|PULLEY|SCREW|HARMONIC)(?:_(?:LOCAL|FAILURE|ID))+$/.test(keyword)
            && keyword.split('_').includes('ID')) {
            mergedDescriptors[keyword] = { target: keyword, targetKind: 'joint', cardIndex: 1, fieldIndex: 0,
                fieldName: 'JID', fieldType: 'integer', position: 0, width: 10 };
        }
    }
    for (const keyword of Object.keys(formKeywords)) {
        if (!mergedDescriptors[keyword] &&
            /^AIRBAG_PARTICLE_MPP(?:_DECOMPOSITION)?(?:_(?:INFLATION|JET|MOLEFRACTION))?(?:_SEGMENT)?(?:_TIME)?_(?:ID|TITLE)$/.test(keyword)) {
            mergedDescriptors[keyword] = { target: keyword, targetKind: 'airbag-id', cardIndex: 2,
                fieldIndex: 0, fieldName: 'BAGID', fieldType: 'integer', position: 0, width: 10 };
        }
        if (keyword.startsWith('AIRBAG_') && keyword.endsWith('_TITLE') && !mergedDescriptors[keyword]) {
            const owner = mergedDescriptors[keyword.slice(0, -6) + '_ID'];
            const form = contactForm(keyword);
            const rule = form?.reference.formRuleIds.length === 1 && form.rules[form.reference.formRuleIds[0]];
            const fields = rule?.cards?.[0]?.fields;
            if (owner?.targetKind === 'airbag-id' && owner.cardIndex === 1 && fields?.[0]?.name === 'ID' &&
                fields[0].type === 1 && fields[0].position === owner.position && fields[0].width === owner.width &&
                fields[1]?.name === 'TITLE') {
                mergedDescriptors[keyword] = { ...owner, target: keyword };
            }
        }
    }
    // Changing ICID renumbers the native constraint; changing adjacent DNID only changes its dependent node.
    for (const suffix of ['', '_ID', '_TITLE', '_LOCAL', '_LOCAL_ID', '_LOCAL_TITLE']) {
        const target = 'CONSTRAINED_INTERPOLATION' + suffix;
        mergedDescriptors[target] = { target, targetKind: 'interpolation-constraint', cardIndex: 1, fieldIndex: 0,
            fieldName: 'ICID', fieldType: 'integer', position: 0, width: 10 };
    }
    // These spellings are normalized by the native reader without moving the owning field.
    for (const shape of ['FLAT', 'PRISM']) {
        for (const [input, output] of [['ID_DISPLAY', 'DISPLAY_ID'], ['ID_MOTION', 'MOTION_ID'],
            ['ID_MOTION_DISPLAY', 'MOTION_DISPLAY_ID'], ['MOTION_ID_DISPLAY', 'MOTION_DISPLAY_ID']]) {
            const prefix = 'RIGIDWALL_GEOMETRIC_' + shape + '_';
            const owner = mergedDescriptors[prefix + output];
            if (owner?.targetKind === 'rigidwall') mergedDescriptors[prefix + input] = { ...owner, target: prefix + input };
        }
    }
    // Reader/writer comparisons place the alias ID in precisely the same first card and slot.
    const firstCardAliases = [
        ...['ALE_STRUCTURED_MESH_CONTROL_POINTS',
            'ALE_REFERENCE_SYSTEM_CURVE', 'ALE_REFERENCE_SYSTEM_NODE', 'ALE_REFERENCE_SYSTEM_SWITCH',
            'LOAD_BLAST_ENHANCED'].map(base => [base, base + '_ID', base + '_TITLE']),
        ...['EM_EOS_BURGESS', 'EM_EOS_MEADON', 'EM_POINT_SET', 'EM_RANDLES_MESHLESS',
            'ICFD_MODEL_POROUS', 'IGA_1D_BREP', 'IGA_2D_BREP']
            .map(base => [base, base + '_TITLE']),
        ['IGA_2D_BASIS_TRANSFORM_XYZ', 'IGA_2D_BEZIER_XYZ'],
        ['IGA_3D_BASIS_TRANSFORM_XYZ', 'IGA_3D_BEZIER_XYZ'],
        ['INTERFACE_DE_HBOND', 'INTERFACE_DE_HBOND_ID', 'INTERFACE_DE_HBOND_TITLE'],
        ...['AIRBAG_FLUID_AND_GAS', 'INTERFACE_SSI_AUX_EMBEDDED_CONSTRAINED_OFFSET',
            'INTERFACE_SSI_AUX_EMBEDDED_OFFSET', 'INTERFACE_SSI_OFFSET', 'INTERFACE_SSI_STATIC_CONSTRAINED_OFFSET',
            'INTERFACE_SSI_STATIC', 'LOAD_ALE_CONVECTION', 'LOAD_SEGMENT_SET_NONUNIFORM',
            'LOAD_SEGMENT_SET', 'LOAD_SEGMENT', 'LOAD_SHELL_ELEMENT'].map(base => [base + '_ID', base + '_TITLE']),
        ['MAT_PML_ANISOTROPIC_ELASTIC', 'MAT_245_ANISO'],
        ['LOAD_SHELL_ELEMENT_ID', 'LOAD_SHELL_SET_TITLE'],
    ];
    for (const [base, ...aliases] of firstCardAliases) {
        const owner = mergedDescriptors[base];
        if (owner?.cardIndex !== 1) continue;
        const { targetKind, cardIndex, fieldIndex, fieldName, fieldType, position, width } = owner;
        for (const target of aliases) {
            mergedDescriptors[target] ??= { target, targetKind, cardIndex, fieldIndex, fieldName, fieldType, position, width,
                ...(owner.formatContracts ? { formatContracts: owner.formatContracts } : {}) };
        }
    }
    // The native reader consumes each TITLE data row as an entity, including row one.
    for (const base of ['ELEMENT_DISCRETE_SPHERE', 'ELEMENT_DISCRETE_SPHERE_VOLUME', 'ELEMENT_TSHELL', 'IGA_SHELL']) {
        const owner = mergedDescriptors[base];
        if (!owner) continue;
        const keyword = base + '_TITLE';
        mergedDescriptors[keyword] = { target: keyword, targetKind: owner.targetKind, cardIndex: 1, fieldIndex: 0,
            fieldName: owner.fieldName, fieldType: owner.fieldType, position: owner.position, width: owner.width,
            recordMode: 'repeat-all-data-records' };
    }
    // Native round trips locate the owning ID on the first row of each group.
    for (const [base, recordStride] of [
        ['ELEMENT_TSHELL_BETA', 2], ['ELEMENT_SHELL_MCID', 3], ['ELEMENT_SHELL_THICKNESS_MCID', 3],
        ['ELEMENT_SOLID_H27_DOF', 5], ['ELEMENT_SOLID_H8TOH20_DOF', 2], ['ELEMENT_SOLID_H8TOH27_DOF', 2],
        ['ELEMENT_SOLID_H8TOH20_ORTHO_DOF', 4], ['ELEMENT_SOLID_H8TOH27_ORTHO_DOF', 4],
        ['ELEMENT_SOLID_TET4TOTET10_ORTHO_DOF', 4], ['ELEMENT_SEATBELT_SLIPRING', 2],
    ]) {
        const owner = mergedDescriptors[base];
        if (!owner) continue;
        const target = base + '_TITLE';
        const { targetKind, fieldName, fieldType, position, width } = owner;
        mergedDescriptors[target] = { target, targetKind, cardIndex: 1, fieldIndex: 0, fieldName, fieldType,
            position, width, recordMode: 'repeat-data-record-template', dataRecordOrdinal: 0, recordStride };
    }
    // These input spellings have no title prefix. Native fixed layouts supply the EID width and group length.
    const fixedElementSpellings = [
        ...[
            'ELEMENT_BEAM_ORIENTATION_OFFSET', 'ELEMENT_BEAM_PID', 'ELEMENT_BEAM_SCALAR', 'ELEMENT_BEAM_SECTION',
            'ELEMENT_BEAM_THICKNESS', 'ELEMENT_SHELL_OFFSET', 'ELEMENT_SOLID_H20_DOF', 'ELEMENT_SOLID_H27',
            'ELEMENT_SOLID_H64', 'ELEMENT_SOLID_H8TOH20', 'ELEMENT_SOLID_H8TOH20_FORMAT2',
            'ELEMENT_SOLID_H8TOH20_ORTHO_FORMAT2', 'ELEMENT_SOLID_H8TOH27', 'ELEMENT_SOLID_H8TOH27_FORMAT2',
            'ELEMENT_SOLID_H8TOH27_ORTHO_FORMAT2', 'ELEMENT_SOLID_H8TOH64', 'ELEMENT_SOLID_H8TOH64_FORMAT2',
            'ELEMENT_SOLID_P21', 'ELEMENT_SOLID_P6TOP21', 'ELEMENT_SOLID_P6TOP21_FORMAT2', 'ELEMENT_SOLID_T4TOT10',
            'ELEMENT_SOLID_T4TOT10_FORMAT2', 'ELEMENT_SOLID_T4TOT15', 'ELEMENT_SOLID_T4TOT15_FORMAT2',
            'ELEMENT_SOLID_TET4TOTET10', 'ELEMENT_SOLID_TET4TOTET10_FORMAT2',
        ].flatMap(base => [base, base + '_TITLE']),
        'ELEMENT_MASS_NODE_SET', 'ELEMENT_SEATBELT_TITLE', 'ELEMENT_SOLID_DOF_TITLE', 'ELEMENT_SOLID_H20_TITLE',
        'ELEMENT_SOLID_H8TOH20_ORTHO_TITLE', 'ELEMENT_SOLID_H8TOH27_ORTHO_TITLE', 'ELEMENT_SOLID_ORTHO_DOF_TITLE',
        'ELEMENT_SOLID_ORTHO_TITLE', 'ELEMENT_SOLID_P40_TITLE', 'ELEMENT_SOLID_PERI_TITLE',
        'ELEMENT_SOLID_T15_TITLE', 'ELEMENT_SOLID_T20_TITLE', 'ELEMENT_SOLID_TET4TOTET10_DOF_FORMAT2_TITLE',
        'ELEMENT_SOLID_TET4TOTET10_ORTHO_TITLE', 'ELEMENT_SOLID_TITLE',
    ];
    const nativeLayout = require('../../out/core/semantics/catalogNativeFileLayout');
    for (const target of fixedElementSpellings) {
        if (!formKeywords[target]) continue;
        const form = contactForm(target);
        if (form?.reference.formRuleIds.length !== 1) continue;
        const rule = { ...form.rules[form.reference.formRuleIds[0]], catalogSource: form.source };
        const base = target.replace(/_TITLE$/, '');
        const kind = nativeLayout.nativeFileLayoutKind(rule, base);
        if (!['element-solid-records', 'element-fixed', 'generic-fixed', 'batch-fixed'].includes(kind)) continue;
        const cards = nativeLayout.nativeFileLayoutCards(rule, base), field = cards[0]?.fields[0];
        if (field?.name !== 'EID' || field.type !== 1 || field.position !== 0) continue;
        mergedDescriptors[target] = { target, targetKind: 'element-' + base.split('_')[1].toLowerCase(),
            fieldName: field.name, cardIndex: 1, fieldIndex: 0, fieldType: 'integer', position: 0, width: field.width,
            recordMode: 'repeat-data-record-template', dataRecordOrdinal: 0, recordStride: cards.length };
    }
    // For these headers both the saved field and its native entity inventory follow the input ID.
    for (const [targetKind, fieldName, cardIndex, recordStride, keywords] of [
        ['ale-structured-mesh', 'MSHID', 1, 2, ['ALE_STRUCTURED_MESH_ID', 'ALE_STRUCTURED_MESH_TITLE']],
        ['joint-stiffness', 'JSID', 1, 4, ['CYLINDRICAL', 'FLEXION-TORSION', 'GENERAL', 'GENERALIZED', 'TRANSLATIONAL']
            .map(option => 'CONSTRAINED_JOINT_STIFFNESS_' + option)],
        ['joint-stiffness', 'JSID', 2, 5, ['CYLINDRICAL', 'FLEXION-TORSION', 'GENERAL', 'GENERALIZED', 'TRANSLATIONAL']
            .flatMap(option => ['_ID', '_TITLE'].map(suffix => 'CONSTRAINED_JOINT_STIFFNESS_' + option + suffix))],
        ['hex-spot-weld', 'ID_SW', 1, 2, ['DEFINE_HEX_SPOTWELD_ASSEMBLY', 'DEFINE_HEX_SPOTWELD_ASSEMBLY_4',
            'DEFINE_HEX_SPOTWELD_ASSEMBLY_8']],
        ['hex-spot-weld', 'ID_SW', 2, 3, ['DEFINE_HEX_SPOTWELD_ASSEMBLY_TITLE', 'DEFINE_HEX_SPOTWELD_ASSEMBLY_4_TITLE',
            'DEFINE_HEX_SPOTWELD_ASSEMBLY_8_TITLE']],
        ['hex-spot-weld', 'ID_SW', 1, 3, ['DEFINE_HEX_SPOTWELD_ASSEMBLY_16']],
        ['hex-spot-weld', 'ID_SW', 2, 4, ['DEFINE_HEX_SPOTWELD_ASSEMBLY_16_TITLE']],
        ['point-constraint', 'CID', 1, 4, ['CONSTRAINED_POINTS', 'CONSTRAINED_POINTS_ID', 'CONSTRAINED_POINTS_TITLE']],
        ['spot-weld', 'WID', 1, 2, ['CONSTRAINED_SPOTWELD_ID', 'CONSTRAINED_SPOTWELD_TITLE']],
        ['spot-weld', 'WID', 1, 3, ['CONSTRAINED_SPOTWELD_FILTERED_FORCE_ID', 'CONSTRAINED_SPOTWELD_FILTERED_FORCE_TITLE']],
        ['ale-airbag', 'BAGID', 1, 3, ['DEFINE_ALEBAG_BAG']],
        ['ale-airbag', 'BAGID', 2, 4, ['DEFINE_ALEBAG_BAG_TITLE']],
        ['ale-airbag-hole', 'HOLEID', 1, 1, ['DEFINE_ALEBAG_HOLE']],
        ['ale-airbag-hole', 'HOLEID', 2, 2, ['DEFINE_ALEBAG_HOLE_TITLE']],
        ['dualcese-eos', 'EOSID', 1, 1, ['CAV_HOMOG_EQUILIB', 'IDEAL_GAS', 'NASG', 'VAN_DER_WAALS_GENERALIZED']
            .map(option => 'DUALCESE_EOS_' + option)],
        ['dualcese-eos', 'EOSID', 1, 2, ['DUALCESE_EOS_COCHRAN_CHAN', 'DUALCESE_EOS_JWL']],
        ['dualcese-eos', 'EOSID', 1, 3, ['DUALCESE_EOS_INFLATOR1']],
        ['dualcese-eos', 'EOSID', 1, 5, ['DUALCESE_EOS_INFLATOR2']],
        ['dualcese-part-set', 'SID', 1, null, ['DUALCESE_PARTSET']],
        ['material', 'MID', 1, null, ['MAT_179_FAILURE', 'MAT_180_FAILURE']],
        ['em-circuit', 'CIRCID', 1, null, ['EM_CIRCUIT_SOURCE', 'EM_CIRCUIT_SOURCE_TITLE']],
        ['em-eos', 'EOSID', 1, null, ['EM_EOS_PERMEABILITY_TITLE', 'EM_EOS_TABULATED2']],
        ['ale-airbag-inflator', 'INFID', 1, null, ['DEFINE_ALEBAG_INFLATOR']],
        ['ale-airbag-inflator', 'INFID', 2, null, ['DEFINE_ALEBAG_INFLATOR_TITLE']],
        ['multi-set', 'AMMSID', 1, null, ['SET_MULTI_MATERIAL_GROUP_LIST_GPNAME', 'SET_MULTI-MATERIAL_GROUP',
            'SET_MULTI-MATERIAL_GROUP_LIST', 'SET_MULTIMATERIAL_GROUP_LIST']],
        ['multi-set', 'AMMSID', 2, null, ['SET_MULTI_MATERIAL_GROUP_LIST_GPNAME_TITLE']],
        ['iga-edge-uvw', 'EID', 1, 1, ['IGA_EDGE_UVW_TITLE']],
        ['iga-edge-xyz', 'EID', 1, 1, ['IGA_EDGE_XYZ_TITLE']],
        ['iga-point', 'PID', 1, 1, ['IGA_POINT_UVW_TITLE']],
        ['iga-solid', 'SID', 1, 1, ['IGA_SOLID_TITLE']],
    ]) {
        for (const target of keywords) {
            mergedDescriptors[target] = { target, targetKind, fieldName, cardIndex, fieldIndex: 0,
                fieldType: 'integer', position: 0, width: 10, ...(recordStride ? {
                    recordMode: 'repeat-data-record-template', dataRecordOrdinal: cardIndex - 1, recordStride,
                } : {}) };
        }
    }
    for (const target of ['NODE_NODES', 'NODES']) {
        const node = mergedDescriptors.NODE;
        if (node) mergedDescriptors[target] = { target, targetKind: 'node', cardIndex: 1, fieldIndex: 0,
            fieldName: node.fieldName, fieldType: node.fieldType, width: node.width, position: node.position,
            recordMode: 'repeat-all-data-records', ...(node.formatContracts ? { formatContracts: node.formatContracts } : {}) };
    }
    // A sensor title belongs to each sensor instance. SET without UPDATE and
    // FUNCTION consume the block tail; a second numeric row is not another ID.
    for (const [base, targetKind, fieldName, bodyCount] of [
        ['SENSOR_CONTROL', 'sensor-control', 'CNTLID', 2],
        ['SENSOR_SWITCH', 'sensor-switch', 'SWITID', 1],
        ['SENSOR_DEFINE_CALC_MATH', 'sensor-define', 'SENSID', 1],
        ['SENSOR_DEFINE_CALC-MATH', 'sensor-define', 'SENSID', 1],
        ['SENSOR_DEFINE_NODE_SET', 'sensor-define', 'SENSID', 1],
        ['SENSOR_DEFINE_ELEMENT_SET', 'sensor-define', 'SENSID', null],
        ['SENSOR_DEFINE_ELEMENT_SET_UPDATE', 'sensor-define', 'SENSID', 3],
        ['SENSOR_DEFINE_FUNCTION_UPDATE', 'sensor-define', 'SENSID', null],
        ...['CALC_MATH', 'CALC-MATH', 'NODE', 'NODE_SET', 'ELEMENT', 'FORCE', 'MISC']
            .map(option => ['SENSOR_DEFINE_' + option + '_UPDATE', 'sensor-define', 'SENSID', 2]),
    ]) {
        for (const suffix of ['', '_TITLE']) {
            const target = base + suffix;
            if (mergedDescriptors[target] || !formKeywords[target]) continue;
            const ordinal = Number(Boolean(suffix));
            mergedDescriptors[target] = { target, targetKind, fieldName, cardIndex: ordinal + 1, fieldIndex: 0,
                fieldType: 'integer', position: 0, width: 10, ...(bodyCount ? { recordMode: 'repeat-data-record-template',
                    dataRecordOrdinal: ordinal, recordStride: bodyCount + ordinal } : {}) };
        }
    }
    const nativeCurveHeaders = ['DEFINE_CURVE_3858', 'DEFINE_CURVE_5434A', 'DEFINE_CURVE_COMPENSATION_CONSTRAINT_BEGIN',
        'DEFINE_CURVE_COMPENSATION_CONSTRAINT_END'].flatMap(keyword => [keyword, keyword + '_TITLE'])
        .concat('DEFINE_CURVE_BOX_ADAPTIVITY_TITLE', 'DEFINE_CURVE_DRAWBEAD_TITLE');
    const scanned = Object.entries(mergedDescriptors)
        .filter(([, descriptor]) => descriptor.targetKind === 'curve' || descriptor.targetKind === 'table')
        .map(([keyword]) => keyword)
        .concat(nativeCurveHeaders.filter(keyword => Object.hasOwn(formKeywords, keyword) && !mergedDescriptors[keyword]))
        .sort();
    const drawable = scanned.filter(keyword => DRAWABLE_DEFINITIONS.has(keyword));
    const generic = {};
    const onDemand = {};
    for (const [keyword, descriptor] of Object.entries(mergedDescriptors).sort(([a], [b]) => a.localeCompare(b))) {
        if (descriptor.targetKind === 'curve' || descriptor.targetKind === 'table') continue;
        (isOnDemandDefinition(descriptor)
            ? onDemand : generic)[keyword] = descriptor;
    }

    return {
        schemaVersion: 2,
        generatedFrom: {
            fieldData: "keywords/runtime/schema/field_data.json",
            manualSemanticRuntimeId: source.runtimeId || null,
            manualSemanticManifestSha256: source.manifestSha256 || null,
            ...(lsppHandoff ? {
                datasetVersion: lsppHandoff.source?.datasetVersion || null,
                lsppDatabaseSha256: lsppHandoff.source?.databaseSha256 || null,
                lsppHandoffSha256: source.lsppHandoffSha256 || null,
                lsppHandoffContentSha256: lsppHandoff.contentSha256 || null,
            } : {}),
        },
        definitionKeywords: {
            scanned,
            drawable,
            indexOnly: scanned.filter(keyword => !DRAWABLE_DEFINITIONS.has(keyword)),
            generic,
            onDemand,
            blocked,
        },
        references: Object.fromEntries(Object.entries(projection?.references || {})
            .map(([keyword, records]) => [keyword, records.map(runtimeDescriptor)])),
        ...(lsppHandoff ? { blockedReferences: compactBlockedReferences(projection.blocked) } : {}),
        ...(userExclusions ? { userReferenceExclusions: projection.policy } : {}),
        ...(lsppHandoff ? { lsppReferenceCoverage: lsppHandoff.summary } : {}),
        ...(lsppHandoff?.nativeIncludeOffsets ? { nativeIncludeOffsets: lsppHandoff.nativeIncludeOffsets } : {}),
        ...(lsppHandoff?.nativeAuxiliaryReferenceFields ? { nativeAuxiliaryReferenceFields: lsppHandoff.nativeAuxiliaryReferenceFields } : {}),
    };
}

function sourceBoundDefinition(descriptor, source) {
    const address = value => require('../../out/core/semantics/descriptorIdentity').isDescriptorIdentity(value, true);
    const formats = descriptor.formatContracts || [];
    return source?.datasetSha256 === "b61593ada0d37dae30af8b4a4a5e87d403be338eda70bd5b4782ca0e0d0a1d28" &&
        descriptor.source === "keyword-catalog" && descriptor.fieldType === 'integer' &&
        (descriptor.recordMode === 'exact-data-record-ordinal' || descriptor.recordMode === 'repeat-data-record-template' &&
            Number.isSafeInteger(descriptor.recordStride) && descriptor.recordStride > 0 && descriptor.dataRecordOrdinal < descriptor.recordStride) &&
        Number.isInteger(descriptor.dataRecordOrdinal) && descriptor.dataRecordOrdinal >= 0 &&
        descriptor.cardIndex === descriptor.dataRecordOrdinal + 1 &&
        Number.isInteger(descriptor.fieldIndex) && descriptor.fieldIndex >= 0 &&
        address(descriptor.nativeMapAddress) && address(descriptor.nativeCardArrayAddress) &&
        address(descriptor.nativeFieldAddress) && descriptor.selectorRuleId && descriptor.selectorEvidenceIds?.length &&
        formats.length === 4 && ['standard', 'long', 'i10'].every(mode => formats.some(format =>
            format.format === mode && format.mode === 'fixed' && Number.isInteger(format.position) && format.position >= 0 &&
            Number.isInteger(format.width) && format.width > 0 && format.width <= 256)) &&
        formats.some(format => format.format === 'comma' && format.mode === 'comma' &&
            format.fieldIndex === descriptor.fieldIndex);
}

function isOnDemandDefinition(descriptor) {
    return ON_DEMAND_TARGET_KINDS.has(descriptor.targetKind) ||
        ['repeat-all-data-records', 'repeat-data-record-template'].includes(descriptor.recordMode);
}

module.exports = { readManualRuntime, buildIndex, writeBlockedRuntime };
