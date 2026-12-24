'use strict';
const assert = require('node:assert/strict');
const { fakeDoc } = require('../support/helpers');
const schemaApi = require('../../out/core/keywordSchema');
const validator = require('../../out/core/parser/keywordValidator');
const { isKnownKeywordName, suggestSimilarKeywords } = require('../../out/core/keywordSuggest');
const { classifyManualMatch } = require('../../out/core/manualMatch');

const cases = [
    ['CONTACT_AUTOMATIC_SINGLE_SURFACE_MPP_ID', 'CONTACT_AUTOMATIC_SINGLE_SURFACE', ['MPP', 'ID']],
    ['CONTACT_TIED_SHELL_EDGE_TO_SURFACE_ID_OFFSET', 'CONTACT_TIED_SHELL_EDGE_TO_SURFACE_OFFSET', ['ID']],
    ['CONTACT_MPP_TIED_SHELL_EDGE_TO_SURFACE_ID_BEAM_OFFSET', 'CONTACT_TIED_SHELL_EDGE_TO_SURFACE_BEAM_OFFSET', ['ID', 'MPP']],
    ['CONTACT_ID_TIED_NODES_TO_SURFACE_CONSTRAINED_OFFSET', 'CONTACT_TIED_NODES_TO_SURFACE_CONSTRAINED_OFFSET', ['ID']],
    ['PARAMETER_NOECHO_LOCAL_MUTABLE', 'PARAMETER', ['LOCAL', 'MUTABLE', 'NOECHO']],
];

