'use strict';

const {
    assert,
    numberedAliasContract,
    aliasKeywords,
    keywordSchema,
    runtimeTableLayoutCorrections,
    buildRuntimeTableLayoutIndex,
    getActionableFieldReferenceInfo,
    getFieldReferenceInfo
} = require('./classificationFixtures');

module.exports = function registerRemaps() {
    it('audits the source-locked physical layout remap inventory', function () {
        const aliasRows = [];

        this.timeout(10_000);
        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const keywords = new Set(runtime.allReferenceRecords().map(record => record.field.keyword));
        let mappedKeywords = 0;
        let mappedFields = 0;
        for (const keyword of keywords) {
            const mapped = buildRuntimeTableLayoutIndex(keyword, runtime);
            if (mapped.size === 0) continue;
            if (aliasKeywords.has(keyword)) aliasRows.push({ keyword, keys: [...mapped.keys()] });
            mappedKeywords++;
            mappedFields += mapped.size;
            for (const [key, records] of mapped) {
                const [cardIndex, fieldName, fieldType, position, width] = JSON.parse(key);
                assert.ok(records.length > 0, key);
                assert.equal(new Set(records.map(record =>
                    record.operationalProjection.physicalTableId)).size, 1, key);
                assert.ok(records.every(record => {
                    const equivalence = runtimeTableLayoutCorrections
                        .duplicateTableRepresentations.find(item =>
                            item.id === record.authoringRelationId);
                    if (equivalence) {
                        assert.equal(record.operationalProjection.physicalTableId,
                            equivalence.id);
                        assert.equal(record.operationalProjection.physicalFieldId,
                            equivalence.id);
                        assert.deepEqual(record.operationalProjection
                            .representationAuthoringRelationIds,
                        equivalence.representations.map(item => item.authoringRelationId));
                        assert.deepEqual(record.operationalProjection
                            .representationPhysicalTableIds,
                        equivalence.representations.map(item => item.physicalTableId));
                        assert.deepEqual(record.operationalProjection
                            .representationPhysicalFieldIds,
                        equivalence.representations.map(item => item.physicalFieldId));
                        return record.field.cardIndex === cardIndex &&
                            record.field.fieldName === fieldName &&
                            record.field.fieldType === fieldType &&
                            record.field.position === position && record.field.width === width;
                    }
                    const optionSelection = runtimeTableLayoutCorrections
                        .optionTableSelections.find(item =>
                            item.id === record.authoringRelationId);
                    if (optionSelection) {
                        assert.equal(record.operationalProjection.physicalTableId,
                            optionSelection.id);
                        assert.equal(record.operationalProjection.physicalFieldId,
                            optionSelection.id);
                        assert.equal(record.operationalProjection.selectedAuthoringRelationId,
                            optionSelection.selected.authoringRelationId);
                        assert.equal(record.operationalProjection.selectedPhysicalTableId,
                            optionSelection.selected.physicalTableId);
                        assert.deepEqual(record.operationalProjection.excludedAuthoringRelationIds,
                            optionSelection.excluded.map(item => item.authoringRelationId));
                        return record.field.cardIndex === cardIndex &&
                            record.field.fieldName === fieldName &&
                            record.field.fieldType === fieldType &&
                            record.field.position === position && record.field.width === width;
                    }
                    const directSelection = runtimeTableLayoutCorrections
                        .directSourceFieldSelections.find(item =>
                            item.id === record.authoringRelationId);
                    if (directSelection) {
                        assert.equal(record.operationalProjection.physicalTableId,
                            directSelection.id);
                        assert.equal(record.operationalProjection.physicalFieldId,
                            directSelection.id);
                        assert.equal(record.operationalProjection.selectedAuthoringRelationId,
                            directSelection.selectedAuthoringRelationId);
                        assert.equal(record.operationalProjection.targetBindingComplete,
                            ['exact-target-keyword-approved',
                                'sibling-discriminator-approved']
                                .includes(directSelection.targetBindingStatus));
                        assert.equal(record.operationalProjection.targetBindingStatus,
                            directSelection.targetBindingStatus);
                        return record.field.cardIndex === cardIndex &&
                            record.field.fieldName === fieldName &&
                            record.field.fieldType === fieldType &&
                            record.field.position === position && record.field.width === width;
                    }
                    const correction = runtimeTableLayoutCorrections.corrections.find(item =>
                        item.authoringRelationId === record.authoringRelationId);
                    if (correction) {
                        assert.deepEqual({
                            cardIndex: record.field.cardIndex,
                            cardFieldCount: record.field.cardFieldCount,
                            fieldIndex: record.field.fieldIndex,
                            fieldName: record.field.fieldName,
                            fieldType: record.field.fieldType,
                            position: record.field.position,
                            width: record.field.width,
                        }, correction.from, record.authoringRelationId);
                        assert.equal(record.sourceRuleId, correction.sourceRuleId);
                        assert.equal(record.operationalProjection.physicalTableId,
                            correction.physicalTableId);
                        assert.equal(record.operationalProjection.physicalFieldId,
                            correction.physicalFieldId);
                    }
                    const selector = correction ? { ...record.field, ...correction.to } : record.field;
                    return selector.cardIndex !== cardIndex && selector.fieldName === fieldName &&
                        (selector.fieldType === fieldType ||
                            selector.fieldType === 'float' && fieldType === 'real') &&
                        selector.position === position && selector.width === width;
                }), key);
            }
        }
        assert.equal(mappedKeywords, 472);
        assert.equal(mappedFields, 1479);
        assert.deepEqual(aliasRows, numberedAliasContract.remapped);
    });

    it('applies only the source-locked complete-table corrections and concrete family scope', () => {
        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        assert.equal(runtimeTableLayoutCorrections.corrections.length, 8);
        assert.deepEqual(runtimeTableLayoutCorrections.permissions, {
            completeTableLayoutCorrection: true,
            concreteFamilyTableScope: true,
            duplicateTableRepresentationEquivalence: true,
            optionTableSelection: true,
            directSourceFieldSelection: true,
            exactTargetBindingApproval: true,
            siblingTargetBindingApproval: true,
            singleFieldFallback: false,
            newRelationApproval: false,
            targetNamespaceMutation: false,
            predicateMutation: false,
            optionMutation: false,
            automaticValueMutation: false,
        });
        assert.deepEqual(runtimeTableLayoutCorrections.layoutUniverseSource, {
            manifestFileSha256: '920c869a762d37d3babdc4d519f55b4e2f7b5dfed5631491cbe88f11ea4822dd',
            manifestContentSha256: '01addcc609d932948df8ae1f21130babec6e0f3ccc9ae521680e22f27e160998',
            manifestSize: 14456,
        });
        assert.deepEqual(runtimeTableLayoutCorrections.sources.map(source => ({
            manualId: source.manualId,
            pages: source.pages.map(page => page.physicalPage),
        })), [{
            manualId: 'ls-dyna-dev-keyword-manual-vol-i',
            pages: [2019, 2020, 2022, 2023, 3298, 3619, 3621, 3622, 3623, 3624,
                2620, 2778, 4032],
        }, {
            manualId: 'ls-dyna-dev-keyword-manual-vol-iii-multiphysics-solvers',
            pages: [193, 194, 358, 359, 360],
        }]);
        assert.deepEqual(runtimeTableLayoutCorrections.tableScopes.map(scope => ({
            keyword: scope.keyword,
            physicalTableId: scope.physicalTableId,
            sourceSelectorKeyword: scope.sourceSelectorKeyword,
            relations: scope.records.map(record => record.authoringRelationId),
        })), [{
            keyword: '*DUALCESE_POINT_SOURCE',
            physicalTableId: 'global-manual-card-grid:71d6c0132babff2c36b9efc2',
            sourceSelectorKeyword: '*DUALCESE_POINT_SOURCE',
            relations: [
                'authoring-relation:6882b2732c37646e8e8807d9',
                'authoring-relation:0c11510c3b04747265c6232f',
                'authoring-relation:45c54e1ae0110d4343f2962c',
                'authoring-relation:a6d58f9a4dd011c9a37796db',
                'authoring-relation:407d71003249cd09ee267b8e',
            ],
        }]);
        assert.deepEqual(runtimeTableLayoutCorrections.duplicateTableRepresentations.map(item => ({
            id: item.id,
            keyword: item.keyword,
            sourceRuleId: item.sourceRuleId,
            source: item.source,
            target: item.target,
            relations: item.representations.map(record => record.authoringRelationId),
            tableIds: item.representations.map(record => record.physicalTableId),
            fieldIds: item.representations.map(record => record.physicalFieldId),
        })), [
            {
                id: 'duplicate-table-representation-equivalence:database-cross-section-set-id-card-1b-bsid',
                keyword: '*DATABASE_CROSS_SECTION_SET_ID',
                sourceRuleId: 'rule:4c2f052634fd1f40fca7e0f1',
                source: { cardIndex: 1, cardFieldCount: 8, fieldIndex: 2,
                    fieldName: 'BSID', fieldType: 'integer', position: 20, width: 10 },
                target: { cardIndex: 2, cardFieldCount: 8, fieldIndex: 2,
                    fieldName: 'BSID', fieldType: 'integer', position: 20, width: 10 },
                relations: ['authoring-relation:59a9c422d90733181a95d839',
                    'authoring-relation:0ff2f87fa4a93937fc9b68d2'],
                tableIds: ['global-manual-card-grid:224ae6ae7817799b7b846079',
                    'global-manual-card-grid:faccdc015225f34545e80d00'],
                fieldIds: ['global-manual-physical-field:99659890f02fb53ef3abd5f2',
                    'global-manual-physical-field:d2ed141f8f0fcdc79fafcfe9'],
            },
            {
                id: 'duplicate-table-representation-equivalence:database-cross-section-set-id-card-1b-id',
                keyword: '*DATABASE_CROSS_SECTION_SET_ID',
                sourceRuleId: 'rule:b2d27b1c1d60fd22ddacd361',
                source: { cardIndex: 1, cardFieldCount: 8, fieldIndex: 6,
                    fieldName: 'ID', fieldType: 'integer', position: 60, width: 10 },
                target: { cardIndex: 2, cardFieldCount: 8, fieldIndex: 6,
                    fieldName: 'ID', fieldType: 'integer', position: 60, width: 10 },
                relations: ['authoring-relation:a4dd1c1a6c3e39a20b27ca9e',
                    'authoring-relation:ca1735f03075de470b3d2734'],
                tableIds: ['global-manual-card-grid:224ae6ae7817799b7b846079',
                    'global-manual-card-grid:faccdc015225f34545e80d00'],
                fieldIds: ['global-manual-physical-field:b07fea683de2533d5cfcd212',
                    'global-manual-physical-field:436748eb182773b35aef5bf3'],
            },
            {
                id: 'duplicate-table-representation-equivalence:database-cross-section-plane-id-card-1a-2-id',
                keyword: '*DATABASE_CROSS_SECTION_PLANE_ID',
                sourceRuleId: 'rule:b2d27b1c1d60fd22ddacd361',
                source: { cardIndex: 1, cardFieldCount: 7, fieldIndex: 5,
                    fieldName: 'ID', fieldType: 'integer', position: 50, width: 10 },
                target: { cardIndex: 3, cardFieldCount: 7, fieldIndex: 5,
                    fieldName: 'ID', fieldType: 'integer', position: 50, width: 10 },
                relations: ['authoring-relation:ee354c046abb61c5abbb49c9',
                    'authoring-relation:d86c75e349bb7b43d911cc65'],
                tableIds: ['global-manual-card-grid:1a8719ff6d046e8e8962d440',
                    'global-manual-card-grid:384b256b87b1ed059ccd46b6'],
                fieldIds: ['global-manual-physical-field:b16f10fa00160c6814cf4f18',
                    'global-manual-physical-field:3dbe8e03ecab1da3b89def52'],
            },
        ]);
        assert.deepEqual(runtimeTableLayoutCorrections.optionTableSelections.map(item => ({
            id: item.id,
            keyword: item.keyword,
            activeOptions: item.activeOptions,
            sourceRuleId: item.sourceRuleId,
            source: item.source,
            target: item.target,
            selected: item.selected.authoringRelationId,
            excluded: item.excluded.map(record => record.authoringRelationId),
        })), [{
            id: 'option-table-selection:part-composite-base-card-3a-hgid',
            keyword: '*PART_COMPOSITE',
            activeOptions: [],
            sourceRuleId: 'rule:e90204eb24ffcfb0df182736',
            source: { cardIndex: 1, cardFieldCount: 8, fieldIndex: 5,
                fieldName: 'HGID', fieldType: 'integer', position: 50, width: 10 },
            target: { cardIndex: 2, cardFieldCount: 8, fieldIndex: 5,
                fieldName: 'HGID', fieldType: 'integer', position: 50, width: 10 },
            selected: 'authoring-relation:ea4c9b8e1f2f568f610ddbcd',
            excluded: ['authoring-relation:5adf48bef0056fae987a32a8'],
        }]);
        assert.deepEqual(runtimeTableLayoutCorrections.directSourceFieldSelections.map(item => ({
            id: item.id,
            keyword: item.keyword,
            sourceRuleId: item.sourceRuleId,
            selected: item.selectedAuthoringRelationId,
            table: item.physicalTableId,
            field: item.physicalFieldId,
            targetBindingStatus: item.targetBindingStatus,
        })), [
            {
                id: 'direct-source-field-selection:deformable-to-rigid-pid',
                keyword: '*DEFORMABLE_TO_RIGID',
                sourceRuleId: 'rule:1f0fd7c236235e65efb4e6f2',
                selected: 'authoring-relation:d8a399690b1420ec461bead9',
                table: 'full-chunk-manual-card-grid:1b808da5792c811ea4b7e847',
                field: 'full-chunk-manual-physical-field:605dc898f82ff52d15c0b9a1',
                targetBindingStatus: 'sibling-discriminator-approved',
            },
            {
                id: 'direct-source-field-selection:fatigue-pid',
                keyword: '*FATIGUE',
                sourceRuleId: 'rule:62bc6472677e7d781fe51774',
                selected: 'authoring-relation:bd5dd78ce73650a6164dd155',
                table: 'full-chunk-manual-card-grid:2bd06583dfab8d9d26dcd2d2',
                field: 'full-chunk-manual-physical-field:da79e3ff306a9083fbcddc4d',
                targetBindingStatus: 'sibling-discriminator-approved',
            },
            {
                id: 'direct-source-field-selection:change-velocity-nsid',
                keyword: '*CHANGE_VELOCITY',
                sourceRuleId: 'rule:c998919759cb239492114fc0',
                selected: 'authoring-relation:d10b3cbb3e992b968160c018',
                table: 'full-chunk-manual-card-grid:15a2e1a656642bb53d17639b',
                field: 'full-chunk-manual-physical-field:e0a4c94a108149540b42c622',
                targetBindingStatus: 'exact-target-keyword-approved',
            },
        ]);

        const keywords = [...new Set(runtimeTableLayoutCorrections.corrections
            .map(item => item.keyword))];
        const targetKeys = keyword => {
            const lookup = keywordSchema.lookupKeywordSchema(keyword, schema);
            return keywordSchema.getRenderedCardsForLookup(lookup)[1].map(field => JSON.stringify([
                2, field.n, field.t === 'real' ? 'float' : field.t, field.p, field.w,
            ]));
        };
        for (const keyword of keywords) {
            const mapped = buildRuntimeTableLayoutIndex(keyword, runtime);
            const expectedKeys = targetKeys(keyword);
            assert.ok(expectedKeys.every(key => mapped.has(key)), keyword);
            const tableId = runtimeTableLayoutCorrections.corrections.find(item =>
                item.keyword === keyword).physicalTableId;
            assert.equal(expectedKeys.flatMap(key => mapped.get(key)).filter(record =>
                record.operationalProjection.physicalTableId === tableId).length,
            keyword.includes('HYBRID') ? 8 : keyword === '*DUALCESE_POINT_SOURCE' ? 5 : 3,
            keyword);
        }

        const sourceDrift = structuredClone(runtimeTableLayoutCorrections);
        sourceDrift.sources[0].pages[0].textSha256 = '0'.repeat(64);
        for (const keyword of keywords) {
            const mapped = buildRuntimeTableLayoutIndex(keyword, runtime, sourceDrift);
            assert.ok(targetKeys(keyword).every(key => !mapped.has(key)), keyword);
        }

        for (const correction of runtimeTableLayoutCorrections.corrections) {
            const records = runtime.referenceRecordsForKeyword(correction.keyword);
            const drifted = records.map(record => record.authoringRelationId ===
                correction.authoringRelationId ? {
                    ...record, field: { ...record.field, width: record.field.width + 1 },
                } : record);
            const mapped = buildRuntimeTableLayoutIndex(correction.keyword, {
                referenceRecordsForKeyword: () => drifted,
            });
            assert.ok(targetKeys(correction.keyword).every(key => !mapped.has(key)),
                correction.authoringRelationId);
        }

        const scopeDrift = structuredClone(runtimeTableLayoutCorrections);
        scopeDrift.tableScopes[0].records[1].sourceRuleId = 'rule:drift';
        assert.equal(buildRuntimeTableLayoutIndex('*DUALCESE_POINT_SOURCE', runtime, scopeDrift)
            .size, 0);
        const runtimeScopeDrift = runtime.referenceRecordsForKeyword('*DUALCESE_POINT_SOURCE')
            .map(record => record.authoringRelationId ===
                'authoring-relation:0c11510c3b04747265c6232f' ? {
                    ...record,
                    operationalProjection: {
                        ...record.operationalProjection,
                        sourceSelectorKeyword: '*DUALCESE_POINT_SOURCE_TWO-PHASE',
                    },
                } : record);
        assert.equal(buildRuntimeTableLayoutIndex('*DUALCESE_POINT_SOURCE', {
            referenceRecordsForKeyword: () => runtimeScopeDrift,
        }).size, 0);
        const duplicateScopedRecord = [...runtime.referenceRecordsForKeyword(
            '*DUALCESE_POINT_SOURCE',
        ), runtime.referenceRecordsForKeyword('*DUALCESE_POINT_SOURCE').find(record =>
            record.authoringRelationId === 'authoring-relation:0c11510c3b04747265c6232f')];
        assert.equal(buildRuntimeTableLayoutIndex('*DUALCESE_POINT_SOURCE', {
            referenceRecordsForKeyword: () => duplicateScopedRecord,
        }).size, 0);

        for (const keyword of keywords.filter(item => item.startsWith('*INTERFACE_'))) {
            const lookup = keywordSchema.lookupKeywordSchema(keyword, schema);
            const firstField = keywordSchema.getRenderedCardsForLookup(lookup)[1][0];
            assert.ok(getFieldReferenceInfo({ keyword, cardIndex: 2, field: firstField }));
            assert.equal(getActionableFieldReferenceInfo({
                keyword, cardIndex: 2, field: firstField,
            }), null, keyword);
        }
    });
};
