'use strict';

const {
    assert,
    sourceReferenceRecords,
    keywordSchema,
    runtimeSemanticRelationCorrections,
    applyRuntimeSemanticRelationCorrection,
    getActionableFieldReferenceInfo,
    getFieldReferenceInfo,
    parseFieldReferenceValue
} = require('./classificationFixtures');

module.exports = function registerCorrections() {
    it('corrects only the source-locked MAT_262 EB negative reference branch', function () {
        this.timeout(10_000);
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const lookup = keywordSchema.lookupKeywordSchema(
            '*MAT_LAMINATED_FRACTURE_DAIMLER_CAMANHO', schema,
        );
        const field = keywordSchema.getRenderedCardsForLookup(lookup)[0][3];
        const info = getActionableFieldReferenceInfo({
            keyword: '*MAT_LAMINATED_FRACTURE_DAIMLER_CAMANHO',
            cardIndex: 1,
            field,
        });
        assert.ok(info);
        assert.equal(info.definitionRegistry.approved, true);
        assert.match(info.definitionRegistry.authoringRelationId,
            /^authoring-relation:/);
        assert.equal(info.relation.branches[0].when.op, 'lt');
        assert.equal(info.relation.branches[0].idTransform, 'negate');
        assert.deepEqual(info.targetKinds, ['curve', 'table']);
        assert.deepEqual(parseFieldReferenceValue('-73', info), {
            kind: 'numeric', id: 73, raw: '-73', isSignedSwitch: true,
            idTransform: 'negate',
            input: { kind: 'numeric', raw: '-73', value: -73 },
            semanticRelation: info.relation,
            targetKinds: ['curve', 'table'], targetDefinitions: [],
        });
        assert.equal(parseFieldReferenceValue('73', info), null);

        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const original = runtime.referenceRecordsForKeyword(
            '*MAT_LAMINATED_FRACTURE_DAIMLER_CAMANHO',
        ).find(record => record.authoringRelationId ===
            'authoring-relation:c60dfe2e1ef06c6df299528a');
        const corrected = applyRuntimeSemanticRelationCorrection(original);
        assert.equal(corrected.runtimeSemanticCorrection.correctionId,
            'runtime-semantic-relation-correction-group:mat262-eb-sign');
        assert.equal(corrected.relation.branches[0].when.op, 'lt');
        assert.equal(original.relation.branches[0].when.op, 'gt');

        const mutations = [
            registry => { registry.documents[0].pages[3].textSha256 = '0'.repeat(64); },
            registry => { registry.correctionGroups[0].field.width = 20; },
            registry => { registry.correctionGroups[0].records[1].sourceRuleId = 'rule:drift'; },
            registry => { registry.correctionGroups[0].replacePredicate.from.op = 'lt'; },
            registry => { registry.permissions.automaticPredicateMutation = true; },
        ];
        for (const mutate of mutations) {
            const registry = structuredClone(runtimeSemanticRelationCorrections);
            mutate(registry);
            assert.equal(applyRuntimeSemanticRelationCorrection(original, registry), original);
        }
        const drifted = structuredClone(original);
        drifted.evidence[0].quoteSha256 = '0'.repeat(64);
        assert.equal(applyRuntimeSemanticRelationCorrection(drifted).runtimeSemanticCorrection,
            undefined);
    });

    it('separates producer relation defects from contextual keyword branches', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const cases = [
            ['MAT_SHAPE_MEMORY', 2, 'SIG_ASS', '-41', 41, ['curve', 'table']],
            ['MAT_SHAPE_MEMORY', 2, 'SIG_ASF', '-42', 42, ['curve', 'table']],
            ['MAT_SHAPE_MEMORY', 2, 'SIG_SAS', '-43', 43, ['curve', 'table']],
            ['MAT_SHAPE_MEMORY', 2, 'SIG_SAF', '-44', 44, ['curve', 'table']],
            ['CONSTRAINED_LAGRANGE_IN_SOLID', 4, 'LCIDPOR', '45', 45, ['curve']],
            ['CONSTRAINED_LAGRANGE_IN_SOLID', 6, 'A1', '-46', 46, ['curve']],
        ];
        for (const [keyword, cardIndex, fieldName, raw, id, targetKinds] of cases) {
            const lookup = keywordSchema.lookupKeywordSchema(keyword, schema);
            const field = keywordSchema.getRenderedCards(
                lookup.entry, lookup.activeOptions,
            )[cardIndex - 1].find(candidate => candidate.n === fieldName);
            const info = getActionableFieldReferenceInfo({ keyword, cardIndex, field });
            assert.ok(info, `${keyword}/${fieldName}`);
            const parsed = parseFieldReferenceValue(raw, info);
            assert.equal(parsed.id, id, `${keyword}/${fieldName}`);
            assert.deepEqual(parsed.targetKinds, targetKinds, `${keyword}/${fieldName}`);
            assert.equal(info.relation.branches.filter(branch =>
                branch.role === 'reference').length, 1, `${keyword}/${fieldName}`);
        }
        const clis = keywordSchema.lookupKeywordSchema(
            'CONSTRAINED_LAGRANGE_IN_SOLID', schema,
        );
        const cards = keywordSchema.getRenderedCards(clis.entry, clis.activeOptions);
        const lcidpor = getActionableFieldReferenceInfo({
            keyword: 'CONSTRAINED_LAGRANGE_IN_SOLID', cardIndex: 4,
            field: cards[3].find(field => field.n === 'LCIDPOR'),
        });
        const a1 = getActionableFieldReferenceInfo({
            keyword: 'CONSTRAINED_LAGRANGE_IN_SOLID', cardIndex: 6,
            field: cards[5].find(field => field.n === 'A1'),
        });
        assert.equal(parseFieldReferenceValue('-45', lcidpor), null,
            'negative LCIDPOR needs CTYPE/POREINI context');
        assert.equal(parseFieldReferenceValue('46', a1), null,
            'positive A1 is a coefficient, not a curve ID');

        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const original = runtime.referenceRecordsForKeyword('*MAT_SHAPE_MEMORY')
            .find(record => record.authoringRelationId ===
                'authoring-relation:ac9a1aceaf78ceaee7694ee7');
        assert.equal(original.relation.branches.length, 2);
        assert.equal(applyRuntimeSemanticRelationCorrection(original).relation.branches.length, 1);
        const mutations = [
            registry => { registry.correctionGroups[1].records[0]
                .originalRelationSha256 = '0'.repeat(64); },
            registry => { registry.correctionGroups[1].source.physicalPages = [391]; },
            registry => { registry.correctionGroups[5].retainedBranches[0]
                .targetKinds = ['table']; },
            registry => { registry.correctionGroups[5].contextualReferenceBranch.all[0]
                .formats.standard.position = 40; },
            registry => { registry.correctionGroups[5].contextualReferenceBranch.all[1]
                .predicate.any[1].op = 'ge'; },
            registry => { registry.permissions.contextFreeNegativeLcidporApproval = true; },
        ];
        for (const mutate of mutations) {
            const registry = structuredClone(runtimeSemanticRelationCorrections);
            mutate(registry);
            assert.equal(applyRuntimeSemanticRelationCorrection(original, registry), original);
        }
    });

    it('suppresses scalar prose contamination without changing PART_MOVE layout', function () {
        this.timeout(60_000); // Includes every reference keyword and its source-locked scalar exclusions.
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const partMove = keywordSchema.lookupKeywordSchema('*PART_MOVE', schema);
        assert.deepEqual(partMove.activeOptions, []);
        const partMoveCard = keywordSchema.getRenderedCardsForLookup(partMove)[0];
        assert.deepEqual(partMoveCard.map(field =>
            [field.n, field.t, field.p, field.w]), [
            ['PID', 'integer', 0, 8],
            ['XMOV', 'real', 8, 16],
            ['YMOV', 'real', 24, 16],
            ['ZMOV', 'real', 40, 16],
            ['CID', 'integer', 56, 8],
            ['IFSET', 'integer', 64, 8],
        ]);
        for (const name of ['XMOV', 'YMOV', 'ZMOV']) {
            const field = partMoveCard.find(candidate => candidate.n === name);
            assert.equal(getFieldReferenceInfo({
                keyword: '*PART_MOVE', cardIndex: 1, field,
            }), null, name);
            assert.equal(getActionableFieldReferenceInfo({
                keyword: '*PART_MOVE', cardIndex: 1, field,
            }), null, name);
        }
        assert.ok(getActionableFieldReferenceInfo({
            keyword: '*PART_MOVE', cardIndex: 1,
            field: partMoveCard.find(field => field.n === 'CID'),
        }));

        const massPart = keywordSchema.lookupKeywordSchema('*ELEMENT_MASS_PART', schema);
        const massPartCard = keywordSchema.getRenderedCardsForLookup(massPart)[0];
        const finmass = massPartCard.find(field => field.n === 'FINMASS');
        assert.deepEqual([finmass.t, finmass.p, finmass.w], ['real', 24, 16]);
        assert.equal(getFieldReferenceInfo({
            keyword: '*ELEMENT_MASS_PART', cardIndex: 1, field: finmass,
        }), null);
        assert.ok(getActionableFieldReferenceInfo({
            keyword: '*ELEMENT_MASS_PART', cardIndex: 1,
            field: massPartCard.find(field => field.n === 'LCID'),
        }));

        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const original = runtime.referenceRecordsForKeyword('*PART_MOVE')
            .find(record => record.authoringRelationId ===
                'authoring-relation:92dd670efe562ea356f42dd0');
        const corrected = applyRuntimeSemanticRelationCorrection(original);
        assert.deepEqual(corrected.relation, { kind: 'non-reference' });
        assert.equal(corrected.runtimeSemanticCorrection.operation,
            'suppress-non-reference-extraction');
        for (const mutate of [
            registry => { registry.documents[1].pages[7].textSha256 = '0'.repeat(64); },
            registry => { registry.correctionGroups[7].field.width = 20; },
            registry => { registry.correctionGroups[7].records[0]
                .originalRelationSha256 = '0'.repeat(64); },
            registry => { registry.permissions.sourceLockedReferenceSuppression = false; },
        ]) {
            const registry = structuredClone(runtimeSemanticRelationCorrections);
            mutate(registry);
            assert.equal(applyRuntimeSemanticRelationCorrection(original, registry), original);
        }

        const retainedHighRisk = [];
        const visited = new Set();
        for (const keyword of new Set(runtime.allReferenceRecords().map(record => record.field.keyword))) {
            const lookup = keywordSchema.lookupKeywordSchema(keyword, schema);
            if (!lookup) continue;
            const cards = keywordSchema.getRenderedCardsForLookup(lookup);
            for (let cardIndex = 0; cardIndex < cards.length; cardIndex++) {
                for (const field of cards[cardIndex]) {
                    const key = [keyword, cardIndex, field.n, field.t, field.p, field.w].join('|');
                    if (visited.has(key)) continue;
                    visited.add(key);
                    if (field.t !== 'real' && field.t !== 'float') continue;
                    const info = getActionableFieldReferenceInfo({
                        keyword, cardIndex: cardIndex + 1, field,
                    });
                    if (info?.definitionRegistry?.selectorSource !== 'manual-semantic' ||
                        info.relation?.kind !== 'entity-reference') continue;
                    retainedHighRisk.push(`${keyword}/${field.n}`);
                }
            }
        }
        assert.deepEqual(retainedHighRisk.sort(), [
            '*CONTROL_FORMING_SHELL_TO_TSHELL/IDSEGB',
            '*CONTROL_FORMING_SHELL_TO_TSHELL/IDSEGT',
            '*DUALCESE_POROUS_SPECIFY_JUMP/EQID',
            '*ELEMENT_MASS_MATRIX/CID',
            '*EM_EP_ECG/PSID',
            '*LOAD_EDGE_UVW/LCID',
            '*MAT_ADD_INELASTICITY/P1',
            '*MAT_GENERALIZED_PHASE_CHANGE/CTE',
            '*MAT_SHAPE_MEMORY/LCSS',
            '*MAT_TABULATED_JOHNSON_COOK_ORTHO_PLASTICITY/LCC00R',
            '*MAT_TABULATED_JOHNSON_COOK_ORTHO_PLASTICITY/LCC00T',
            '*MAT_TABULATED_JOHNSON_COOK_ORTHO_PLASTICITY/LCS45R',
            '*MAT_TABULATED_JOHNSON_COOK_ORTHO_PLASTICITY/LCS45T',
            '*MAT_THERMAL_CHEMICAL_REACTION_ORTHOTROPIC/LCK2F',
            '*MAT_THERMAL_CHEMICAL_REACTION_ORTHOTROPIC/LCK3F',
        ]);
        assert.equal(retainedHighRisk.length + 4, 19);
    });

    it('corrects only the nine source-locked nodal-set namespaces and ignores options', function () {
        this.timeout(20_000);
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const cases = [
            ['*BOUNDARY_SLIDING_PLANE', 'NSID', 811, 1, 0, 0, 10,
                'runtime-semantic-relation-correction-group:set-node-namespace-boundary-sliding-plane'],
            ['*CONSTRAINED_SHELL_TO_SOLID', 'NSID', 1074, 1, 1, 10, 10,
                'runtime-semantic-relation-correction-group:set-node-namespace-constrained-shell-to-solid'],
            ['*CONTACT_1D', 'NSIDR', 1306, 1, 0, 0, 10,
                'runtime-semantic-relation-correction-group:set-node-namespace-contact-1d'],
            ['*CONTACT_1D', 'NSIDC', 1306, 1, 1, 10, 10,
                'runtime-semantic-relation-correction-group:set-node-namespace-contact-1d-concrete'],
            ['*DATABASE_NODAL_FORCE_GROUP', 'NSID', 2098, 1, 0, 0, 10,
                'runtime-semantic-relation-correction-group:set-node-namespace-database-nodal-force-group'],
            ['*INITIAL_VELOCITY', 'NSID', 3187, 1, 0, 0, 10,
                'runtime-semantic-relation-correction-group:set-node-namespace-initial-velocity'],
            ['*INITIAL_VELOCITY', 'NSIDEX', 3188, 1, 1, 10, 10,
                'runtime-semantic-relation-correction-group:set-node-namespace-initial-velocity-exempt'],
            ['*RIGIDWALL_PLANAR', 'NSID', 3688, 1, 0, 0, 10,
                'runtime-semantic-relation-correction-group:set-node-namespace-rigidwall-planar'],
            ['*RIGIDWALL_PLANAR', 'NSIDEX', 3688, 1, 1, 10, 10,
                'runtime-semantic-relation-correction-group:set-node-namespace-rigidwall-planar-exempt'],
        ];
        for (const [keyword, fieldName, page, cardIndex, fieldIndex, position, width,
            correctionId] of cases) {
            const record = sourceReferenceRecords().find(candidate =>
                candidate.field.keyword === keyword &&
                candidate.field.fieldName === fieldName &&
                candidate.field.cardIndex === cardIndex &&
                candidate.field.fieldIndex === fieldIndex &&
                candidate.evidence?.some(evidence => evidence.page === page));
            assert.ok(record, `${keyword}/${fieldName}`);
            assert.deepEqual(record.relation, {
                kind: 'entity-reference', targetKeywords: ['*SET_NODE'], targetKinds: ['set'],
            });
            const lookup = keywordSchema.lookupKeywordSchema(keyword, schema);
            assert.deepEqual(lookup.activeOptions, [], `${keyword}/${fieldName} option state`);
            const field = keywordSchema.getRenderedCardsForLookup(lookup)[cardIndex - 1][fieldIndex];
            assert.deepEqual([field.n, field.t, field.p, field.w],
                [fieldName, 'integer', position, width]);
            const corrected = applyRuntimeSemanticRelationCorrection(record);
            assert.deepEqual(corrected.relation, {
                kind: 'entity-reference', targetKeywords: ['*SET_NODE'],
                targetKinds: ['node-set'],
            });
            assert.equal(corrected.runtimeSemanticCorrection.correctionId, correctionId);
            const info = getActionableFieldReferenceInfo({ keyword, cardIndex, field });
            assert.ok(info, `${keyword}/${fieldName} should be actionable after correction`);
            assert.deepEqual(info.targetKinds, ['node-set']);
            assert.deepEqual(info.targetDefinitions, ['SET_NODE']);
        }

        const unrelated = sourceReferenceRecords().find(record =>
            record.field.keyword === '*CHANGE_VELOCITY_ZERO' &&
            record.field.fieldName === 'NSID' &&
            record.relation?.targetKinds?.length === 1 &&
            record.relation.targetKinds[0] === 'set');
        assert.ok(unrelated);
        assert.equal(applyRuntimeSemanticRelationCorrection(unrelated), unrelated,
            'set namespace must not be rewritten globally');

        const targetCase = cases[0];
        const original = sourceReferenceRecords().find(record =>
            record.field.keyword === targetCase[0] && record.field.fieldName === targetCase[1] &&
            record.evidence?.some(evidence => evidence.page === targetCase[2]));
        for (const mutate of [
            registry => { registry.permissions.sourceLockedTargetNamespaceCorrection = false; },
            registry => { registry.documents[1].pages.at(-1).textSha256 = '0'.repeat(64); },
            registry => { registry.correctionGroups.find(group => group.id === targetCase[7])
                .field.position = 10; },
            registry => { registry.correctionGroups.find(group => group.id === targetCase[7])
                .targetKindReplacement.to = ['set']; },
            registry => { registry.correctionGroups.find(group => group.id === targetCase[7])
                .records[0].originalRelationSha256 = '0'.repeat(64); },
        ]) {
            const registry = structuredClone(runtimeSemanticRelationCorrections);
            mutate(registry);
            assert.equal(applyRuntimeSemanticRelationCorrection(original, registry), original);
        }
    });

    it('corrects the generalized-weld nodal-set batch only with direct p918 evidence', function () {
        this.timeout(10_000);
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const groups = runtimeSemanticRelationCorrections.correctionGroups.filter(group =>
            group.id.startsWith('runtime-semantic-relation-correction-group:set-node-namespace-generalized-weld-'));
        assert.equal(groups.length, 10);
        assert.equal(groups.reduce((count, group) => count + group.records.length, 0), 20);
        for (const group of groups) {
            assert.deepEqual(group.source.physicalPages, [918]);
            assert.deepEqual(group.field, {
                cardIndex: 1, fieldIndex: 0, fieldName: 'NSID',
                fieldType: 'integer', position: 0, width: 10,
            });
            assert.equal(group.physicalTableId,
                'global-manual-card-grid:911d208105543714b6d0dd10');
            assert.equal(group.physicalFieldId,
                'global-manual-physical-field:5b857d9947befefa82299ad1');
            const records = sourceReferenceRecords().filter(record =>
                group.records.some(item => item.authoringRelationId === record.authoringRelationId));
            assert.equal(records.length, 2, group.keyword);
            for (const record of records) {
                assert.equal(record.field.keyword, group.keyword);
                assert.equal(record.field.cardIndex, 1);
                assert.equal(record.field.fieldIndex, 0);
                assert.equal(record.field.fieldName, 'NSID');
                assert.equal(record.field.fieldType, 'integer');
                assert.equal(record.field.position, 0);
                assert.equal(record.field.width, 10);
                assert.deepEqual(record.relation, {
                    kind: 'entity-reference', targetKeywords: ['*SET_NODE'], targetKinds: ['set'],
                });
                assert.equal(record.evidence[0].page, 918);
                const corrected = applyRuntimeSemanticRelationCorrection(record);
                assert.deepEqual(corrected.relation, {
                    kind: 'entity-reference', targetKeywords: ['*SET_NODE'],
                    targetKinds: ['node-set'],
                });
                assert.equal(corrected.runtimeSemanticCorrection.correctionId, group.id);
            }
            const lookup = keywordSchema.lookupKeywordSchema(group.keyword, schema);
            if (lookup) {
                assert.deepEqual(lookup.activeOptions, [], `${group.keyword} option state`);
                const field = keywordSchema.getRenderedCardsForLookup(lookup)[1][0];
                assert.deepEqual([field.n, field.t, field.p, field.w],
                    ['NSID', 'integer', 0, 10]);
            }
        }
    });
};
