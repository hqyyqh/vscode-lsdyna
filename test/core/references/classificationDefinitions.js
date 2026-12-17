'use strict';

const {
    assert,
    numberedAliasContract,
    aliasKeywords,
    keywordSchema,
    getActionableFieldReferenceInfo,
    getFieldReferenceInfo,
    getRegistryApprovedFieldReferenceInfo,
    manualRulesForField
} = require('./classificationFixtures');

module.exports = function registerDefinitions() {
    it('overlays only exact Definition Registry approvals without changing legacy manual lookup', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const part = keywordSchema.lookupKeywordSchema('PART', schema);
        const adpopt = part.entry.c[1].find(item => item.n === 'ADPOPT');
        const approved = getRegistryApprovedFieldReferenceInfo({
            keyword: 'PART',
            cardIndex: 2,
            field: adpopt,
        });
        const mat = keywordSchema.lookupKeywordSchema('MAT_PIECEWISE_LINEAR_PLASTICITY', schema);
        const lcss = mat.entry.c[1].find(item => item.n === 'LCSS');

        assert.equal(approved.definitionRegistry.approved, true);
        assert.equal(approved.definitionRegistry.f12Authorized, true);
        assert.match(approved.definitionRegistry.authoringRelationId, /^authoring-relation:[0-9a-f]{24}$/);
        assert.equal(approved.definitionRegistry.retainedReviewState, 'coverage-gap');
        assert.equal(approved.definitionRegistry.operationalProjection.ambiguous, false);
        const operational = getRegistryApprovedFieldReferenceInfo({
            keyword: 'MAT_PIECEWISE_LINEAR_PLASTICITY',
            cardIndex: 2,
            field: lcss,
        });
        assert.equal(operational.definitionRegistry.approved, true);
        assert.equal(operational.definitionRegistry.retainedReviewState, 'operational-default');
        assert.ok(getFieldReferenceInfo({
            keyword: 'MAT_PIECEWISE_LINEAR_PLASTICITY',
            cardIndex: 2,
            field: lcss,
        }));
    });

    it('rejects each ambiguous coordinate unless one exact unambiguous relation supersedes it', function () {
        this.timeout(5_000);
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const catalog = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        let matchingAmbiguousCoordinates = 0;
        const visited = new Set();
        for (const record of catalog.allReferenceRecords()) {
            if (record.operationalProjection?.ambiguous !== true) continue;
            const coordinate = [
                record.field.keyword,
                record.field.cardIndex,
                record.field.fieldIndex,
                record.field.fieldName,
                record.field.fieldType,
                record.field.position,
                record.field.width,
            ].join('|');
            if (visited.has(coordinate)) continue;
            visited.add(coordinate);
            const lookup = keywordSchema.lookupKeywordSchema(record.field.keyword, schema);
            if (!lookup) continue;
            const card = keywordSchema.getRenderedCards(lookup.entry, lookup.activeOptions)
                [record.field.cardIndex - 1];
            const field = card?.[record.field.fieldIndex];
            if (!field || field.n !== record.field.fieldName || field.t !== record.field.fieldType ||
                field.p !== record.field.position || field.w !== record.field.width) continue;
            const actionable = getActionableFieldReferenceInfo({
                keyword: record.field.keyword,
                cardIndex: record.field.cardIndex,
                field,
            });
            if (actionable) {
                assert.equal(actionable.definitionRegistry?.operationalProjection?.ambiguous, false,
                    record.authoringRelationId);
                continue;
            }
            matchingAmbiguousCoordinates += 1;
        }
        assert.ok(matchingAmbiguousCoordinates > 0,
            'fixture must cover schema-matching ambiguous projections');
    });

    it('prefers one exact unambiguous coordinate over retained ambiguous candidates', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const lookup = keywordSchema.lookupKeywordSchema('INTERFACE_SPRINGBACK_LSDYNA', schema);
        const field = keywordSchema.getRenderedCards(lookup.entry, lookup.activeOptions)[0][0];
        const info = getRegistryApprovedFieldReferenceInfo({
            keyword: 'INTERFACE_SPRINGBACK_LSDYNA', cardIndex: 1, field,
        });

        assert.equal(field.n, 'PSID');
        assert.deepEqual(info.targetKinds, ['part-set']);
        assert.equal(info.definitionRegistry.operationalProjection.ambiguous, false);
        assert.equal(info.definitionRegistry.f12Authorized, true);
        assert.equal(info.definitionRegistry.authoringRelationId,
            'authoring-relation:d95699c6a4cffce28011c3e5');
    });

    it('does not revive a corrected definition through an unapproved legacy reference fallback', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const lookup = keywordSchema.lookupKeywordSchema('SET_PART', schema);
        const sid = keywordSchema.getRenderedCards(lookup.entry, lookup.activeOptions)[0][0];
        const retained = getFieldReferenceInfo({ keyword: 'SET_PART', cardIndex: 1, field: sid });

        assert.equal(sid.n, 'SID');
        assert.equal(retained.relation.kind, 'entity-reference');
        assert.equal(retained.definitionRegistry, undefined);
        assert.equal(getActionableFieldReferenceInfo({
            keyword: 'SET_PART', cardIndex: 1, field: sid,
        }), null);
        assert.equal(getRegistryApprovedFieldReferenceInfo({
            keyword: 'SET_PART', cardIndex: 1, field: sid,
        }), null);
    });

    it('gives exact definition scanners priority over stale reference projections', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        for (const [keyword, fieldName] of [
            ['SET_NODE', 'SID'],
            ['DUALCESE_MESH_PART', 'PID'],
            ['HOURGLASS', 'HGID'],
        ]) {
            const lookup = keywordSchema.lookupKeywordSchema(keyword, schema);
            const field = keywordSchema.getRenderedCards(lookup.entry, lookup.activeOptions)[0][0];
            const retained = getFieldReferenceInfo({ keyword, cardIndex: 1, field });
            assert.equal(field.n, fieldName);
            assert.equal(retained.relation.kind, 'entity-reference');
            assert.equal(retained.definitionRegistry.approved, true);
            assert.equal(getActionableFieldReferenceInfo({ keyword, cardIndex: 1, field }), null);
        }
    });

    it('keeps cross-type definition coordinates ahead of stale reference projections', function () {
        const aliasRows = [];

        this.timeout(10_000);
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        let crossTypeConflicts = 0;
        for (const scanner of runtime.allDefinitionScanners()) {
            const lookup = keywordSchema.lookupKeywordSchema(scanner.keyword, schema);
            if (!lookup || lookup.activeOptions.length > 0) continue;
            const standard = (scanner.formatContracts || []).find(contract =>
                contract.format === 'standard' && contract.mode === 'fixed');
            if (!standard) continue;
            const cardIndex = scanner.physicalSelector?.dataRecordOrdinal + 1;
            const field = keywordSchema.getRenderedCardsForLookup(lookup)
                [cardIndex - 1]?.find(candidate =>
                    candidate.n === scanner.definitionField &&
                    candidate.p === standard.position && candidate.w === standard.width);
            if (!field || (field.t === 'real' ? 'float' : field.t) === scanner.fieldType) continue;
            const retained = getFieldReferenceInfo({ keyword: scanner.keyword, cardIndex, field });
            if (!retained) continue;
            if (/^EOS_(?:02[2-9]|030|042)$/.test(scanner.keyword)) aliasRows.push([scanner.keyword, scanner.definitionField, scanner.fieldType, cardIndex, field.n, field.t, field.p, field.w].join('|'));
            crossTypeConflicts++;
            assert.equal(retained.relation.kind, 'entity-reference', scanner.keyword);
            assert.equal(getActionableFieldReferenceInfo({
                keyword: scanner.keyword, cardIndex, field,
            }), null, scanner.keyword);
        }
        assert.equal(crossTypeConflicts, 32);
        assert.deepEqual(aliasRows, numberedAliasContract.definitions);
    });

    it('partitions every cross-type projection without treating type drift as an option', function () {
        const aliasRows = [];

        this.timeout(10_000);
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const visited = new Set();
        const pairs = new Map();
        const dispositions = new Map();
        const dispositionPairs = new Map();
        const retainedNonactionable = [];
        const retainedReasons = new Map();
        const noProductInfo = [];
        let actionable = 0;
        for (const record of runtime.allReferenceRecords()) {
            const source = record.field;
            const lookup = keywordSchema.lookupKeywordSchema(source.keyword, schema);
            if (!lookup) continue;
            const field = keywordSchema.getRenderedCardsForLookup(lookup)
                [source.cardIndex - 1]?.[source.fieldIndex];
            const runtimeType = source.fieldType === 'real' ? 'float' : source.fieldType;
            const schemaType = field?.t === 'real' ? 'float' : field?.t;
            if (!field || field.n !== source.fieldName || runtimeType === schemaType) continue;
            const coordinate = [source.keyword, source.cardIndex, source.fieldIndex,
                source.fieldName, source.fieldType, schemaType,
                source.position, source.width].join('|');
            if (visited.has(coordinate)) continue;
            visited.add(coordinate);
            assert.deepEqual(lookup.activeOptions, [], coordinate);
            const info = getActionableFieldReferenceInfo({
                keyword: source.keyword, cardIndex: source.cardIndex, field,
            });
            const pair = `${runtimeType}->${schemaType}`;
            pairs.set(pair, (pairs.get(pair) || 0) + 1);
            const standardDefinition = runtime.definitionScannersForKeyword(source.keyword)
                .some(scanner => {
                    const standard = (scanner.formatContracts || []).find(contract =>
                        contract.format === 'standard' && contract.mode === 'fixed');
                    return scanner.permissions?.scan === true &&
                        scanner.physicalSelector?.dataRecordOrdinal === source.cardIndex - 1 &&
                        scanner.definitionField === field.n &&
                        standard?.position === field.p && standard?.width === field.w;
                });
            const retained = getFieldReferenceInfo({
                keyword: source.keyword, cardIndex: source.cardIndex, field,
            });
            const disposition = info ? 'actionable-manual-semantic'
                : standardDefinition ? 'definition-priority'
                    : retained ? 'retained-nonactionable' : 'no-product-info';
            if (aliasKeywords.has(source.keyword)) aliasRows.push({ coordinate, disposition, pair });
            dispositions.set(disposition, (dispositions.get(disposition) || 0) + 1);
            const dispositionPair = `${disposition}|${pair}`;
            dispositionPairs.set(dispositionPair,
                (dispositionPairs.get(dispositionPair) || 0) + 1);
            if (!info) {
                if (disposition === 'retained-nonactionable') {
                    retainedNonactionable.push(source.keyword);
                    const reason = field.di === 'self' ? 'self-identity'
                        : retained.definitionRegistry?.approved !== true
                            ? 'unapproved' : 'other';
                    retainedReasons.set(reason, (retainedReasons.get(reason) || 0) + 1);
                }
                if (disposition === 'no-product-info') noProductInfo.push(source.keyword);
                continue;
            }
            actionable++;
            assert.equal(info.definitionRegistry.selectorSource, 'manual-semantic', coordinate);
            assert.ok(manualRulesForField(source.keyword, source.cardIndex, field).some(rule =>
                rule.ruleId === info.ruleId && rule.selector.fieldName === field.n &&
                (rule.selector.fieldType === 'real' ? 'float' : rule.selector.fieldType) === schemaType &&
                rule.selector.position === field.p && rule.selector.width === field.w
            ), coordinate);
        }
        assert.equal(visited.size, 385);
        assert.equal(actionable, 50);
        assert.deepEqual(Object.fromEntries(pairs), {
            "string->integer": 339,
            "float->integer": 38,
            "integer->float": 8
        });
        assert.deepEqual(Object.fromEntries(dispositions), {
            "definition-priority": 323,
            "actionable-manual-semantic": 50,
            "retained-nonactionable": 10,
            "no-product-info": 2
        });
        assert.deepEqual(Object.fromEntries(dispositionPairs), {
            "definition-priority|string->integer": 323,
            "actionable-manual-semantic|float->integer": 36,
            "retained-nonactionable|string->integer": 10,
            "actionable-manual-semantic|string->integer": 6,
            "no-product-info|float->integer": 2,
            "actionable-manual-semantic|integer->float": 8
        });
        assert.deepEqual(retainedNonactionable.sort(), [
            '*MAT_ADD_AIRBAG_POROSITY_LEAKAGE',
            '*MAT_ADD_BASIC_INCREMENTAL_FAILURE',
            '*MAT_ADD_DAMAGE_DIEM',
            '*MAT_ADD_DAMAGE_GISSMO',
            '*MAT_ADD_EROSION',
            '*MAT_ADD_FATIGUE',
            '*MAT_ADD_INELASTICITY',
            '*MAT_ADD_PERMEABILITY',
            '*MAT_ADD_PORE_AIR',
            '*MAT_ADD_PROPERTY_DEPENDENCE',
        ]);
        assert.deepEqual(Object.fromEntries(retainedReasons), {
            'self-identity': 9,
            unapproved: 1,
        });
        assert.deepEqual(noProductInfo, [
            "*MAT_BILKHU",
            "*MAT_BILKHU"
        ]);
        assert.deepEqual(aliasRows, numberedAliasContract.typeDrift);
    });
};
