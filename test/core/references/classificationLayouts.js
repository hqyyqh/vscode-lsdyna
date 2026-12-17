'use strict';

const {
    assert,
    keywordSchema,
    runtimeTableLayoutCorrections,
    buildRuntimeTableLayoutIndex,
    getActionableFieldReferenceInfo,
    getFieldReferenceInfo
} = require('./classificationFixtures');

module.exports = function registerLayouts() {
    it('maps only complete source-locked physical tables across card ordinal drift', () => {
        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const keyword = '*DUALCESE_BOUNDARY_PRESCRIBED_HYBRID_SEGMENT_SET';
        const records = runtime.referenceRecordsForKeyword(keyword);
        const mapped = buildRuntimeTableLayoutIndex(keyword, runtime);
        assert.equal(mapped.size, 10);
        assert.deepEqual([...mapped.keys()].map(key => JSON.parse(key))
            .sort((left, right) => left[0] - right[0] || left[3] - right[3]), [
            [2, 'LC_Z1', 'integer', 0, 10],
            [2, 'LC_RA', 'integer', 10, 10],
            [2, 'LC_U', 'integer', 20, 10],
            [2, 'LC_V', 'integer', 30, 10],
            [2, 'LC_W', 'integer', 40, 10],
            [2, 'LC_D1', 'integer', 50, 10],
            [2, 'LC_DA', 'integer', 60, 10],
            [2, 'LC_DB', 'integer', 70, 10],
            [3, 'LC_P', 'integer', 0, 10],
            [3, 'LC_T', 'integer', 10, 10],
        ]);
        assert.ok([...mapped.values()].flat().every(record => record.field.cardIndex === 1));

        const drifted = structuredClone(records);
        drifted.find(record => record.operationalProjection?.physicalTableId ===
            'global-manual-card-grid:71077a9cf097072caa044a9c').field.width += 1;
        assert.equal(buildRuntimeTableLayoutIndex(keyword, {
            referenceRecordsForKeyword: () => drifted,
        }).size, 8);

        const competing = [...structuredClone(records), ...structuredClone(records).map(record => ({
            ...record,
            operationalProjection: record.operationalProjection?.physicalTableId ===
                'global-manual-card-grid:71077a9cf097072caa044a9c'
                ? { ...record.operationalProjection,
                    physicalTableId: 'global-manual-card-grid:000000000000000000000000' }
                : record.operationalProjection,
        }))];
        assert.equal(buildRuntimeTableLayoutIndex(keyword, {
            referenceRecordsForKeyword: () => competing,
        }).size, 8);
    });

    it('maps an incomplete table only through one noncompeting physical field identity', () => {
        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const keyword = '*ALE_STRUCTURED_FSI';
        const records = runtime.referenceRecordsForKeyword(keyword);
        const targetKey = JSON.stringify([2, 'LSTRSID', 'integer', 0, 10]);
        const mapped = buildRuntimeTableLayoutIndex(keyword, runtime);
        assert.equal(mapped.get(targetKey).length, 1);
        assert.equal(mapped.get(targetKey)[0].operationalProjection.physicalFieldId,
            'global-manual-physical-field:d5e849b035e6010feffeb650');

        const drifted = structuredClone(records);
        drifted.find(record => record.operationalProjection?.physicalFieldId ===
            'global-manual-physical-field:d5e849b035e6010feffeb650').field.width += 1;
        assert.equal(buildRuntimeTableLayoutIndex(keyword, {
            referenceRecordsForKeyword: () => drifted,
        }).has(targetKey), false);

        const competing = structuredClone(records);
        const duplicate = structuredClone(competing.find(record =>
            record.operationalProjection?.physicalFieldId ===
                'global-manual-physical-field:d5e849b035e6010feffeb650'));
        duplicate.operationalProjection.physicalFieldId =
            'global-manual-physical-field:000000000000000000000000';
        competing.push(duplicate);
        assert.equal(buildRuntimeTableLayoutIndex(keyword, {
            referenceRecordsForKeyword: () => competing,
        }).has(targetKey), false);
    });

    it('collapses only the three source-locked duplicate manual table representations', () => {
        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const groups = runtimeTableLayoutCorrections.duplicateTableRepresentations;
        assert.equal(groups.length, 3);

        for (const group of groups) {
            const targetKey = JSON.stringify([group.target.cardIndex,
                group.target.fieldName, group.target.fieldType,
                group.target.position, group.target.width]);
            const mapped = buildRuntimeTableLayoutIndex(group.keyword, runtime);
            const records = mapped.get(targetKey);
            assert.equal(records.length, 1, group.id);
            assert.equal(records[0].authoringRelationId, group.id);
            assert.equal(records[0].operationalProjection.ambiguous, false);
            assert.equal(records[0].operationalProjection.candidateCount, 1);
            assert.deepEqual(records[0].operationalProjection
                .representationAuthoringRelationIds,
            group.representations.map(item => item.authoringRelationId));

            const lookup = keywordSchema.lookupKeywordSchema(group.keyword, schema);
            const field = keywordSchema.getRenderedCardsForLookup(lookup)
                [group.target.cardIndex - 1][group.target.fieldIndex];
            assert.deepEqual({ n: field.n, t: field.t, p: field.p, w: field.w }, {
                n: group.target.fieldName,
                t: group.target.fieldType,
                p: group.target.position,
                w: group.target.width,
            });
            const info = getFieldReferenceInfo({
                keyword: group.keyword,
                cardIndex: group.target.cardIndex,
                field,
            });
            assert.equal(info.definitionRegistry.authoringRelationId, group.id);
            assert.equal(info.definitionRegistry.selectorSource, 'operational-projection');

            const sourceRecords = runtime.referenceRecordsForKeyword(group.keyword);
            const hasTarget = candidates => buildRuntimeTableLayoutIndex(group.keyword, {
                referenceRecordsForKeyword: () => candidates,
            }).has(targetKey);
            assert.equal(hasTarget(sourceRecords.filter(record =>
                record.authoringRelationId !== group.representations[0].authoringRelationId)),
            false, `${group.id}:missing`);
            const duplicate = structuredClone(sourceRecords.find(record =>
                record.authoringRelationId === group.representations[0].authoringRelationId));
            assert.equal(hasTarget([...sourceRecords, duplicate]), false, `${group.id}:third`);

            const mutations = [
                record => { record.sourceRuleId = 'rule:drift'; },
                record => { record.field.width += 1; },
                record => { record.relation.targetKinds = ['drift']; },
                record => { record.operationalProjection.physicalTableId =
                    'global-manual-card-grid:000000000000000000000000'; },
                record => { record.operationalProjection.physicalFieldId =
                    'global-manual-physical-field:000000000000000000000000'; },
                record => { record.operationalProjection.sectionId = 'drift'; },
                record => { record.operationalProjection.sourceSelectorKeyword = '*DRIFT'; },
                record => { record.operationalProjection.projectedSourceKeyword = '*DRIFT'; },
                record => { record.operationalProjection.sourceKeywordStrategy = 'drift'; },
                record => { record.operationalProjection.strategy = 'drift'; },
                record => { record.operationalProjection.ambiguous = false; },
                record => { record.operationalProjection.candidateCount += 1; },
            ];
            for (const [index, mutate] of mutations.entries()) {
                const drifted = structuredClone(sourceRecords);
                const record = drifted.find(candidate => candidate.authoringRelationId ===
                    group.representations[0].authoringRelationId);
                mutate(record);
                assert.equal(hasTarget(drifted), false, `${group.id}:mutation-${index}`);
            }
        }

        const registryDrift = structuredClone(runtimeTableLayoutCorrections);
        registryDrift.duplicateTableRepresentations[0].representations[0]
            .rawTableSha256 = '0'.repeat(64);
        for (const group of groups) {
            const targetKey = JSON.stringify([group.target.cardIndex,
                group.target.fieldName, group.target.fieldType,
                group.target.position, group.target.width]);
            assert.equal(buildRuntimeTableLayoutIndex(group.keyword, runtime, registryDrift)
                .has(targetKey), false, `${group.id}:registry-drift`);
        }
    });

    it('selects PART_COMPOSITE Card 3a HGID only for the exact base option state', () => {
        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const selection = runtimeTableLayoutCorrections.optionTableSelections[0];
        assert.equal(runtimeTableLayoutCorrections.optionTableSelections.length, 1);
        assert.deepEqual(selection.activeOptions, []);
        assert.equal(selection.selected.cardLabel, 'Card 3a');
        assert.equal(selection.excluded[0].cardLabel, 'Card 3b');

        const targetKey = JSON.stringify([selection.target.cardIndex,
            selection.target.fieldName, selection.target.fieldType,
            selection.target.position, selection.target.width]);
        const pidKey = JSON.stringify([2, 'PID', 'integer', 0, 10]);
        const mapped = buildRuntimeTableLayoutIndex(selection.keyword, runtime);
        assert.equal(mapped.get(targetKey).length, 1);
        assert.equal(mapped.get(targetKey)[0].authoringRelationId, selection.id);
        assert.equal(mapped.has(pidKey), false,
            'selecting HGID must not make Card 3c PID the only remaining candidate');

        const lookup = keywordSchema.lookupKeywordSchema(selection.keyword, schema);
        assert.deepEqual(lookup.activeOptions, []);
        const field = keywordSchema.getRenderedCardsForLookup(lookup)
            [selection.target.cardIndex - 1][selection.target.fieldIndex];
        assert.deepEqual({ n: field.n, t: field.t, p: field.p, w: field.w }, {
            n: 'HGID', t: 'integer', p: 50, w: 10,
        });
        const info = getActionableFieldReferenceInfo({
            keyword: selection.keyword,
            cardIndex: selection.target.cardIndex,
            field,
        });
        assert.equal(info.definitionRegistry.authoringRelationId, selection.id);
        assert.equal(info.definitionRegistry.operationalProjection.selectedPhysicalTableId,
            selection.selected.physicalTableId);
        assert.deepEqual(info.definitionRegistry.operationalProjection.excludedPhysicalTableIds,
            selection.excluded.map(item => item.physicalTableId));
        assert.deepEqual(info.targetDefinitions, ['HOURGLASS']);

        const sourceRecords = runtime.referenceRecordsForKeyword(selection.keyword);
        const hasTarget = candidates => buildRuntimeTableLayoutIndex(selection.keyword, {
            referenceRecordsForKeyword: () => candidates,
        }).has(targetKey);
        assert.equal(hasTarget(sourceRecords.filter(record =>
            record.authoringRelationId !== selection.selected.authoringRelationId)), false);
        const duplicate = structuredClone(sourceRecords.find(record =>
            record.authoringRelationId === selection.selected.authoringRelationId));
        assert.equal(hasTarget([...sourceRecords, duplicate]), false);

        const mutations = [
            record => { record.sourceRuleId = 'rule:drift'; },
            record => { record.field.width += 1; },
            record => { record.relation.targetKeywords = ['*DRIFT']; },
            record => { record.operationalProjection.physicalTableId =
                'global-manual-card-grid:000000000000000000000000'; },
            record => { record.operationalProjection.physicalFieldId =
                'global-manual-physical-field:000000000000000000000000'; },
            record => { record.operationalProjection.sectionId = 'drift'; },
            record => { record.operationalProjection.sourceSelectorKeyword = '*DRIFT'; },
            record => { record.operationalProjection.projectedSourceKeyword = '*DRIFT'; },
            record => { record.operationalProjection.sourceKeywordStrategy = 'drift'; },
            record => { record.operationalProjection.strategy = 'drift'; },
            record => { record.operationalProjection.ambiguous = false; },
            record => { record.operationalProjection.candidateCount += 1; },
        ];
        for (const [index, mutate] of mutations.entries()) {
            const drifted = structuredClone(sourceRecords);
            const record = drifted.find(candidate => candidate.authoringRelationId ===
                selection.selected.authoringRelationId);
            mutate(record);
            assert.equal(hasTarget(drifted), false, `selection-mutation-${index}`);
            assert.equal(buildRuntimeTableLayoutIndex(selection.keyword, {
                referenceRecordsForKeyword: () => drifted,
            }).has(pidKey), false, `pid-leak-${index}`);
        }

        const registryDrift = structuredClone(runtimeTableLayoutCorrections);
        registryDrift.optionTableSelections[0].activeOptions = ['TSHELL'];
        assert.equal(buildRuntimeTableLayoutIndex(selection.keyword, runtime, registryDrift)
            .has(targetKey), false);
    });

    it('selects exact direct source fields and closes every enumerated target binding', function () {
        this.timeout(10_000);
        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const selections = runtimeTableLayoutCorrections.directSourceFieldSelections;
        assert.equal(selections.length, 3);
        assert.deepEqual(selections.map(item => item.keyword), [
            '*DEFORMABLE_TO_RIGID', '*FATIGUE', '*CHANGE_VELOCITY',
        ]);
        for (const selection of selections) {
            const key = JSON.stringify([selection.target.cardIndex,
                selection.target.fieldName, selection.target.fieldType,
                selection.target.position, selection.target.width]);
            const mapped = buildRuntimeTableLayoutIndex(selection.keyword, runtime);
            assert.equal(mapped.size, 1, selection.id);
            assert.equal(mapped.get(key).length, 1, selection.id);
            const record = mapped.get(key)[0];
            assert.equal(record.authoringRelationId, selection.id);
            assert.equal(record.operationalProjection.selectedAuthoringRelationId,
                selection.selectedAuthoringRelationId);
            assert.equal(record.operationalProjection.selectedPhysicalTableId,
                selection.physicalTableId);
            assert.equal(record.operationalProjection.selectedPhysicalFieldId,
                selection.physicalFieldId);
            assert.equal(record.operationalProjection.excludedAuthoringRelationIds.length,
                selection.candidateCount - 1);
            const bindingApproved = ['exact-target-keyword-approved',
                'sibling-discriminator-approved'].includes(selection.targetBindingStatus);
            assert.equal(record.operationalProjection.targetBindingComplete, bindingApproved);
            assert.equal(record.operationalProjection.targetBindingStatus,
                selection.targetBindingStatus);

            const lookup = keywordSchema.lookupKeywordSchema(selection.keyword, schema);
            const field = keywordSchema.getRenderedCardsForLookup(lookup)
                [selection.target.cardIndex - 1][selection.target.fieldIndex];
            assert.deepEqual({ n: field.n, t: field.t, p: field.p, w: field.w }, {
                n: selection.target.fieldName,
                t: selection.target.fieldType,
                p: selection.target.position,
                w: selection.target.width,
            });
            const info = getActionableFieldReferenceInfo({
                keyword: selection.keyword,
                cardIndex: selection.target.cardIndex,
                field,
            });
            if (bindingApproved) {
                assert.equal(info.definitionRegistry.authoringRelationId, selection.id);
                if (selection.targetBindingStatus === 'sibling-discriminator-approved') {
                    assert.deepEqual(info.targetKinds,
                        selection.keyword === '*DEFORMABLE_TO_RIGID'
                            ? ['part', 'part-set'] : ['part', 'part-set', 'set']);
                    assert.deepEqual(info.targetDefinitions, selection.targetBinding.branches
                        .map(branch => branch.relation.targetKeywords[0].slice(1)));
                    assert.deepEqual(
                        info.definitionRegistry.operationalProjection.siblingTargetBinding,
                        selection.targetBinding,
                    );
                } else {
                    assert.deepEqual(info.targetKinds, ['node-set']);
                    assert.deepEqual(info.targetDefinitions, ['SET_NODE']);
                }
            } else {
                assert.equal(info, null, `${selection.id}:target binding must remain fail-closed`);
            }

            const sourceRecords = runtime.referenceRecordsForKeyword(selection.keyword);
            const hasTarget = candidates => buildRuntimeTableLayoutIndex(selection.keyword, {
                referenceRecordsForKeyword: () => candidates,
            }).has(key);
            assert.equal(hasTarget(sourceRecords.filter(candidate =>
                candidate.authoringRelationId !== selection.selectedAuthoringRelationId)), false);
            const duplicate = structuredClone(sourceRecords.find(candidate =>
                candidate.authoringRelationId === selection.selectedAuthoringRelationId));
            assert.equal(hasTarget([...sourceRecords, duplicate]), false);
            const selectedMutations = [
                candidate => { candidate.sourceRuleId = 'rule:drift'; },
                candidate => { candidate.manualRelationId = 'manual-relation:drift'; },
                candidate => { candidate.field.width += 1; },
                candidate => { candidate.relation.targetKinds = ['drift']; },
                candidate => { candidate.operationalProjection.physicalTableId = 'drift'; },
                candidate => { candidate.operationalProjection.physicalFieldId = 'drift'; },
                candidate => { candidate.operationalProjection.sectionId = 'drift'; },
                candidate => { candidate.operationalProjection.sourceSelectorKeyword = '*DRIFT'; },
                candidate => { candidate.operationalProjection.projectedSourceKeyword = '*DRIFT'; },
                candidate => { candidate.operationalProjection.sourceKeywordStrategy = 'drift'; },
                candidate => { candidate.operationalProjection.strategy = 'drift'; },
                candidate => { candidate.operationalProjection.ambiguous = false; },
                candidate => { candidate.operationalProjection.candidateCount += 1; },
            ];
            for (const [index, mutate] of selectedMutations.entries()) {
                const drifted = structuredClone(sourceRecords);
                mutate(drifted.find(candidate => candidate.authoringRelationId ===
                    selection.selectedAuthoringRelationId));
                assert.equal(hasTarget(drifted), false, `${selection.id}:mutation-${index}`);
            }
            const peerDrift = structuredClone(sourceRecords);
            peerDrift.find(candidate => candidate.sourceRuleId === selection.sourceRuleId &&
                candidate.authoringRelationId !== selection.selectedAuthoringRelationId)
                .relation = { kind: 'entity-reference' };
            assert.equal(hasTarget(peerDrift), false, `${selection.id}:peer-drift`);
        }
        assert.deepEqual(selections.filter(selection =>
            selection.targetBindingStatus.endsWith('-required')), []);

        const registryDrift = structuredClone(runtimeTableLayoutCorrections);
        registryDrift.directSourceFieldSelections[0].rawTableSha256 = '0'.repeat(64);
        for (const selection of selections) {
            const key = JSON.stringify([selection.target.cardIndex,
                selection.target.fieldName, selection.target.fieldType,
                selection.target.position, selection.target.width]);
            assert.equal(buildRuntimeTableLayoutIndex(selection.keyword, runtime, registryDrift)
                .has(key), false, `${selection.id}:registry-drift`);
        }
    });

    it('keeps every inactive ID-option-only projection out of the base keyword', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const visited = new Set();
        let optionOnly = 0;
        for (const record of runtime.allReferenceRecords()) {
            const source = record.field;
            const coordinate = [source.keyword, source.cardIndex, source.fieldIndex,
                source.fieldName, source.fieldType, source.position, source.width].join('|');
            if (visited.has(coordinate)) continue;
            visited.add(coordinate);
            const lookup = keywordSchema.lookupKeywordSchema(source.keyword, schema);
            if (!lookup) continue;
            const sourceSignature = [source.fieldName, source.fieldType,
                source.position, source.width].join('|').toUpperCase();
            const inactive = (lookup.entry.o || []).filter(option =>
                !lookup.activeOptions.includes(String(option.n).toUpperCase()) &&
                (option.c || []).flat().some(field =>
                    [field.n, field.t === 'real' ? 'float' : field.t,
                        field.p, field.w].join('|').toUpperCase() === sourceSignature
                ));
            if (inactive.length === 0) continue;
            optionOnly++;
            assert.deepEqual(inactive.map(option => option.n), ['ID'], coordinate);
            const rendered = keywordSchema.getRenderedCards(lookup.entry, lookup.activeOptions);
            const field = rendered[source.cardIndex - 1]?.[source.fieldIndex];
            assert.equal(getActionableFieldReferenceInfo({
                keyword: source.keyword,
                cardIndex: source.cardIndex,
                field,
            }), null, coordinate);
        }
        assert.equal(optionOnly, 14);
    }).timeout(10000); // Full reference catalog replay, not an interactive latency requirement.
};
