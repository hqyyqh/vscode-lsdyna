'use strict';

const {
    assert,
    numberedAliasContract,
    aliasKeywords,
    keywordSchema,
    getActionableFieldReferenceInfo,
    getFieldReferenceInfo,
    getRegistryApprovedFieldReferenceInfo,
    isCoherentReferenceTargetNamespace,
    manualRulesForField,
    parseFieldReferenceValue,
    referenceTargets,
    selectorMapsToRequestedCard
} = require('./classificationFixtures');

module.exports = function registerNamespaces() {
    it('inventories every actionable rendered product field, including option and I8 layouts', function () {
        this.timeout(60_000); // Offline full-catalog audit; interaction budgets are measured separately.
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const catalog = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const keywords = new Set(catalog.allReferenceRecords().map(record => record.field.keyword));
        const physical = new Set();
        const coordinateIds = new Set();
        const selectorSources = new Map();
        for (const keyword of keywords) {
            const lookup = keywordSchema.lookupKeywordSchema(keyword, schema);
            if (!lookup) continue;
            const cards = keywordSchema.getRenderedCardsForLookup(lookup);
            for (let cardIndex = 0; cardIndex < cards.length; cardIndex++) {
                for (let fieldIndex = 0; fieldIndex < cards[cardIndex].length; fieldIndex++) {
                    const field = cards[cardIndex][fieldIndex];
                    const info = getActionableFieldReferenceInfo({
                        keyword, cardIndex: cardIndex + 1, field,
                    });
                    if (!info) continue;
                    physical.add([keyword, cardIndex + 1, fieldIndex,
                        field.n, field.t, field.p, field.w].join('|'));
                    coordinateIds.add(info.definitionRegistry.coordinateId);
                    const source = info.definitionRegistry.selectorSource;
                    selectorSources.set(source, (selectorSources.get(source) || 0) + 1);
                }
            }
        }
        assert.equal(keywords.size, 2245);
        // CHEMID now binds to the existing CHEMISTRY_CONTROL_FULL definition namespace.
        assert.equal(physical.size, 2732);
        assert.equal(coordinateIds.size, 2731);
        assert.deepEqual(Object.fromEntries(selectorSources), {
            "operational-projection": 2526,
            "manual-semantic": 206
        });

        assert.deepEqual([...physical].filter(coordinate => aliasKeywords.has(coordinate.split('|')[0])).sort(), [...numberedAliasContract.actionable].sort());
    });

    it('rejects cross-namespace target keyword unions without branch-level bindings', function () {
        this.timeout(20000); // Loads an independent full registry to exercise corruption rejection.
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const runtime = require('../../../out/core/semantics/semanticRuntimeV2')
            .getSemanticRuntimeCatalogV2();
        const visited = new Set();
        let rejectedCoordinates = 0;
        for (const record of runtime.allReferenceRecords()) {
            if (record.operationalProjection?.ambiguous === true) continue;
            if (isCoherentReferenceTargetNamespace({ relation: record.relation })) continue;
            const lookup = keywordSchema.lookupKeywordSchema(record.field.keyword, schema);
            if (!lookup) continue;
            const field = keywordSchema.getRenderedCards(lookup.entry, lookup.activeOptions)
                [record.field.cardIndex - 1]?.[record.field.fieldIndex];
            if (!field || field.n !== record.field.fieldName || field.t !== record.field.fieldType ||
                field.p !== record.field.position || field.w !== record.field.width) continue;
            const key = [record.field.keyword, record.field.cardIndex, record.field.fieldIndex].join('|');
            if (visited.has(key)) continue;
            visited.add(key);
            const options = {
                keyword: record.field.keyword,
                cardIndex: record.field.cardIndex,
                field,
            };
            const retained = getFieldReferenceInfo(options);
            if (!retained || isCoherentReferenceTargetNamespace(retained)) continue;
            rejectedCoordinates += 1;
            assert.equal(getActionableFieldReferenceInfo(options), null, key);
        }
        assert.ok(rejectedCoordinates > 0,
            'fixture must cover cross-namespace target keyword unions');

        const forming = keywordSchema.lookupKeywordSchema('DEFINE_FORMING_CLAMP', schema);
        const clp1 = keywordSchema.getRenderedCards(forming.entry, forming.activeOptions)[0][0];
        assert.equal(getActionableFieldReferenceInfo({
            keyword: 'DEFINE_FORMING_CLAMP', cardIndex: 1, field: clp1,
        }), null);

        const sliding = keywordSchema.lookupKeywordSchema('BOUNDARY_SLIDING_PLANE', schema);
        const nsid = keywordSchema.getRenderedCards(sliding.entry, sliding.activeOptions)[0][0];
        assert.equal(nsid.n, 'NSID');
        const slidingInfo = getActionableFieldReferenceInfo({
            keyword: 'BOUNDARY_SLIDING_PLANE', cardIndex: 1, field: nsid,
        });
        assert.ok(slidingInfo);
        assert.deepEqual(slidingInfo.targetKinds, ['node-set'],
            'source-locked nodal-set correction must use the node-set namespace');
    });

    it('retains the reviewed DEFINE_FUNCTION compatibility in the curve namespace', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const lookup = keywordSchema.lookupKeywordSchema(
            'BOUNDARY_PRESCRIBED_MOTION_SET_BOX', schema,
        );
        const lcid = keywordSchema.getRenderedCards(lookup.entry, lookup.activeOptions)[0][3];
        const info = getActionableFieldReferenceInfo({
            keyword: 'BOUNDARY_PRESCRIBED_MOTION_SET_BOX', cardIndex: 1, field: lcid,
        });

        assert.equal(lcid.n, 'LCID');
        assert.ok(info.targetKinds.includes('curve'));
        assert.ok(info.targetDefinitions.includes('DEFINE_FUNCTION'));
    });

    it('classifies a concrete LOAD_BODY family field directly from Registry provenance', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const lookup = keywordSchema.lookupKeywordSchema('LOAD_BODY_Z', schema);
        const lcid = lookup.entry.c[0].find(item => item.n === 'LCID');
        const info = getRegistryApprovedFieldReferenceInfo({
            keyword: 'LOAD_BODY_Z', cardIndex: 1, field: lcid,
        });

        assert.equal(info.source, 'official-manual-definition-registry');
        assert.deepEqual(info.targetKinds, ['curve']);
        assert.deepEqual(info.targetDefinitions, ['DEFINE_CURVE']);
        assert.equal(info.definitionRegistry.familyKeyword, '*LOAD_BODY');
        assert.equal(info.definitionRegistry.familyOption, 'Z');
        assert.match(info.definitionRegistry.familyProjectionId, /^(family|operational)-projection:/);
        assert.equal(parseFieldReferenceValue('1000001', info).id, 1000001);
    });

    it('accepts exact official MAT/SECTION labels only on direct identity relations', () => {
        const records = require("../../../keywords/runtime/definitions/definition_registry.json").byKeyword.PART;
        for (const fieldName of ['MID', 'SECID', 'TMID']) {
            const record = records.find(item =>
                item.kind === 'entity-reference' && item.field.fieldName === fieldName
            );
            const info = getRegistryApprovedFieldReferenceInfo({
                keyword: 'PART',
                cardIndex: record.field.cardIndex,
                field: {
                    n: record.field.fieldName,
                    t: record.field.fieldType,
                    p: record.field.position,
                    w: record.field.width,
                },
            });
            const parsed = parseFieldReferenceValue('HS Steel', info);
            assert.equal(parsed.kind, 'label');
            assert.equal(parsed.id, 'HS Steel');
            assert.equal(parsed.idTransform, 'identity');
        }
        const load = keywordSchema.lookupKeywordSchema('LOAD_BODY_Z',
            keywordSchema.loadKeywordSchema(() => 'en'));
        const curveInfo = getRegistryApprovedFieldReferenceInfo({
            keyword: 'LOAD_BODY_Z', cardIndex: 1,
            field: load.entry.c[0].find(item => item.n === 'LCID'),
        });
        assert.equal(parseFieldReferenceValue('CURVE A', curveInfo), null);
    });

    it('rejects recognized invalid numeric references instead of treating them as material labels', () => {
        const info = {
            relation: { kind: 'entity-reference', targetKeywords: ['*MAT'], targetKinds: ['material'] },
        };
        for (const raw of ['0', '0.0', '+0', '-0.0', '1.5', '.5', '1e3', '1e309']) {
            assert.equal(parseFieldReferenceValue(raw, info), null, raw);
        }
        assert.equal(parseFieldReferenceValue('HS Steel', info).kind, 'label');
        assert.equal(parseFieldReferenceValue('1.0', info).id, 1);
        assert.equal(parseFieldReferenceValue('&MID', info).kind, 'parameter');
        assert.equal(parseFieldReferenceValue('<1+2>', info).kind, 'expression');
    });

    it('classifies MAT_024 LCSS from an official-manual rule', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const lookup = keywordSchema.lookupKeywordSchema('MAT_PIECEWISE_LINEAR_PLASTICITY', schema);
        const field = lookup.entry.c[1].find(item => item.n === 'LCSS');

        const info = getFieldReferenceInfo({
            keyword: 'MAT_PIECEWISE_LINEAR_PLASTICITY',
            cardIndex: 2,
            field,
        });

        assert.deepEqual(info.targetKinds, ['curve', 'table']);
        assert.equal(info.confidence, 'manual-explicit');
        assert.equal(info.source, 'official-manual');
        assert.match(info.ruleId, /^rule:/);
        assert.equal(info.evidence[0].page, 361);
    });

    it('classifies MAT_024_TITLE LCSS as curve or table at cardIndex 3', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const lookup = keywordSchema.lookupKeywordSchema('MAT_PIECEWISE_LINEAR_PLASTICITY_TITLE', schema);
        const field = lookup.entry.c[1].find(item => item.n === 'LCSS');

        const info = getFieldReferenceInfo({
            keyword: 'MAT_PIECEWISE_LINEAR_PLASTICITY_TITLE',
            cardIndex: 3,
            field,
        });

        assert.deepEqual(info.targetKinds, ['curve', 'table']);
        assert.equal(info.confidence, 'manual-explicit');
        assert.equal(info.source, 'official-manual');
    });

    it('activates MAT_ADD_EROSION curve references only on the manual-defined negative branch', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const lookup = keywordSchema.lookupKeywordSchema('MAT_ADD_EROSION', schema);
        const failureCard = lookup.entry.c[1];
        const sigp1 = failureCard.find(item => item.n === 'SIGP1');
        const sigvm = failureCard.find(item => item.n === 'SIGVM');

        const sigp1Info = getFieldReferenceInfo({
            keyword: 'MAT_ADD_EROSION',
            cardIndex: 2,
            field: sigp1,
        });
        const sigvmInfo = getFieldReferenceInfo({
            keyword: 'MAT_ADD_EROSION',
            cardIndex: 2,
            field: sigvm,
        });

        assert.deepEqual(sigp1Info.targetKinds, ['curve']);
        assert.equal(sigp1Info.fieldType, 'real');
        assert.equal(sigp1Info.conditional, true);
        assert.deepEqual(sigvmInfo.targetKinds, ['curve']);
        assert.equal(sigvmInfo.fieldType, 'real');
        assert.equal(parseFieldReferenceValue('31001008.0', sigp1Info), null);
        assert.equal(parseFieldReferenceValue('-31001008.0', sigp1Info).id, 31001008);
        assert.equal(parseFieldReferenceValue('2.5', sigvmInfo), null);
    });

    it('does not classify non-curve/table integer fields', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const lookup = keywordSchema.lookupKeywordSchema('MAT_PIECEWISE_LINEAR_PLASTICITY', schema);
        const field = lookup.entry.c[0].find(item => item.n === 'MID');

        const info = getFieldReferenceInfo({
            keyword: 'MAT_PIECEWISE_LINEAR_PLASTICITY',
            cardIndex: 1,
            field,
        });

        assert.equal(info, null);
    });

    it('classifies explicit DEFINE targets with the recovered native definition namespace', () => {
        const info = getFieldReferenceInfo({
            keyword: 'AIRBAG_PARTICLE',
            cardIndex: 6,
            field: { n: 'CHM' },
        });

        assert.deepEqual(info.targetKinds, ['cpm-chamber-define']);
        assert.deepEqual(info.targetDefinitions, ['DEFINE_CPM_CHAMBER']);
        assert.equal(info.source, 'official-manual');
    });

    it('maps repeated TABLE_4D TBID fields across a TITLE card shift by selector signature', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const lookup = keywordSchema.lookupKeywordSchema('DEFINE_TABLE_4D_TITLE', schema);
        const cards = keywordSchema.getRenderedCards(lookup.entry, lookup.activeOptions);
        const definitionField = cards[1][0];
        const childTableField = cards[2][1];

        assert.equal(getFieldReferenceInfo({
            keyword: 'DEFINE_TABLE_4D_TITLE',
            cardIndex: 2,
            field: definitionField,
        }), null);

        const info = getFieldReferenceInfo({
            keyword: 'DEFINE_TABLE_4D_TITLE',
            cardIndex: 3,
            field: childTableField,
        });
        assert.deepEqual(info.targetKinds, ['table']);
        assert.equal(info.source, 'official-manual');
        assert.equal(info.evidence[0].page, 2585);
        assert.equal(parseFieldReferenceValue('3001', info).id, 3001);
    });

    it('maps aliases only through one complete physical card signature', () => {
        const source = [
            { n: 'ID', t: 'integer', p: 0, w: 10 },
            { n: 'MODE', t: 'integer', p: 10, w: 10 },
        ];
        const title = [{ n: 'TITLE', t: 'string', p: 0, w: 80 }];
        const selector = {
            cardIndex: 1,
            fieldIndex: 1,
            fieldName: 'MODE',
            fieldType: 'integer',
            position: 10,
            width: 10,
        };

        assert.equal(selectorMapsToRequestedCard(
            selector,
            [source],
            [title, source],
            2,
        ), true);
        assert.equal(selectorMapsToRequestedCard(
            selector,
            [source],
            [title, source, source.map(field => ({ ...field }))],
            2,
        ), false);
    });

    it('does not infer official field semantics for unverified extra data rows', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const interaction = keywordSchema.lookupKeywordSchema('AIRBAG_INTERACTION', schema);
        const rivet = keywordSchema.lookupKeywordSchema('CONSTRAINED_RIVET', schema);

        assert.ok(manualRulesForField(
            'AIRBAG_INTERACTION',
            1,
            interaction.entry.c[0][0],
        ).some(rule => rule.kind === 'entity-reference'));
        assert.deepEqual(manualRulesForField(
            'AIRBAG_INTERACTION',
            2,
            interaction.entry.c[0][0],
        ), []);
        assert.deepEqual(manualRulesForField(
            'CONSTRAINED_RIVET',
            2,
            rivet.entry.c[0][0],
        ), []);
    });

    it('does not turn ID arithmetic fields into references', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const lookup = keywordSchema.lookupKeywordSchema('INCLUDE_TRANSFORM', schema);
        const cards = keywordSchema.getRenderedCards(lookup.entry, lookup.activeOptions);
        const match = cards.flatMap((card, cardOffset) =>
            card.map(field => ({ field, cardIndex: cardOffset + 1 }))
        ).find(item => item.field.n === 'IDFOFF');
        assert.ok(match);
        assert.equal(getFieldReferenceInfo({
            keyword: 'INCLUDE_TRANSFORM',
            cardIndex: match.cardIndex,
            field: match.field,
        }), null);
    });

    it('selects different namespaces and transforms for DEFINE_BOX_ADAPTIVE sign branches', () => {
        const schema = keywordSchema.loadKeywordSchema(() => 'en');
        const lookup = keywordSchema.lookupKeywordSchema('DEFINE_BOX_ADAPTIVE', schema);
        const field = keywordSchema.getRenderedCards(lookup.entry, lookup.activeOptions)[1]
            .find(item => item.n === 'LIDX/NDID');
        const info = getFieldReferenceInfo({
            keyword: 'DEFINE_BOX_ADAPTIVE',
            cardIndex: 2,
            field,
        });

        const positive = parseFieldReferenceValue('17', info);
        assert.equal(positive.id, 17);
        assert.deepEqual(positive.targetKinds, ['curve']);
        const negative = parseFieldReferenceValue('-17', info);
        assert.equal(negative.id, 17);
        assert.deepEqual(negative.targetKinds, ['node']);
        assert.equal(negative.idTransform, 'abs');
        assert.equal(parseFieldReferenceValue('0', info), null);
    });

    it('parses integer reference values and strips negative switch signs by default', () => {
        const positive = parseFieldReferenceValue('      1001', { allowSignedSwitch: true });
        assert.equal(positive.kind, 'numeric');
        assert.equal(positive.id, 1001);
        assert.equal(positive.raw, '1001');
        assert.equal(positive.isSignedSwitch, false);
        assert.deepEqual(positive.input, { kind: 'numeric', raw: '1001', value: 1001 });

        const negative = parseFieldReferenceValue('        -7', { allowSignedSwitch: true });
        assert.equal(negative.kind, 'numeric');
        assert.equal(negative.id, 7);
        assert.equal(negative.raw, '-7');
        assert.equal(negative.isSignedSwitch, true);
        assert.deepEqual(negative.input, { kind: 'numeric', raw: '-7', value: -7 });

        assert.equal(parseFieldReferenceValue('         0', { allowSignedSwitch: true }), null);
        assert.equal(parseFieldReferenceValue('        -7', { allowSignedSwitch: false }), null);
    });

    it('preserves parameter-controlled reference values and signed-switch form', () => {
        const parameter = parseFieldReferenceValue('     &LCSS', { allowSignedSwitch: true });
        assert.equal(parameter.kind, 'parameter');
        assert.equal(parameter.parameterName, 'LCSS');
        assert.equal(parameter.raw, '&LCSS');
        assert.equal(parameter.isSignedSwitch, false);
        assert.deepEqual(parameter.input, {
            kind: 'parameter',
            raw: '&LCSS',
            name: 'LCSS',
            negated: false,
        });

        const signedParameter = parseFieldReferenceValue('    -&LCSS', { allowSignedSwitch: true });
        assert.equal(signedParameter.kind, 'parameter');
        assert.equal(signedParameter.parameterName, 'LCSS');
        assert.equal(signedParameter.isSignedSwitch, true);
        assert.equal(parseFieldReferenceValue('-&LCSS', { allowSignedSwitch: false }), null);
    });

    it('keeps the legacy parser path isolated from product semantic rules', () => {
        const signedRealInfo = {
            allowSignedSwitch: true,
            requiresSignedSwitch: true,
            fieldType: 'real',
        };

        const parsed = parseFieldReferenceValue(' -31001008.0', signedRealInfo);
        assert.equal(parsed.kind, 'numeric');
        assert.equal(parsed.id, 31001008);
        assert.equal(parsed.raw, '-31001008.0');
        assert.equal(parsed.isSignedSwitch, true);
        assert.deepEqual(parsed.input, {
            kind: 'numeric',
            raw: '-31001008.0',
            value: -31001008,
        });
        assert.equal(parseFieldReferenceValue('  31001008.0', signedRealInfo), null);
        assert.equal(parseFieldReferenceValue('        -0.5', signedRealInfo), null);
        assert.equal(parseFieldReferenceValue('       &CID', signedRealInfo), null);
        assert.equal(parseFieldReferenceValue('      -&CID', signedRealInfo).kind, 'parameter');
    });

    it('preserves every official target keyword without prefix inference', () => {
        assert.deepEqual(referenceTargets({
            targetKinds: ['curve'],
            targetKeywords: ['*DEFINE_CURVE_FUNCTION', '*DEFINE_FUNCTION'],
        }), {
            targetKinds: ['curve'],
            targetDefinitions: ['DEFINE_CURVE_FUNCTION', 'DEFINE_FUNCTION'],
        });
    });
};