describe('keyword line extensions', () => {
    it('accepts the first token of every generated snippet without relying on snippet registration', () => {
        const { classifyKeywordLine } = require('../../out/core/parser/keywordLine');
        const { setKnownKeywordSnippets } = require('../../out/core/keywordRecognition');
        setKnownKeywordSnippets(new Set());
        for (const {body} of Object.values(require('../../snippets/lsdyna.json'))) {
            const token = classifyKeywordLine(body[0]).rawKeyword;
            assert.ok(isKnownKeywordName(token), body[0]);
        }
    });

    it('keeps header arguments off the first physical ID or JOBID record', () => {
        const { globalInputFormatFromKeywordLine } = require('../../out/core/parser/inputFormat');
        const snippets = require('../../snippets/lsdyna.json');
        for (const [name, fields] of [['KEYWORD_ID', ['PROJECT', 'NUM', 'STAGE']], ['KEYWORD_JOBID', ['JOBNAME']]]) {
            const lookup = schemaApi.lookupKeywordSchema(name);
            assert.deepEqual(lookup.entry.c.map(card => card.map(field => field.n)), [fields]);
            const context = { keywordText: '*' + name, currentText: 'example', dataLineOrdinal: 1,
                observedDataLines: ['example'], globalInputFormat: 'standard' };
            const schema = schemaApi.loadKeywordSchema();
            assert.deepEqual(schemaApi.resolveCardFromContext(context, schema).cardInfo.card.map(f => f.n), fields);
            assert.equal(schemaApi.resolveCardFromContext(context, schema, null, 'cell-edit').status, 'unsupported');
            assert.equal(classifyManualMatch(name, 'KEYWORD'), 'section');
            assert.equal(globalInputFormatFromKeywordLine('*' + name + ' LONG=Y'), 'long');
            assert.equal(globalInputFormatFromKeywordLine('*' + name.toLowerCase() + ',I10=Y'), 'i10');
            assert.equal(snippets['*' + name].body[0], '*' + name);
            assert.doesNotMatch(snippets['*' + name].body.join(' '), /memory/i);
            assert.equal(isKnownKeywordName('KEYWORD_' + name), false);
        }
        assert.equal(globalInputFormatFromKeywordLine('*KEYWORD_UNKNOWN LONG=Y'), 'standard');
    });

    it('shows line parameters once and leaves the data-card manager closed for extensions', async () => {
        const { LsdynaFieldHoverProvider } = require('../../out/extension')._internals;
        const provider = new LsdynaFieldHoverProvider();
        for (const [name, values] of [['CASE_BEGIN_0042', ['0042']], ['CASE_END_0042', ['0042']],
            ['CONTROL_SUBCYCLE_16_4', ['K = 16', 'L = 4']], ['KEYWORD_ID', ['PROJECT', 'NUM', 'STAGE']]]) {
            const hover = await provider.provideDetailedHover(fakeDoc('*' + name + '\n*END'), { line: 0, character: 2 });
            const text = hover.contents.map(item => item.value).join('\n');
            const body = text.split('\n').filter(line => !line.includes('command:') && !line.includes(name)).join('\n');
            for (const value of values) assert.equal(body.split(value).length, 2, text);
            assert.doesNotMatch(text, /lsdynaChooseKeywordOptions|MEMORY2|SCID1|unknown keyword|未知关键字/i);
        }
    });

    it('retains subcase digits and subcycle arguments without inheriting data rows', () => {
        const { keywordExtension, hasExistingKeywordBinding, manualSections } = require('../../out/core/keywordRecognition');
        const { resolveKeywordCategory } = require('../../out/core/keywordCategory');
        assert.equal(keywordExtension('*case_begin_001+').id, '001');
        assert.equal(keywordExtension('CONTROL_SUBCYCLE_16').l, '1');
        for (const [name, section] of [['CASE_BEGIN_42', 'CASE'], ['CASE_END_42', 'CASE'],
            ['CONTROL_SUBCYCLE_16_4', 'CONTROL_SUBCYCLE'], ...manualSections]) {
            assert.ok(isKnownKeywordName(name), name);
            assert.equal(hasExistingKeywordBinding(name), false, name);
            assert.equal(classifyManualMatch(name, section), name === section ? 'exact' : 'section', name);
            assert.equal(resolveKeywordCategory(name).primaryCategory, name.split('_')[0], name);
        }
        for (const name of ['CASE_42', 'CASE_BEGIN_ABC', 'CASE_END_1_X', 'CASE_BEGIN_1++',
            'KEYWORD_ID%%', 'CONTROL_SUBCYCLE_1_1--', 'CONTROL_SUBCYCLE_3_1',
            'CONTROL_SUBCYCLE_4_8', 'DEFINE_TABLE_99D', 'SET_TSHELL_GENERAL_UNKNOWN']) assert.ok(!isKnownKeywordName(name), name);
        validator.init(new Set(['NODE', 'END']));
        const doc = fakeDoc('*CASE_BEGIN_5\n*CASE_BEGIN_3\n*NODE CID=5\n*CASE_END_5\n*CASE_END_3\n*CONTROL_SUBCYCLE_4_8\n*END\n*BAD');
        assert.deepEqual(validator.collectKeywordValidationDiagnostics(doc).map(d => d.code), ['invalid-subcycle']);
    });
});

