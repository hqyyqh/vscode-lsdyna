'use strict';

const {
    assert,
    fieldData,
    buildKeywordOptionSwitchPlan,
    buildKeywordOptionViewModel,
    keywordManagerCatalogSelectorRule,
    keywordManagerInferCatalogSelectorSelections,
    buildKeywordOptionsViewState,
    optionSwitchReplacement,
    keywordManagerReplacementMatchesTarget,
    fakeDocument,
    editorFor,
    fixedCard
} = require('./optionsFixtures');

module.exports = function registerContact() {
    it('uses native Contact MPP, thermal, and A-G selector ranges', () => {
        const cards = fieldData.CONTACT_AUTOMATIC_SURFACE_TO_SURFACE.c;
        const document = fakeDocument(['*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE',
            ...cards.map((card, index) => fixedCard(card, index === 0 ? { SURFA: 1, SURFB: 2 } : {})), '*END']);
        const base = buildKeywordOptionViewModel(editorFor(document), 0, { provisional: true });
        const selectorId = values => base.controls.find(control =>
            JSON.stringify(control.choices.map(choice => choice.value)) === JSON.stringify(values))
            .controlId;
        const identityId = selectorId(['ID']);
        const mppId = selectorId(['MPP1', 'MPP2']);
        const thermalId = selectorId(['Thermal', 'T_Friction']);
        const optionalId = selectorId(['A', 'AB', 'ABC', 'ABCD', 'ABCDE', 'ABCDEF', 'ABCDEFG']);
        assert.equal(new Set([identityId, mppId, thermalId, optionalId]).size, 4);
        assert.deepEqual(base.controls.find(control => control.controlId === optionalId)
            .choices.map(value => value.value), ['A', 'AB', 'ABC', 'ABCD', 'ABCDE', 'ABCDEF', 'ABCDEFG']);

        const mpp1 = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true, draftControlState: { [mppId]: 'MPP1' },
        });
        assert.equal(mpp1.targetKeyword, '*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE_MPP');
        assert.equal(mpp1.plan.replacementRecords.length, 4);
        assert.equal(mpp1.managerCards[0].fields[0].name, 'IGNORE');
        const mpp2 = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true, draftControlState: { [mppId]: 'MPP2' },
        });
        assert.equal(mpp2.plan.replacementRecords.length, 5);

        const identified = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true, draftControlState: { [identityId]: 'ID' },
        });
        assert.equal(identified.targetKeyword, '*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE_ID');
        assert.equal(identified.plan.replacementRecords.length, 4);
        assert.deepEqual(identified.managerCards[0].fields.map(field => field.name), ['CID', 'TITLE']);
        const identifiedMpp = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true,
            draftControlState: { [identityId]: 'ID', [mppId]: 'MPP1' },
        });
        assert.equal(identifiedMpp.targetKeyword,
            '*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE_MPP_ID');
        assert.equal(identifiedMpp.plan.replacementRecords.length, 5);
        assert.equal(identifiedMpp.managerCards[0].fields[0].name, 'CID');
        assert.equal(identifiedMpp.managerCards[1].fields[0].name, 'IGNORE');

        const thermal = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true, draftControlState: { [thermalId]: 'Thermal' },
        });
        assert.equal(thermal.plan.status, 'ready');
        const thermalReplacement = optionSwitchReplacement(document, thermal, thermal);
        assert.equal(keywordManagerReplacementMatchesTarget(document, thermal, { ...thermal, inputFormProjection: { branchEvidence: 'selector' } }, thermalReplacement), true);

        const friction = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true, draftControlState: { [thermalId]: 'T_Friction' },
        });
        assert.equal(friction.plan.status, 'ready');

        const abc = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true, draftControlState: { [optionalId]: 'ABC' },
        });
        assert.equal(abc.plan.replacementRecords.length, 6);
        assert.equal(abc.managerCards.length, 6);
        assert.equal(abc.managerCards.at(-1).fields[0].name, 'IGAP');
        assert.equal(abc.controls.find(control => control.controlId === optionalId).value, 'ABC');

    });

    for (const keyword of ['CONTACT_AUTOMATIC_SURFACE_TO_SURFACE', 'CONTACT_AUTOMATIC_SINGLE_SURFACE',
        'CONTACT_AUTOMATIC_NODES_TO_SURFACE', 'CONTACT_SURFACE_TO_SURFACE']) {
        it(`round-trips protected MPP2 syntax and unified identity without shifting base fields for ${keyword}`, function () {
            this.timeout(10000);
            const cards = fieldData[keyword].c;
            const source = fakeDocument(['*' + keyword,
                ...cards.map((card, index) => fixedCard(card, index === 0 ? { [card[0].n]: 11, [card[1].n]: 22 } : {})), '*END']);
            const base = buildKeywordOptionViewModel(editorFor(source), 0, {});
            const identity = base.controls.find(c => c.choices.length === 1 && c.choices[0].value === 'ID');
            const mpp = base.controls.find(c => c.choices.some(choice => choice.value === 'MPP2'));
            const optional = base.controls.find(c => c.choices.some(choice => choice.value === 'A'));
            const build = (document, drafts = {}) => buildKeywordOptionViewModel(editorFor(document), 0,
                { draftControlState: drafts });
            const reopen = model => fakeDocument([model.targetKeyword,
                ...model.plan.replacementRecords.flatMap(r => [...r.comments, r.text]), '*END']);
            const selected = build(source, { [mpp.controlId]: 'MPP2' });
            assert.equal(selected.plan.status, 'ready', keyword + ': ' + selected.plan.reason);
            assert.equal(selected.managerCards.length, 5);
            assert.equal(new Set(selected.managerCards.map(card => card.cardId)).size, 5);
            assert.equal(selected.plan.replacementRecords[1].text[0], '&');
            assert.equal(selected.managerCards[1].fields[0].visible, false);
            assert.equal(selected.managerCards[1].fields[0].editable, false);
            assert.deepEqual(selected.plan.replacementRecords.slice(2).map(r => r.text), base.block.records.map(r => r.text));
            const replacement = optionSwitchReplacement(source, selected, selected);
            const result = { ...selected, inputFormProjection: { branchEvidence: 'selector' } };
            assert.equal(keywordManagerReplacementMatchesTarget(source, selected, result, replacement), true);
            for (const corrupted of [replacement.text.replace('&', ' '), replacement.text.replace('        11', '        99')]) {
                assert.notEqual(corrupted, replacement.text, keyword);
                assert.equal(keywordManagerReplacementMatchesTarget(source, selected, result,
                    { ...replacement, text: corrupted }), false, keyword);
            }
            const current = reopen(selected);
            assert.equal(build(current).currentControlState[mpp.controlId], 'MPP2');
            assert.equal(build(current, { [mpp.controlId]: 'MPP2' }).managerCards.length, 5);
            const mpp1 = build(current, { [mpp.controlId]: 'MPP1' });
            assert.equal(mpp1.plan.replacementRecords.length, 4);
            assert.equal(mpp1.plan.requiresLossConfirmation, false);
            const clear = build(current, { [mpp.controlId]: '' });
            assert.equal(clear.plan.replacementRecords.length, 3);
            assert.deepEqual(clear.plan.replacementRecords.map(r => r.text), base.block.records.map(r => r.text));
            const mppA = build(source, { [mpp.controlId]: 'MPP1', [optional.controlId]: 'A' });
            const observedA = build(reopen(mppA));
            assert.equal(observedA.currentControlState[mpp.controlId], 'MPP1');
            assert.equal(observedA.currentControlState[optional.controlId], 'A');
            const addSecond = build(reopen(mppA), { [mpp.controlId]: 'MPP2' });
            assert.deepEqual(addSecond.plan.replacementRecords.slice(2).map(r => r.text), mppA.plan.replacementRecords.slice(1).map(r => r.text));
            const identified = build(source, { [identity.controlId]: 'ID', [mpp.controlId]: 'MPP2' });
            assert.equal(identified.plan.replacementRecords.length, 6);
            assert.equal(identified.managerCards[0].fields[0].name, 'CID');
            assert.equal(identified.plan.replacementRecords[2].text[0], '&');
            const titleSource = fakeDocument([identified.targetKeyword.replace(/_ID$/, '_TITLE'),
                '       123Wall contact'.padEnd(80), ...identified.plan.replacementRecords.slice(1).map(r => r.text), '*END']);
            const titled = build(titleSource);
            assert.equal(titled.currentControlState[identity.controlId], 'TITLE');
            assert.equal(titled.controls.find(c => c.controlId === identity.controlId).choices.length, 1);
            assert.equal(titled.managerCards[0].fields[1].value, 'Wall contact');
            const cancelled = build(titleSource, { [identity.controlId]: '' });
            assert.equal(cancelled.plan.requiresLossConfirmation, true);
            assert.deepEqual(cancelled.plan.discardedFields.map(f => f.name), ['CID', 'TITLE']);
            const reenabled = build(titleSource, { [identity.controlId]: 'TITLE' });
            assert.equal(reenabled.targetKeyword, titled.currentKeyword);
            assert.equal(reenabled.plan.replacementRecords.length, 6);
        });
    }

    it('opens CONTACT_AUTOMATIC_SINGLE_SURFACE_ID from the EXE catalog', () => {
        const cards = fieldData.CONTACT_AUTOMATIC_SINGLE_SURFACE.c;
        const document = fakeDocument([
            '*CONTACT_AUTOMATIC_SINGLE_SURFACE_ID',
            `${String(10001).padStart(10)}Global Contact`.padEnd(80),
            ...cards.map((card, index) => fixedCard(card, index === 0 ? { SSID: 10001, SSTYP: 2 } : {})),
            '*END',
        ]);
        const model = buildKeywordOptionViewModel(editorFor(document), 0, { provisional: true });
        const identity = model.controls.find(control =>
            control.choices.map(choice => choice.value).join('|') === 'ID');
        assert.ok(model.inputFormSource);
        assert.equal(model.inputFormSourceError, '');
        assert.equal(identity.value, 'ID');
        assert.equal(model.managerCards[0].fields[0].name, 'CID');
        assert.ok(['ready', 'no-change'].includes(model.plan.status));
    });

    it('keeps MPP markers at column one in supported record formats and protects their drafts', () => {
        const writer = require('../../../out/core/edit/keywordRecordSerializer');
        const cards = fieldData.CONTACT_AUTOMATIC_SURFACE_TO_SURFACE.c;
        const standard = fakeDocument(['*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE', ...cards.map(c => fixedCard(c, {})), '*END']);
        const seed = buildKeywordOptionViewModel(editorFor(standard), 0, {});
        const mppId = seed.controls.find(c => c.choices.some(v => v.value === 'MPP2')).controlId;
        for (const [format, marker] of [['standard', ''], ['long', '+'], ['i10', '%'], ['comma', ''], ['free', '']]) {
            const rows = seed.currentLayout.records.map(record => writer.writeRecordField(
                writer.blankRecord(record.fields, format), record.fields, 0, '1', format));
            const document = fakeDocument(['*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE' + marker, ...rows, '*END']);
            const selected = buildKeywordOptionViewModel(editorFor(document), 0, { draftControlState: { [mppId]: 'MPP2' } });
            assert.equal(selected.plan.status, 'ready', format + ': ' + selected.plan.reason);
            assert.equal(selected.plan.replacementRecords[1].text[0], '&', format);
            assert.deepEqual(selected.plan.replacementRecords.slice(2).map(r => r.text), rows, format);
            const source = fakeDocument([selected.targetKeyword + marker, ...selected.plan.replacementRecords.map(r => r.text), '*END']);
            const current = buildKeywordOptionViewModel(editorFor(source), 0, {});
            assert.equal(current.currentControlState[mppId], 'MPP2', format);
            const syntax = current.managerCards[1].fields[0];
            const blocked = buildKeywordOptionViewModel(editorFor(source), 0, { fieldDrafts: { [syntax.fieldId]: '4' } });
            assert.equal(buildKeywordOptionsViewState(blocked).canApply, false, format);
            const loss = buildKeywordOptionViewModel(editorFor(source), 0, {
                draftControlState: { [mppId]: 'MPP1' },
            });
            assert.equal(loss.plan.requiresLossConfirmation, false, format);
        }
    });

    it('shrinks native Contact optional cards without inventing repeated rows', () => {
        const cards = fieldData.CONTACT_AUTOMATIC_SURFACE_TO_SURFACE.c;
        const source = fakeDocument(['*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE',
            ...cards.map((card, index) => fixedCard(card, index === 0 ? { SURFA: 1, SURFB: 2 } : {})), '*END']);
        const seed = buildKeywordOptionViewModel(editorFor(source), 0, { provisional: true });
        const id = seed.controls.find(control => control.choices.some(choice => choice.value === 'ABCDEFG')).controlId;
        const expanded = buildKeywordOptionViewModel(editorFor(source), 0, {
            provisional: true, draftControlState: { [id]: 'ABCDEF' },
        });
        assert.equal(expanded.plan.replacementRecords.length, 9);
        const reopened = fakeDocument([expanded.targetKeyword,
            ...expanded.plan.replacementRecords.flatMap(record => [...record.comments, record.text]), '*END']);
        const shrunk = buildKeywordOptionViewModel(editorFor(reopened), 0, {
            provisional: true, draftControlState: { [id]: 'ABC' },
        });
        assert.equal(shrunk.plan.status, 'ready');
        assert.equal(shrunk.plan.replacementRecords.length, 6);
        assert.equal(shrunk.managerCards.length, 6);
        const unknown = fakeDocument([expanded.targetKeyword,
            ...expanded.plan.replacementRecords.flatMap(record => [...record.comments, record.text]),
            ' '.repeat(80), ' '.repeat(80), '*END']);
        const blocked = buildKeywordOptionViewModel(editorFor(unknown), 0, {
            provisional: true, draftControlState: { [id]: 'ABC' },
        });
        assert.equal(buildKeywordOptionsViewState(blocked).canApply, false,
            'extra records without native repeat evidence must not authorize a write');
    });

    it('infers native Contact selectors after a write and reopen', () => {
        const cards = fieldData.CONTACT_AUTOMATIC_SURFACE_TO_SURFACE.c;
        const source = fakeDocument(['*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE',
            ...cards.map((card, index) => fixedCard(card, index === 0 ? { SURFA: 1, SURFB: 2 } : {})), '*END']);
        const seed = buildKeywordOptionViewModel(editorFor(source), 0, { provisional: true });
        const ids = Object.fromEntries(seed.controls.map(control => [
            control.choices.map(choice => choice.value).join('|'),
            control.controlId,
        ]));
        const mppId = ids['MPP1|MPP2'];
        const identityId = ids['ID'];
        const thermalId = ids['Thermal|T_Friction'];
        const optionalId = ids['A|AB|ABC|ABCD|ABCDE|ABCDEF|ABCDEFG'];
        const selected = buildKeywordOptionViewModel(editorFor(source), 0, {
            provisional: true,
            draftControlState: {
                [mppId]: 'MPP1',
                [optionalId]: 'ABC',
            },
        });
        assert.equal(selected.plan.status, 'ready');
        assert.equal(buildKeywordOptionsViewState(selected).hasDrafts, true);
        const replacementRecords = selected.plan.replacementRecords.map(record => ({
            ...record, comments: [...record.comments],
        }));
        const put = (recordIndex, position, width, value) => {
            const text = replacementRecords[recordIndex].text.padEnd(80);
            replacementRecords[recordIndex].text = text.slice(0, position) +
                String(value).padStart(width) + text.slice(position + width);
        };
        put(0, 0, 10, 1);       // MPP1/IGNORE
        put(2, 0, 10, 0.5);     // Base/FS; rejects a shifted MPP2 interpretation
        put(4, 0, 10, 2);       // A/SOFT
        put(5, 0, 10, 3.5);     // B/PENMAX
        put(6, 0, 10, 4);       // C/IGAP
        const reopened = fakeDocument([
            selected.targetKeyword,
            ...replacementRecords.flatMap(record => [...record.comments, record.text]),
            '*END',
        ]);
        const selectorRule = keywordManagerCatalogSelectorRule(selected.targetKeyword);
        assert.ok(selectorRule);
        const reopenedBlock = require("../../../out/extension")._internals.collectOptionSwitchBlock(reopened, 0, {});
        const reopenedGrammar = require("../../../out/extension")._internals.buildKeywordOptionSwitchPlan(
            reopened, 0, selected.targetKeyword, null, { provisional: true },
        ).currentGrammar;
        assert.deepEqual(keywordManagerInferCatalogSelectorSelections(
            selectorRule, selected.targetKeyword, reopenedGrammar, reopenedBlock,
        ), {
            [identityId]: '', [mppId]: 'MPP1', [thermalId]: '', [optionalId]: 'ABC',
        }, JSON.stringify({ blockStatus: reopenedBlock.status, blockRecords: reopenedBlock.records?.length,
            grammar: reopenedGrammar?.canonicalSectionId,
            targets: reopenedGrammar?.targets?.map(target => [target.spelling,
                target.layouts?.map(layout => [layout.postCount, layout.layout.records.length])]) }, null, 2));
        const inferred = buildKeywordOptionViewModel(editorFor(reopened), 0, { provisional: true });
        assert.deepEqual(inferred.resolvedTargetState, {
            [identityId]: '',
            [mppId]: 'MPP1',
            [thermalId]: '',
            [optionalId]: 'ABC',
        });
        assert.deepEqual(inferred.draftControlState, {});
        assert.equal(buildKeywordOptionsViewState(inferred).hasDrafts, false);
        assert.deepEqual(Object.fromEntries(inferred.controls.map(control => [
            control.controlId, control.value,
        ])), {
            [identityId]: '',
            [mppId]: 'MPP1',
            [thermalId]: '',
            [optionalId]: 'ABC',
        });
        assert.equal(inferred.plan.status, 'no-change');
    });
};
