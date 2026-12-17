'use strict';

const {
    assert,
    numberedAliasContract,
    aliasKeywords,
    keywordSchema,
    componentJointDidOverlay,
    getActionableFieldReferenceInfo,
    getFieldReferenceInfo,
    getRegistryApprovedFieldReferenceInfo,
    isCoherentReferenceTargetNamespace,
    parseFieldReferenceValue
} = require('./classificationFixtures');

module.exports = function registerAliases() {
    it('separates corrected COMPONENT joint schemas from manual option-only spellings', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        for (const keyword of componentJointDidOverlay.requiredSchemaKeywords) {
            const lookup = keywordSchema.lookupKeywordSchema(keyword, schema);
            assert.ok(lookup, keyword);
            assert.deepEqual(lookup.activeOptions, [], keyword);
            const field = keywordSchema.getRenderedCardsForLookup(lookup)[0][0];
            assert.deepEqual({ n: field.n, p: field.p, w: field.w, t: field.t }, {
                n: 'DID', p: 0, w: 10, t: 'real',
            }, keyword);
            assert.equal(getFieldReferenceInfo({ keyword, cardIndex: 1, field }), null, keyword);
            assert.equal(getActionableFieldReferenceInfo({
                keyword, cardIndex: 1, field,
            }), null, keyword);
        }
        for (const keyword of componentJointDidOverlay.manualOptionKeywordsWithoutUpstreamSchema) {
            assert.equal(keywordSchema.lookupKeywordSchema(keyword, schema), null, keyword);
        }
        for (const contract of componentJointDidOverlay
            .lsprepostOnlySchemaKeywordsWithoutManualOptionEvidence) {
            const lookup = keywordSchema.lookupKeywordSchema(contract.keyword, schema);
            assert.ok(lookup, contract.keyword);
            const cards = keywordSchema.getRenderedCardsForLookup(lookup);
            assert.equal(cards.length, contract.cards);
            assert.equal(cards.flat().length, contract.fields);
            assert.deepEqual({
                n: cards[0][0].n, p: cards[0][0].p,
                w: cards[0][0].w, t: cards[0][0].t,
            }, { n: 'DID', p: 0, w: 10, t: 'integer' });
            assert.equal(getFieldReferenceInfo({
                keyword: contract.keyword, cardIndex: 1, field: cards[0][0],
            }), null);
        }
    });

    it('keeps direct self-identity prose conflicts out of the reference product path', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        for (const [keyword, fieldName] of [
            ['DEFINE_CURVE_BOX_ADAPTIVITY', 'ID'],
            ['SET_NODE_ADD', 'SID'],
            ['SET_SOLID_ADD', 'SID'],
        ]) {
            const lookup = keywordSchema.lookupKeywordSchema(keyword, schema);
            const field = keywordSchema.getRenderedCards(lookup.entry, lookup.activeOptions)[0][0];
            const retained = getFieldReferenceInfo({ keyword, cardIndex: 1, field });
            assert.equal(field.n, fieldName);
            assert.equal(field.di, 'self');
            assert.equal(retained.definitionRegistry.approved, true);
            assert.equal(getActionableFieldReferenceInfo({ keyword, cardIndex: 1, field }), null);
        }
    });

    it('locks each spelling alias to one exact runtime relation and manual evidence identity', () => {
        const aliases = require("../../../keywords/authoring/engineering/keywordSpellingAliases.json").aliases;
        const catalog = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();

        for (const item of aliases) {
            const records = catalog.referenceRecordsForKeyword(item.manualKeyword);
            const record = records.find(candidate =>
                candidate.authoringRelationId === item.authoringRelationId);
            assert.ok(record, item.manualKeyword);
            assert.equal(record.operationalProjection.ambiguous, false);
            assert.equal(record.operationalProjection.candidateCount, 1);
            assert.equal(record.operationalProjection.physicalTableId, item.physicalTableId);
            assert.equal(record.field.cardIndex, item.cardIndex);
            assert.equal(record.field.cardFieldCount, item.card.length);
            assert.deepEqual(
                [record.field.fieldName, record.field.fieldType,
                    record.field.position, record.field.width],
                [item.card[record.field.fieldIndex].name,
                    item.card[record.field.fieldIndex].type,
                    item.card[record.field.fieldIndex].position,
                    item.card[record.field.fieldIndex].width],
            );
            assert.ok(record.evidence.some(evidence =>
                evidence.evidenceId === item.evidenceId &&
                evidence.page === item.manualPage &&
                evidence.quoteSha256 === item.quoteSha256), item.manualKeyword);
        }
    });

    it('locks the corrected IGA card to its exact runtime and rendered PDF evidence', () => {
        const correction = require("../../../keywords/authoring/engineering/keywordLayoutCorrections.json").corrections[0];
        const catalog = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const record = catalog.referenceRecordsForKeyword(correction.keyword).find(candidate =>
            candidate.authoringRelationId === correction.runtimeRelation.authoringRelationId);

        assert.ok(record);
        assert.equal(record.operationalProjection.physicalTableId,
            correction.runtimeRelation.physicalTableId);
        assert.ok(record.evidence.some(evidence =>
            evidence.evidenceId === correction.runtimeRelation.evidenceId &&
            evidence.quoteSha256 === correction.runtimeRelation.quoteSha256));
        assert.equal(correction.pdfEvidence.physicalPage, 2967);
        assert.equal(correction.pdfEvidence.toolVersion, '24.03.0');
        assert.match(correction.pdfEvidence.pdfSha256, /^[0-9a-f]{64}$/);
        assert.match(correction.pdfEvidence.textSha256, /^[0-9a-f]{64}$/);
        assert.match(correction.pdfEvidence.renderSha256, /^[0-9a-f]{64}$/);
    });

    it('has no remaining approved projection without a realizable numeric reference value', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const cases = [
            ['MAT_SHAPE_MEMORY', 2, 'SIG_ASS'],
            ['MAT_SHAPE_MEMORY', 2, 'SIG_ASF'],
            ['MAT_SHAPE_MEMORY', 2, 'SIG_SAS'],
            ['MAT_SHAPE_MEMORY', 2, 'SIG_SAF'],
            ['CONSTRAINED_LAGRANGE_IN_SOLID', 4, 'LCIDPOR'],
            ['CONSTRAINED_LAGRANGE_IN_SOLID', 6, 'A1'],
        ];
        for (const [keyword, cardIndex, fieldName] of cases) {
            const lookup = keywordSchema.lookupKeywordSchema(keyword, schema);
            const field = keywordSchema.getRenderedCards(
                lookup.entry, lookup.activeOptions,
            )[cardIndex - 1].find(candidate => candidate.n === fieldName);
            const retained = getActionableFieldReferenceInfo({ keyword, cardIndex, field });
            assert.equal(retained.definitionRegistry.approved, true, `${keyword}/${fieldName}`);
            assert.ok([-100, -1, 1, 100].some(value =>
                parseFieldReferenceValue(String(value), retained) !== null), `${keyword}/${fieldName}`);
        }
    });

    it('closes every unique runtime coordinate through geometry and approval gates', function () {
        this.timeout(10_000);
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const catalog = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const visited = new Set();
        let matchingGeometry = 0;
        let actionable = 0;
        for (const record of catalog.allReferenceRecords()) {
            const coordinate = [record.field.keyword, record.field.cardIndex,
                record.field.fieldIndex, record.field.fieldName, record.field.fieldType,
                record.field.position, record.field.width].join('|');
            if (visited.has(coordinate)) continue;
            visited.add(coordinate);
            const lookup = keywordSchema.lookupKeywordSchema(record.field.keyword, schema);
            const field = lookup && keywordSchema.getRenderedCardsForLookup(lookup)
                [record.field.cardIndex - 1]?.[record.field.fieldIndex];
            if (!field || field.n !== record.field.fieldName ||
                field.t !== record.field.fieldType || field.p !== record.field.position ||
                field.w !== record.field.width) continue;
            matchingGeometry++;
            const info = getActionableFieldReferenceInfo({
                keyword: record.field.keyword,
                cardIndex: record.field.cardIndex,
                field,
            });
            if (!info) continue;
            actionable++;
            assert.equal(info.definitionRegistry.approved, true, coordinate);
            assert.equal(info.definitionRegistry.operationalProjection.ambiguous, false, coordinate);
            assert.equal(isCoherentReferenceTargetNamespace(info), true, coordinate);
            assert.deepEqual(getRegistryApprovedFieldReferenceInfo({
                keyword: record.field.keyword,
                cardIndex: record.field.cardIndex,
                field,
            }), info, coordinate);
        }
        assert.equal(visited.size, 8879);
        assert.equal(matchingGeometry, 1781);
        assert.equal(actionable, 1160);
    });

    it('classifies every source projection with a deterministic blocker reason', function () {
        const aliasRows = [];

        this.timeout(20_000);
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const registry = require('../../../out/core/references/definitionRegistry')
            .getDefinitionRegistryCatalog();
        const normalizeType = type => type === 'real' ? 'float' : type;
        const visited = new Set();
        const missingKeywords = new Set();
        const reasons = new Map();
        let namespaceIncoherent = 0;
        let namespaceAmbiguousFirst = 0;
        const namespaceGroups = new Map();
        for (const record of runtime.allReferenceRecords()) {
            const source = record.field;
            const coordinate = [source.keyword, source.cardIndex, source.fieldIndex,
                source.fieldName, source.fieldType, source.position, source.width].join('|');
            if (visited.has(coordinate)) continue;
            visited.add(coordinate);
            const lookup = keywordSchema.lookupKeywordSchema(source.keyword, schema);
            let reason;
            if (!lookup) {
                reason = 'keyword-missing';
                missingKeywords.add(source.keyword);
            } else {
                const card = keywordSchema.getRenderedCardsForLookup(lookup)
                    [source.cardIndex - 1];
                const field = card?.[source.fieldIndex];
                if (!card) reason = 'card-missing';
                else if (!field) reason = 'slot-missing';
                else if (field.n !== source.fieldName) reason = 'field-name-mismatch';
                else if (normalizeType(field.t) !== normalizeType(source.fieldType)) {
                    reason = 'field-type-mismatch';
                    assert.deepEqual(lookup.activeOptions, [], coordinate);
                } else if (field.p !== source.position || field.w !== source.width) {
                    reason = 'field-geometry-mismatch';
                    assert.deepEqual(lookup.activeOptions, [], coordinate);
                } else {
                    const options = {
                        keyword: source.keyword, cardIndex: source.cardIndex, field,
                    };
                    const info = getFieldReferenceInfo(options);
                    if (info && !isCoherentReferenceTargetNamespace(info)) {
                        namespaceIncoherent++;
                        assert.deepEqual(lookup.activeOptions, [], coordinate);
                        if (info.definitionRegistry.operationalProjection?.ambiguous === true) {
                            namespaceAmbiguousFirst++;
                        } else {
                            const signature = JSON.stringify([
                                info.relation.kind,
                                info.relation.branches?.length || 0,
                                info.targetKinds,
                                info.targetDefinitions.map(keyword => [
                                    keyword,
                                    registry.definitionDescriptorForKeyword(keyword)?.targetKind || null,
                                ]),
                            ]);
                            namespaceGroups.set(signature, (namespaceGroups.get(signature) || 0) + 1);
                        }
                    }
                    if (getActionableFieldReferenceInfo(options)) reason = 'actionable-exact';
                    else if (!info) reason = 'no-reference-info';
                    else if (info.definitionRegistry?.approved !== true) reason = 'unapproved';
                    else if (info.definitionRegistry.operationalProjection?.ambiguous === true) {
                        reason = 'ambiguous';
                    } else if (!isCoherentReferenceTargetNamespace(info)) {
                        reason = 'namespace-incoherent';
                    } else if (field.di === 'self') reason = 'self-identity';
                    else {
                        const exactDefinition = registry.fieldRelations(
                            source.keyword, source.cardIndex, field,
                        ).some(item => item.kind === 'entity-definition');
                        const scannerDefinition = runtime.definitionScannersForKeyword(source.keyword)
                            .filter(item => item.permissions?.scan === true)
                            .some(item => {
                                const standard = (item.formatContracts || []).find(contract =>
                                    contract.format === 'standard' && contract.mode === 'fixed');
                                return item.physicalSelector?.dataRecordOrdinal === source.cardIndex - 1 &&
                                    item.definitionField === field.n && standard?.position === field.p &&
                                    standard?.width === field.w;
                            });
                        reason = exactDefinition || scannerDefinition
                            ? 'definition-collision' : 'predicate-or-manual-gate';
                    }
                }
            }
            if (aliasKeywords.has(source.keyword)) aliasRows.push({ coordinate, reason });
            reasons.set(reason, (reasons.get(reason) || 0) + 1);
        }
        assert.equal(visited.size, 8879);
        assert.equal(missingKeywords.size, 597);
        assert.deepEqual(Object.fromEntries(reasons), {
            "actionable-exact": 1277,
            "field-name-mismatch": 2691,
            "slot-missing": 815,
            "namespace-incoherent": 56,
            "keyword-missing": 2781,
            "card-missing": 189,
            "no-reference-info": 203,
            "ambiguous": 376,
            "field-type-mismatch": 385,
            "self-identity": 50,
            "field-geometry-mismatch": 53,
            "definition-collision": 2,
            "unapproved": 1
        });
        // Exact native definition selectors close 39 formerly incoherent ambiguous projections.
        assert.equal(namespaceIncoherent, 57);
        assert.equal(namespaceAmbiguousFirst, 1);
        assert.deepEqual(Object.fromEntries(namespaceGroups), {
            '["entity-reference",0,["set"],[["PART","part"],["SET_NODE_OPTION",null],["SET_PART","part-set"]]]': 20,
            '["entity-reference",0,["node","part","segment-set"],[["IGA_EDGE_UVW",null],["IGA_FACE_UVW",null],["IGA_FACE_XYZ",null],["IGA_POINT_UVW",null],["NODE",null],["PART","part"],["SET_IGA_EDGE_UVW","set"],["SET_IGA_FACE_UVW","set"],["SET_IGA_FACE_XYZ","set"],["SET_IGA_POINT_UVW","set"],["SET_NODE",null],["SET_SEGMENT",null]]]': 10,
            '["entity-reference",0,["multi-set"],[["SET_MULTI",null]]]': 8,
            '["entity-reference",0,["element-set"],[["SET_BEAM","set"],["SET_SHELL",null],["SET_SOLID",null],["SET_TSHELL",null]]]': 4,
            '["entity-reference",0,["part"],[["PART","part"],["SECTION_SOLID","section"]]]': 2,
            '["entity-reference",0,["part-set"],[["PART","part"],["SET_PART","part-set"]]]': 2,
            '["entity-reference",0,["element-set","node-set","part-set","segment-set"],[["PART","part"],["SET_NODE_OPTION",null],["SET_PART","part-set"],["SET_SEGMENT",null]]]': 2,
            '["entity-reference",0,["node","set"],[["NODE",null],["SET_NODE",null]]]': 2,
            '["value-branch",2,["set"],[["SET_MULTI",null]]]': 1,
            '["entity-reference",0,["set"],[["SET_NODE",null],["SET_SEGMENT",null]]]': 1,
            '["entity-reference",0,["element-set"],[["SECTION_ALE1D","section"],["SET_BEAM","set"]]]': 1,
            '["entity-reference",0,["part"],[["PART","part"],["SET_PART","part-set"]]]': 1,
            '["entity-reference",0,["part"],[["MAT_020",null],["PART","part"]]]': 1,
            '["entity-reference",0,["part"],[["MAT_020",null],["MAT_RIGID","material"],["PART","part"]]]': 1,
        });
        assert.deepEqual(aliasRows, numberedAliasContract.blockers);
    });
};
