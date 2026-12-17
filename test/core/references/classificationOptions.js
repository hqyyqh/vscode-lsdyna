'use strict';

const {
    assert,
    numberedAliasContract,
    aliasKeywords,
    keywordSchema,
    buildRuntimeTableLayoutIndex,
    getActionableFieldReferenceInfo,
    getFieldReferenceInfo
} = require('./classificationFixtures');

module.exports = function registerOptions() {
    it('separates option-card shifts from independent field-name drift without stale identity merges', function () {
        const aliasRows = [];

        this.timeout(20_000);
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const records = runtime.allReferenceRecords();
        const byCoordinate = new Map();
        const coordinateFor = source => [source.keyword, source.cardIndex, source.fieldIndex,
            source.fieldName, source.fieldType, source.position, source.width].join('|');
        for (const record of records) {
            const coordinate = coordinateFor(record.field);
            if (!byCoordinate.has(coordinate)) byCoordinate.set(coordinate, []);
            byCoordinate.get(coordinate).push(record);
        }

        const normalizeType = type => type === 'real' ? 'float' : type;
        const sourceMatches = (field, source) => field?.n === source.fieldName &&
            normalizeType(field.t) === normalizeType(source.fieldType) &&
            field.p === source.position && field.w === source.width;
        const visited = new Set();
        const categories = new Map();
        const mappedCategories = new Map();
        const optionSignatures = new Map();
        const unmappedOptionCaused = [];
        const mappedByKeyword = new Map();
        const sameRelationActionable = [];
        for (const record of records) {
            const source = record.field;
            const coordinate = coordinateFor(source);
            if (visited.has(coordinate)) continue;
            visited.add(coordinate);
            const lookup = keywordSchema.lookupKeywordSchema(source.keyword, schema);
            if (!lookup) continue;
            const product = keywordSchema.getRenderedCardsForLookup(lookup)
                [source.cardIndex - 1]?.[source.fieldIndex];
            if (!product || product.n === source.fieldName) continue;
            const selected = keywordSchema.getRenderedCards(lookup.entry, lookup.activeOptions)
                [source.cardIndex - 1]?.[source.fieldIndex];
            const base = keywordSchema.getRenderedCards(lookup.entry, [])
                [source.cardIndex - 1]?.[source.fieldIndex];
            const category = lookup.activeOptions.length === 0
                ? selected?.n === product.n ? 'no-active-option' : 'verified-prefix-layout'
                : sourceMatches(base, source) && !sourceMatches(selected, source)
                    ? 'active-option-caused'
                    : selected?.n !== product.n ? 'verified-prefix-layout-with-option'
                        : 'mismatch-independent-of-option';
            if (aliasKeywords.has(source.keyword)) aliasRows.push({ coordinate, category });
            categories.set(category, (categories.get(category) || 0) + 1);
            const optionSignature = JSON.stringify(lookup.activeOptions);
            optionSignatures.set(optionSignature,
                (optionSignatures.get(optionSignature) || 0) + 1);
            const actionableAtRenderedCoordinate = getActionableFieldReferenceInfo({
                keyword: source.keyword,
                cardIndex: source.cardIndex,
                field: product,
            });
            if (actionableAtRenderedCoordinate) {
                const sourceRelationIds = new Set(byCoordinate.get(coordinate).map(candidate =>
                    candidate.authoringRelationId));
                if (sourceRelationIds.has(
                    actionableAtRenderedCoordinate.definitionRegistry.authoringRelationId,
                )) {
                    const selectorSource = actionableAtRenderedCoordinate
                        .definitionRegistry.selectorSource;
                    assert.equal(selectorSource, 'manual-semantic', coordinate);
                    sameRelationActionable.push(coordinate);
                }
            }

            if (!mappedByKeyword.has(source.keyword)) {
                mappedByKeyword.set(source.keyword,
                    buildRuntimeTableLayoutIndex(source.keyword, runtime));
            }
            const mappedRelationIds = new Set(
                [...mappedByKeyword.get(source.keyword).values()].flat()
                    .map(candidate => candidate.authoringRelationId),
            );
            const mapped = byCoordinate.get(coordinate).some(candidate =>
                mappedRelationIds.has(candidate.authoringRelationId));
            if (mapped) {
                mappedCategories.set(category, (mappedCategories.get(category) || 0) + 1);
            } else if (category === 'active-option-caused') {
                unmappedOptionCaused.push(coordinate);
                assert.ok(byCoordinate.get(coordinate).every(candidate =>
                    candidate.operationalProjection?.ambiguous === true), coordinate);
            }
        }
        assert.deepEqual(Object.fromEntries(categories), {
            "no-active-option": 2604,
            "mismatch-independent-of-option": 59,
            "active-option-caused": 28,
        });
        assert.deepEqual(Object.fromEntries(optionSignatures), {
            "[]": 2604,
            "[\"ID\"]": 69,
            "[\"TITLE\"]": 18
        });
        assert.deepEqual(Object.fromEntries(mappedCategories), {
            "no-active-option": 1111,
            "active-option-caused": 26,
            "mismatch-independent-of-option": 13
        });
        assert.deepEqual(unmappedOptionCaused.sort(), [
            '*DATABASE_CROSS_SECTION_PLANE_ID|1|0|PSID|integer|0|10',
            '*DATABASE_CROSS_SECTION_SET_ID|1|0|NSID|integer|0|10',
        ]);
        assert.deepEqual(sameRelationActionable.sort(), [
            '*DEFINE_STAGED_CONSTRUCTION_PART|1|0|PID/PSID|integer|0|10',
            '*INITIAL_PWP_DEPTH|1|0|PID/PSID|integer|0|10',
            '*LOAD_REMOVE_PART|1|0|PID/PSID|integer|0|10',
            '*LOAD_STIFFEN_PART|1|0|PID/PSID|integer|0|10',
        ]);

        const physicalStatuses = new Map();
        for (const record of records) {
            const source = record.field;
            const physicalFieldId = record.operationalProjection?.physicalFieldId;
            if (!physicalFieldId) continue;
            const lookup = keywordSchema.lookupKeywordSchema(source.keyword, schema);
            const field = lookup && keywordSchema.getRenderedCardsForLookup(lookup)
                [source.cardIndex - 1]?.[source.fieldIndex];
            if (!field) continue;
            const status = field.n === source.fieldName ? 'exact' : 'field-name-mismatch';
            const key = JSON.stringify([source.keyword, physicalFieldId]);
            if (!physicalStatuses.has(key)) physicalStatuses.set(key, new Set());
            physicalStatuses.get(key).add(status);
        }
        assert.equal(physicalStatuses.size, 9078);
        assert.equal([...physicalStatuses.values()].filter(statuses =>
            statuses.has('exact') && statuses.has('field-name-mismatch')).length, 0);
        assert.deepEqual(aliasRows, numberedAliasContract.nameDrift);
    });

    it('separates option-caused card and slot shifts from independent table drift', function () {
        const aliasRows = [];

        this.timeout(20_000);
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const normalizeType = type => type === 'real' ? 'float' : type;
        const sourceMatches = (field, source) => field?.n === source.fieldName &&
            normalizeType(field.t) === normalizeType(source.fieldType) &&
            field.p === source.position && field.w === source.width;
        const coordinateFor = source => [source.keyword, source.cardIndex, source.fieldIndex,
            source.fieldName, source.fieldType, source.position, source.width].join('|');
        const records = runtime.allReferenceRecords();
        const byCoordinate = new Map();
        for (const record of records) {
            const coordinate = coordinateFor(record.field);
            if (!byCoordinate.has(coordinate)) byCoordinate.set(coordinate, []);
            byCoordinate.get(coordinate).push(record);
        }

        const visited = new Set();
        const categories = new Map();
        const optionSignatures = new Map();
        const mappedCategories = new Map();
        const uniqueSignatureCategories = new Map();
        const inactiveOptionCoordinates = [];
        const unmappedOptionCaused = [];
        const uniqueUnmapped = [];
        const directSourceExcluded = [];
        const mappedByKeyword = new Map();
        for (const record of records) {
            const source = record.field;
            const coordinate = coordinateFor(source);
            if (visited.has(coordinate)) continue;
            visited.add(coordinate);
            const lookup = keywordSchema.lookupKeywordSchema(source.keyword, schema);
            if (!lookup) continue;
            const productCards = keywordSchema.getRenderedCardsForLookup(lookup);
            const productCard = productCards[source.cardIndex - 1];
            if (productCard?.[source.fieldIndex]) continue;
            const baseCards = keywordSchema.getRenderedCards(lookup.entry, []);
            const selectedCards = keywordSchema.getRenderedCards(
                lookup.entry, lookup.activeOptions,
            );
            const base = baseCards[source.cardIndex - 1]?.[source.fieldIndex];
            const selected = selectedCards[source.cardIndex - 1]?.[source.fieldIndex];
            const reason = productCard ? 'slot-missing' : 'card-missing';
            const selectedState = !selectedCards[source.cardIndex - 1]
                ? 'card-missing' : !selected ? 'slot-missing' : 'present';
            const category = lookup.activeOptions.length === 0
                ? 'no-active-option'
                : sourceMatches(base, source) && !sourceMatches(selected, source)
                    ? 'active-option-caused'
                    : selectedState !== reason ? 'verified-prefix-layout-with-option'
                        : 'missing-independent-of-option';
            const bucket = `${reason}:${category}`;
            if (aliasKeywords.has(source.keyword)) aliasRows.push({ coordinate, bucket });
            categories.set(bucket, (categories.get(bucket) || 0) + 1);
            const optionSignature = JSON.stringify(lookup.activeOptions);
            optionSignatures.set(optionSignature,
                (optionSignatures.get(optionSignature) || 0) + 1);

            const matches = [];
            for (let cardOffset = 0; cardOffset < productCards.length; cardOffset++) {
                for (let fieldIndex = 0;
                    fieldIndex < productCards[cardOffset].length; fieldIndex++) {
                    if (sourceMatches(productCards[cardOffset][fieldIndex], source)) {
                        matches.push([cardOffset + 1, fieldIndex]);
                    }
                }
            }
            if (matches.length === 1) {
                uniqueSignatureCategories.set(bucket,
                    (uniqueSignatureCategories.get(bucket) || 0) + 1);
            }
            const inactive = (lookup.entry.o || []).filter(option =>
                !lookup.activeOptions.includes(String(option.n).toUpperCase()) &&
                (option.c || []).flat().some(field => sourceMatches(field, source)));
            if (inactive.length > 0) inactiveOptionCoordinates.push(coordinate);

            if (!mappedByKeyword.has(source.keyword)) {
                mappedByKeyword.set(source.keyword,
                    buildRuntimeTableLayoutIndex(source.keyword, runtime));
            }
            const mappedIds = new Set([...mappedByKeyword.get(source.keyword).values()].flat()
                .flatMap(candidate => [candidate.authoringRelationId,
                    ...(candidate.operationalProjection?.representationAuthoringRelationIds || []),
                    candidate.operationalProjection?.selectedAuthoringRelationId]));
            const excludedIds = new Set([...mappedByKeyword.get(source.keyword).values()].flat()
                .flatMap(candidate =>
                    candidate.operationalProjection?.excludedAuthoringRelationIds || []));
            const mapped = byCoordinate.get(coordinate).some(candidate =>
                mappedIds.has(candidate.authoringRelationId));
            if (mapped) {
                mappedCategories.set(bucket, (mappedCategories.get(bucket) || 0) + 1);
            } else if (byCoordinate.get(coordinate).every(candidate =>
                excludedIds.has(candidate.authoringRelationId))) {
                directSourceExcluded.push({
                    coordinate, records: byCoordinate.get(coordinate),
                });
            } else {
                if (category === 'active-option-caused') unmappedOptionCaused.push(coordinate);
                if (matches.length === 1) uniqueUnmapped.push({
                    coordinate, records: byCoordinate.get(coordinate),
                });
            }
        }

        assert.deepEqual(Object.fromEntries(categories), {
            "slot-missing:no-active-option": 725,
            "slot-missing:active-option-caused": 17,
            "card-missing:no-active-option": 189,
            "slot-missing:missing-independent-of-option": 73
        });
        assert.deepEqual(Object.fromEntries(optionSignatures), {
            "[]": 914,
            "[\"ID\"]": 34,
            "[\"TITLE\"]": 56
        });
        assert.deepEqual(Object.fromEntries(mappedCategories), {
            "slot-missing:no-active-option": 266,
            "slot-missing:active-option-caused": 17,
            "slot-missing:missing-independent-of-option": 32,
            "card-missing:no-active-option": 12
        });
        assert.deepEqual(Object.fromEntries(uniqueSignatureCategories), {
            "slot-missing:no-active-option": 259,
            "slot-missing:active-option-caused": 17,
            "slot-missing:missing-independent-of-option": 32,
            "card-missing:no-active-option": 20
        });
        assert.deepEqual(inactiveOptionCoordinates, []);
        assert.deepEqual(unmappedOptionCaused, []);

        assert.deepEqual(uniqueUnmapped, []);
        assert.equal(directSourceExcluded.length, 25);
        assert.deepEqual(Object.fromEntries([...directSourceExcluded.reduce((counts, item) => {
            const keyword = item.coordinate.split('|')[0];
            counts.set(keyword, (counts.get(keyword) || 0) + 1);
            return counts;
        }, new Map()).entries()].sort()), {
            '*CHANGE_VELOCITY': 4,
            '*DEFORMABLE_TO_RIGID': 10,
            '*FATIGUE': 11,
        });
        const previouslyUnresolved = new Set(directSourceExcluded.map(item => item.coordinate));
        for (const coordinate of [
            '*DEFORMABLE_TO_RIGID|16|0|PID|integer|0|10',
            '*DEFORMABLE_TO_RIGID|5|0|PID|integer|0|10',
            '*DEFORMABLE_TO_RIGID|8|0|PID|integer|0|10',
            '*DEFORMABLE_TO_RIGID|9|0|PID|integer|0|10',
            '*FATIGUE|16|0|PID|integer|0|10',
            '*FATIGUE|5|0|PID|integer|0|10',
            '*FATIGUE|8|0|PID|integer|0|10',
            '*FATIGUE|9|0|PID|integer|0|10',
        ]) assert.ok(previouslyUnresolved.has(coordinate), coordinate);
        for (const item of directSourceExcluded) {
            assert.ok(item.records.length > 0, item.coordinate);
            for (const record of item.records) {
                assert.equal(record.operationalProjection.ambiguous, true, item.coordinate);
                assert.equal(record.operationalProjection.strategy, 'global-field-name',
                    item.coordinate);
                if (item.coordinate.startsWith('*DEFORMABLE_TO_RIGID')) {
                    assert.equal(record.operationalProjection.candidateCount, 193);
                    assert.deepEqual(record.relation, {
                        kind: 'entity-reference',
                        targetKeywords: ['*PART'],
                        targetKinds: ['part'],
                    });
                    assert.equal(record.evidence[0].page, 2620);
                } else if (item.coordinate.startsWith('*FATIGUE')) {
                    assert.equal(record.operationalProjection.candidateCount, 193);
                    assert.deepEqual(record.relation, {
                        kind: 'entity-reference',
                        targetKinds: ['part-set'],
                    });
                    assert.equal(record.evidence[0].page, 2778);
                } else {
                    assert.equal(record.operationalProjection.candidateCount, 45);
                    assert.deepEqual(record.relation, {
                        kind: 'entity-reference',
                        targetKinds: ['set'],
                    });
                    assert.equal(record.evidence[0].page, 4032);
                }
            }
        }
        const deformable = keywordSchema.lookupKeywordSchema(
            '*DEFORMABLE_TO_RIGID', schema,
        );
        assert.deepEqual(deformable.entry.c[0].find(field => field.n === 'PTYPE').e,
            ['PART', 'PSET']);
        const fatigue = keywordSchema.lookupKeywordSchema('*FATIGUE', schema);
        assert.deepEqual(fatigue.entry.c[0].find(field => field.n === 'PTYPE').e,
            ['0', '1', '2', '3', '4', '5']);
        assert.deepEqual(aliasRows, numberedAliasContract.missingSlots);
    });

    it('keeps the only same-rule exact/name mixed coordinates grouped and ambiguous', function () {
        this.timeout(10_000);
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const groups = new Map();
        for (const record of runtime.allReferenceRecords()) {
            const source = record.field;
            const key = JSON.stringify([
                source.keyword, source.cardIndex, source.fieldIndex,
                source.position, source.width, record.sourceRuleId,
            ]);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(record);
        }
        const mixed = [];
        for (const [key, records] of groups) {
            const statuses = new Set(records.map(record => {
                const source = record.field;
                const lookup = keywordSchema.lookupKeywordSchema(source.keyword, schema);
                const field = lookup && keywordSchema.getRenderedCardsForLookup(lookup)
                    [source.cardIndex - 1]?.[source.fieldIndex];
                if (!field) return 'missing';
                return field.n === source.fieldName ? 'exact' : 'field-name-mismatch';
            }));
            if (statuses.has('exact') && statuses.has('field-name-mismatch')) {
                mixed.push({ key: JSON.parse(key), records });
            }
        }
        assert.deepEqual(mixed.map(item => item.key), [
            ['*RAIL_TRACK', 1, 3, 30, 10, 'rule:5c633032331507c3dac686d4'],
            ['*RAIL_TRACK', 1, 1, 10, 10, 'rule:eb296f92cb77142d99a36d47'],
        ]);
        assert.deepEqual(mixed.map(item => item.records.map(record =>
            record.field.fieldName)), [
            ['LCUR2', 'LCUR1'],
            ['BSETID1', 'BSETID2'],
        ]);
        for (const { records } of mixed) {
            assert.equal(new Set(records.map(record => record.manualRelationId)).size, 1);
            assert.equal(new Set(records.map(record => record.summary)).size, 1);
            assert.equal(new Set(records.map(record =>
                record.evidence[0]?.quoteSha256)).size, 1);
            assert.equal(new Set(records.map(record =>
                record.operationalProjection.physicalFieldId)).size, 2);
            assert.equal(new Set(records.map(record =>
                record.operationalProjection.physicalTableId)).size, 2);
            assert.ok(records.every(record =>
                record.operationalProjection.ambiguous === true &&
                record.operationalProjection.candidateCount === 2));
        }

        const lookup = keywordSchema.lookupKeywordSchema('*RAIL_TRACK', schema);
        const cards = keywordSchema.getRenderedCardsForLookup(lookup);
        assert.deepEqual(cards.map(card => card.map(field => field.n)), [
            ['ID', 'BSETID1', 'NORGN1', 'LCUR1', 'OSET1', 'SF1', 'GA1', 'IDIR'],
            ['UNUSED', 'BSETID2', 'NORGN2', 'LCUR2', 'OSET2', 'SF2', 'GA2'],
        ]);
        assert.deepEqual([...buildRuntimeTableLayoutIndex('*RAIL_TRACK', runtime).keys()]
            .map(key => JSON.parse(key)), [
            [2, 'LCUR2', 'integer', 30, 10],
            [2, 'BSETID2', 'integer', 10, 10],
        ]);
        for (const [cardOffset, fieldName] of [
            [0, 'BSETID1'], [0, 'LCUR1'], [1, 'BSETID2'], [1, 'LCUR2'],
        ]) {
            const field = cards[cardOffset].find(candidate => candidate.n === fieldName);
            const options = { keyword: '*RAIL_TRACK', cardIndex: cardOffset + 1, field };
            assert.equal(getFieldReferenceInfo(options)
                .definitionRegistry.operationalProjection.ambiguous, true, fieldName);
            assert.equal(getActionableFieldReferenceInfo(options), null, fieldName);
        }
    });

    it('classifies every remaining pure geometry mismatch as an option-free I8 schema card', function () {
        this.timeout(10_000); // Checks the complete reference catalog, rather than one interactive query.
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const catalog = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const visited = new Set();
        let mismatches = 0;
        let manualSemantic = 0;
        let representationMismatches = 0;
        const crossTypeRepresentation = [];
        for (const record of catalog.allReferenceRecords()) {
            const source = record.field;
            const coordinate = [source.keyword, source.cardIndex, source.fieldIndex,
                source.fieldName, source.fieldType, source.position, source.width].join('|');
            if (visited.has(coordinate)) continue;
            visited.add(coordinate);
            const lookup = keywordSchema.lookupKeywordSchema(source.keyword, schema);
            const field = lookup && keywordSchema.getRenderedCardsForLookup(lookup)
                [source.cardIndex - 1]?.[source.fieldIndex];
            const normalizedFieldType = field?.t === 'real' ? 'float' : field?.t;
            if (field && field.n === source.fieldName &&
                normalizedFieldType === source.fieldType &&
                (field.p !== source.position || field.w !== source.width)) {
                representationMismatches++;
                assert.deepEqual(lookup.activeOptions, [], coordinate);
                if (field.t !== source.fieldType) crossTypeRepresentation.push(coordinate);
            }
            if (!field || field.n !== source.fieldName || field.t !== source.fieldType ||
                field.p === source.position && field.w === source.width) continue;
            mismatches++;
            assert.deepEqual(lookup.activeOptions, [], coordinate);
            assert.equal(source.width, 10, coordinate);
            assert.equal(field.w, 8, coordinate);
            const info = getActionableFieldReferenceInfo({
                keyword: source.keyword, cardIndex: source.cardIndex, field,
            });
            if (info) {
                manualSemantic++;
                assert.equal(info.definitionRegistry.selectorSource, 'manual-semantic', coordinate);
            }
        }
        assert.equal(mismatches, 50);
        assert.equal(manualSemantic, 21);
        assert.equal(representationMismatches, 53);
        assert.deepEqual(crossTypeRepresentation.sort(), [
            '*PART_MOVE|1|1|XMOV|float|10|10',
            '*PART_MOVE|1|2|YMOV|float|20|10',
            '*PART_MOVE|1|3|ZMOV|float|30|10',
        ]);
    });
};