describe('shared keyword recognition', () => {
    it('recognizes verified native input names without inferring suffix combinations', () => {
        for (const name of ['EM_CIRCUIT_SOURCE_TITLE', 'EM_EOS_PERMEABILITY_TITLE', 'ICFD_MODEL_POROUS_TITLE',
            'IGA_1D_BREP_TITLE', 'IGA_2D_BREP_TITLE', 'INTERFACE_DE_HBOND_ID', 'INTERFACE_DE_HBOND_TITLE',
            'ALE_STRUCTURED_MESH_CONTROL_POINTS_ID', 'ELEMENT_SOLID_H64_TITLE', 'ALE_AMBIENT_HYDROSTATIC_ID']) {
            assert.equal(isKnownKeywordName('*' + name.toLowerCase()), true, name);
            assert.equal(suggestSimilarKeywords(name).tier, 'none');
            const unknown = spelling => validator.collectKeywordValidationDiagnostics(fakeDoc('*' + spelling + '\n*END'), () => false)
                .some(item => item.code === 'unknown-keyword');
            assert.equal(unknown(name), false, name);
            assert.equal(unknown(name + '_UNKNOWN'), true);
        }
    });

    it('covers the complete accepted evidence through the product name entry point', () => {
        const evidence = require('../../keywords/authoring/engineering/nativeFileNames.json');
        const { keywordDataPath } = require('../../out/core/keywordDataPath');
        const names = require(keywordDataPath('engineering/nativeFileNames.json'));
        assert.deepEqual(names, [...new Set(names)].sort());
        for (const group of evidence.accepted)
            for (const name of group.keywords) assert.equal(isKnownKeywordName(name), true, name);
        for (const rejected of evidence.rejected) assert.ok(!names.includes(rejected), rejected);
        assert.equal(evidence.normalizedOutput.INTERFACE_DE_HBOND_TITLE, '*INTERFACE_DE_HBOND_ID');
    });

    it('recognizes attached input-format markers and validates slash spellings', () => {
        validator.init(new Set(['NODE', 'END']));
        for (const name of ['CONSTRAINED_JOINT_REVOLUTE_ID', 'MAT_054/055_TITLE', 'MAT_3-PARAMETER_BARLAT_TITLE'])
            for (const marker of ['', '+', '%', '-']) {
                const diagnostics = spelling => validator.collectKeywordValidationDiagnostics(fakeDoc('*' + spelling + '\n*END'), () => false)
                    .filter(diagnostic => diagnostic.code === 'unknown-keyword');
                assert.equal(isKnownKeywordName(name + marker), true, name + marker);
                assert.equal(diagnostics(name + marker).length, 0, name + marker);
                assert.equal(diagnostics(name + '_UNKNOWN' + marker).length, 1, name + marker);
            }
        for (const name of ['CONSTRAINED_JOINT_REVOLUTE_ID++', 'MAT_054/055_TITLE%%', 'MAT_034_TITLE--'])
            assert.equal(isKnownKeywordName(name), false, name);
    });
    it('recognizes the exact names in other native reader catalogs without granting suffix write permission', () => {
        const {keywordDataPath} = require('../../out/core/keywordDataPath');
        const native = require("../../out/core/semantics/catalogNativeFileLayout");
        for (const file of ['lspp-batch-fixed-readers.json', 'lspp-conditional-layout-readers.json',
            'lspp-occurrence-readers.json', 'lspp-ordinal-conditional-readers.json', 'lspp-ordinal-file-readers.json', 'lspp-tail-repeat-readers.json']) {
            const source = require(keywordDataPath('native-readers/' + file));
            assert.equal(source.sourceSha256, native.NATIVE_FILE_SOURCE);
            for (const name of Object.keys(source.bindings).filter(name => /_(ID|TITLE|MPP)$/.test(name))) {
                assert.equal(isKnownKeywordName(name), true, name);
                assert.equal(validator.builtInKeywordMatches(name), true, name);
                assert.equal(isKnownKeywordName(name + '_UNKNOWN'), false, name);
            }
        }
        for (const name of ['BOUNDARY_AMBIENT_ID', 'DATABASE_FREQUENCY_BINARY_D3SPCM_ID'])
            assert.equal(native.isVerifiedNativeSpelling(name), false, name);
    });
    it('recognizes every verified native spelling without granting a schema or edit permission', () => {
        const { keywordDataPath } = require('../../out/core/keywordDataPath');
        const native = require("../../out/core/semantics/catalogNativeFileLayout");
        const schema = schemaApi.loadKeywordSchema();
        validator.init(new Set(['NODE', 'END']));
        let checked = 0;
        for (const file of ['lspp-spelling-file-readers.json', 'lspp-contact-id-mpp-fixed-readers.json', 'lspp-contact-mpp-tail-readers.json', 'lspp-suffix-fixed-readers.json']) {
            const source = require(keywordDataPath('native-readers/' + file));
            assert.equal(source.sourceSha256, native.NATIVE_FILE_SOURCE);
            for (const name of Object.keys(source.bindings)) {
                const before = schemaApi.lookupKeywordSchema(name, schema);
                assert.equal(validator.builtInKeywordMatches(name, schema), true, name);
                assert.equal(isKnownKeywordName('*' + name.toLowerCase()), true, name);
                assert.equal(suggestSimilarKeywords(name).tier, 'none', name);
                const diagnostics = validator.collectKeywordValidationDiagnostics(fakeDoc('*' + name + '\n*END'), () => false);
                assert.equal(diagnostics.filter(d => d.code === 'unknown-keyword').length, 0, name);
                assert.deepEqual(schemaApi.lookupKeywordSchema(name, schema), before, name);
                assert.equal(native.isVerifiedNativeSpelling(name + '_UNKNOWN'), false, name);
                checked++;
            }
            for (const name of Object.keys(source.gaps || {})) {
                if (!source.bindings[name]) assert.equal(native.isVerifiedNativeSpelling(name), false, name);
            }
            const identity = source.sourceSha256;
            try {
                source.sourceSha256 = 'unverified';
                const exclusive = Object.keys(source.bindings).find(name => !native.isVerifiedNativeSpelling(name));
                assert.ok(exclusive, file);
            } finally { source.sourceSha256 = identity; }
        }
        assert.ok(checked >= 516, String(checked));
        for (const name of ['CONSTRAINED_JOINT_REVOLUTE_ID', 'CONSTRAINED_JOINT_CYLINDRICAL_ID', 'SET_SHELL_TITLE']) {
            assert.equal(schemaApi.lookupKeywordSchema(name, schema), null);
            assert.equal(native.nativeSpellingBinding(name).displayOnly, true);
            assert.equal(require('../../out/core/semantics/nativeFieldResolution').nativeFieldDisplayOnly(name), true);
            assert.equal(isKnownKeywordName(name, { candidates: ['NODE'] }), false);
        }
    });

    it('agrees across schema, diagnostics, spelling suggestions and manual relationships', () => {
        const schema = schemaApi.loadKeywordSchema();
        validator.init(new Set(['NODE', 'END']));
        for (const [name, canonical, options] of cases) {
            const lookup = schemaApi.lookupKeywordSchema(name, schema);
            assert.ok(lookup, name);
            assert.equal(lookup.canonicalName, canonical, name);
            assert.deepEqual([...lookup.activeOptions].sort(), [...options].sort(), name);
            assert.equal(validator.builtInKeywordMatches(name, schema), true, name);
            assert.equal(isKnownKeywordName(name), true, name);
            assert.equal(suggestSimilarKeywords(name).tier, 'none', name);
            assert.equal(classifyManualMatch(name, canonical), 'section', name);
            const diagnostics = validator.collectKeywordValidationDiagnostics(fakeDoc('*' + name + '\n*END'), () => false);
            assert.equal(diagnostics.filter(item => item.code === 'unknown-keyword').length, 0, name);
        }
    });

    it('applies CONTACT option ordering across catalog families, without a spelling whitelist', () => {
        const schema = schemaApi.loadKeywordSchema();
        let checked = 0;
        for (const [name, entry] of Object.entries(schema)) {
            if (!name.startsWith('CONTACT_') || name.startsWith('CONTACT_2D') || entry.x ||
                !entry.o?.some(option => option.n === 'ID' && option.to > 0) ||
                !entry.o?.some(option => option.n === 'MPP' && option.to > 0)) continue;
            const reordered = 'CONTACT_ID_' + name.slice('CONTACT_'.length) + '_MPP';
            const lookup = schemaApi.lookupKeywordSchema(reordered, schema);
            assert.ok(lookup, reordered);
            assert.equal(lookup.canonicalName, name, reordered);
            assert.deepEqual([...lookup.activeOptions].sort(), ['ID', 'MPP'], reordered);
            checked++;
        }
        assert.ok(checked > 30, String(checked));
    });

    it('rejects duplicates, incompatible combinations, unknown options and broken compound tokens', () => {
        const schema = schemaApi.loadKeywordSchema();
        for (const name of [
            'CONTACT_AUTOMATIC_SINGLE_SURFACE_ID_ID',
            'CONTACT_AUTOMATIC_SINGLE_SURFACE_MPP_MPP',
            'CONTACT_AUTOMATIC_SINGLE_SURFACE_ID_UNKNOWN',
            'CONTACT_AUTOMATIC_SINGLE_SURFACE_ID_OFFSET',
            'CONTACT_TIED_SHELL_EDGE_TO_SURFACE_OFFSET_BEAM_ID',
            'CONTACT_TIED_ID_SHELL_EDGE_TO_SURFACE_OFFSET',
            'CONTACT_TIED_SHELL_EDGE_TO_SURFACE_ID_OFFSET_CONSTRAINED_OFFSET',
            'CONTACT_2D_ID_UNKNOWN', 'CONTACT_AUTOMATIC_SINGLE_SURFACE_ID_A',
            'PARAMETER_LOCAL_LOCAL', 'MAT_024_TITLE_TITLE', 'MAT_024_', '**NODE',
        ]) {
            assert.equal(schemaApi.lookupKeywordSchema(name, schema), null, name);
            assert.equal(validator.builtInKeywordMatches(name, schema), false, name);
            assert.equal(isKnownKeywordName(name), false, name);
            assert.equal(classifyManualMatch(name, 'CONTACT_TIED_SHELL_EDGE_TO_SURFACE'), 'approximate', name);
        }
    });

    it('keeps keyword Hover, physical fields and incomplete-form edit restrictions consistent', async function () {
        this.timeout(30000);
        const { LsdynaFieldHoverProvider, buildKeywordOptionViewModel } = require('../../out/extension')._internals;
        const provider = new LsdynaFieldHoverProvider();
        for (const name of ['CONTACT_TIED_SHELL_EDGE_TO_SURFACE_ID_OFFSET', 'CONTACT_TIED_SHELL_EDGE_TO_SURFACE_OFFSET_ID']) {
            const document = fakeDoc('*' + name + '\n' + '1'.padStart(10) + ' contact\n' +
                Array(8).fill('1'.padStart(10)).join('') + '\n*END');
            const hover = await provider.provideDetailedHover(document, { line: 0, character: 2 });
            const text = hover.contents.map(item => item.value).join('\n');
            assert.ok(text.includes('CID') && text.includes('SURFA'), name);
            assert.ok(!text.includes('Unknown keyword') && !text.includes('未知关键字'), name);
            assert.deepEqual(schemaApi.getCardInfoForDocumentLine(document, 2).card.map(field => field.n),
                ['SURFA', 'SURFB', 'SURFATYP', 'SURFBTYP', 'SABOXID', 'SBBOXID', 'SAPR', 'SBPR']);
            const model = buildKeywordOptionViewModel({ document, selection: { active: { line: 0, character: 0 } } }, 0, {});
            assert.equal(model.plan.status, 'blocked'); // Name recognition does not validate a truncated contact block.
        }
    });

    it('uses the provided schema identity and does not retain a stale contact catalog', () => {
        const a = { CONTACT_EXAMPLE_OFFSET: { c: [], o: [{ n: 'ID', to: 1, c: [] }] } };
        const b = { CONTACT_EXAMPLE: { c: [] } };
        assert.ok(schemaApi.lookupKeywordSchema('CONTACT_ID_EXAMPLE_OFFSET', a));
        assert.equal(schemaApi.lookupKeywordSchema('CONTACT_ID_EXAMPLE_OFFSET', b), null);
    });
});
