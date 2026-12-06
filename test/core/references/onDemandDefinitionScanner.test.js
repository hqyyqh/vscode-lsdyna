const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildProjectIndex } = require('../../../src/core/project/projectIndexer');
const { buildProjectReferenceIndex } = require('../../../src/core/references/projectReferenceIndex');
const { queryIndexedEntityId } = require('../../../src/core/references/indexedEntityQuery');
const {
    definitionRecordMode,
    fixedCandidateWidths,
    globalInputFormatFromKeywordLine,
    keywordInputFormat,
    mergeOnDemandDefinitions,
    parseOnDemandIdCandidates,
    queryOnDemandDefinitionAtPosition,
    runtimeDefinitionKeywords,
    scanOnDemandDefinitions,
    selectOnDemandDefinitionDescriptors,
} = require('../../../out/core/references/onDemandDefinitionScanner');
const familyScannerHandoff = require("../../../keywords/sources/semantic-inputs/family_definition_scanner_handoff.json");

const NODE_DESCRIPTOR = {
    keyword: 'NODE',
    target: 'NODE',
    targetKind: 'node',
    cardIndex: 1,
    fieldIndex: 0,
    fieldName: 'NID',
    fieldType: 'integer',
    position: 0,
    width: 8,
    ruleId: 'rule:node',
    evidenceIds: ['evidence:node'],
};

const TEST_DEFINITION_KEYWORDS = {
    onDemand: { NODE: NODE_DESCRIPTOR },
};

describe('onDemandDefinitionScanner', () => {
    it('reads the contact ID from the heading and the part set ID after its title', () => {
        for (const [keyword, lines, ordinal, kind] of [
            ['CONTACT_AUTOMATIC_GENERAL_ID', ['8000202   AutomaticGeneral_for_Bolt_NullBeam', '   8000202                   2'], 0, 'contact'],
            ['SET_PART_ADD_TITLE', ['SET_NullBeam_for_AutoGel', '   8000202'], 1, 'part-set'],
        ]) {
            const descriptor = runtimeDefinitionKeywords().onDemand[keyword];
            assert.ok(descriptor, keyword);
            assert.equal(descriptor.targetKind, kind);
            assert.equal(descriptor.dataRecordOrdinal, ordinal);
            assert.equal(parseOnDemandIdCandidates(lines[ordinal], descriptor)[0].input.value, 8000202);
        }
    });
    it('reads declared non-first identity fields in standard, long and comma records', () => {
        const descriptor = runtimeDefinitionKeywords().onDemand.DEFINE_DE_MESH_BEAM;
        assert.equal(descriptor.fieldIndex, 5);
        for (const [formatMode, line, start] of [
            ['standard', ' '.repeat(50) + '42'.padStart(10), 58],
            ['long', ' '.repeat(100) + '42'.padStart(20), 118],
            ['standard', '0,0,0,0,0,42', 10],
        ]) {
            const candidate = parseOnDemandIdCandidates(line, descriptor, { formatMode })[0];
            assert.equal(candidate.input.value, 42);
            assert.equal(candidate.startCharacter, start);
        }
    });
    describe('occurrence coverage from disk', () => {
        let root;
        beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'lsdyna-on-demand-occurrences-')); });
        afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

        it('navigates to distinct contact and set definitions with the same ID in an include', async () => {
            const main = path.join(root, 'main.k'), deck = path.join(root, 'contact.k');
            fs.writeFileSync(main, '*KEYWORD\n*INCLUDE\ncontact.k\n*END\n');
            for (const cid of [8000202, 8000203]) {
                fs.writeFileSync(deck, [
                    '*CONTACT_AUTOMATIC_GENERAL_ID', cid + '   AutomaticGeneral_for_Bolt_NullBeam',
                    '   8000202                   2                                       0         0',
                    '       0.2                                                 0',
                    '         5         5                            1.        1.        1.        1.',
                    '         1       0.1               1.025        0.         0         0         0',
                    '        0.         0         0         1         0         0        0.        0.',
                    '                   1        0.        0.                            0.',
                    '*SET_PART_ADD_TITLE', 'SET_NullBeam_for_AutoGel', '   8000202',
                    '  27999990  28999990  29999990  49999990  57999990  62999990  84999990',
                ].join('\n'));
                const snapshot = await buildProjectIndex(main);
                const definitions = async (id, targetKind) => (await queryIndexedEntityId({ snapshot, id, targetKind }))
                    .locations.filter(location => location.role === 'definition');
                const contact = await definitions(cid, 'contact');
                assert.equal(contact[0]?.entityName, 'AutomaticGeneral_for_Bolt_NullBeam');
                assert.deepEqual(contact.map(row => [row.line, row.startCharacter, row.endCharacter]), [[1, 0, 7]]);
                assert.deepEqual((await definitions(8000202, 'part-set')).map(row => row.line), [10]);
                if (cid !== 8000202) assert.deepEqual(await definitions(8000202, 'contact'), []);
            }
        });

        it('indexes contact option cards and plain part sets without claiming body IDs or numeric titles', async () => {
            const deck = path.join(root, 'variants.k');
            const cases = [
                ['CONTACT_AUTOMATIC_GENERAL_EDGEONLY_ID', 'contact', true],
                ['CONTACT_AUTOMATIC_NODES_TO_SURFACE_ID', 'contact', true],
                ['CONTACT_AUTOMATIC_SURFACE_TO_SURFACE_ID', 'contact', true],
                ['CONTACT_AUTOMATIC_GENERAL_ID_MPP', 'contact', true],
                ['CONTACT_AUTOMATIC_GENERAL_MPP_ID', 'contact', true],
                ['CONTACT_AUTOMATIC_GENERAL', 'contact', false],
                ['CONTACT_AUTOMATIC_GENERAL_TITLE', 'contact', true],
                ['CONTACT_COUPLING_TITLE', 'contact', false],
                ['CONTACT_AUTOMATIC_ONE_WAY_SURFACE_TO_SURFACE_THERMAL_TITLE', 'contact', true],
                ['SET_PART_ADD', 'part-set', true],
            ];
            const lines = ['*KEYWORD'];
            const rows = cases.map(([keyword, , expected], i) => {
                lines.push('*' + keyword, '$ header');
                const row = lines.length;
                lines.push(String(8100010 + i).padStart(10) + (keyword.startsWith('CONTACT_') && expected ? 'Contact heading' : ''),
                    '   9100000                   2');
                return row;
            });
            fs.writeFileSync(deck, lines.concat('*END').join('\n'));
            const snapshot = await buildProjectIndex(deck);
            for (const [i, [keyword, targetKind, expected]] of cases.entries()) {
                const result = await queryIndexedEntityId({ snapshot, id: 8100010 + i, targetKind });
                assert.deepEqual(result.locations.filter(row => row.role === 'definition').map(row => row.line),
                    expected ? [rows[i]] : [], keyword);
            }
            const bodyId = await queryIndexedEntityId({ snapshot, id: 9100000, targetKind: 'contact' });
            assert.deepEqual(bodyId.locations.filter(row => row.role === 'definition'), []);
        });

        it('finds owning IDs on non-contact headers and skips supplemental material references', async () => {
            const file = path.join(root, 'headers.k'), lines = ['*KEYWORD'], expected = [];
            for (const [base, kind] of [
                ['MAT_000', 'material'], ['SECTION_SHELL_THERMAL', 'section'],
                ['SET_2D_SEGMENT', 'segment-set'], ['HOURGLASS', 'hourglass'],
                ['MAT_PML_ANISOTROPIC_ELASTIC', 'material'], ['SET_BOX', 'box-set'],
                ['SET_POINT_LIST', 'point-set'], ['SET_PERI_LAMINATE', 'peri-laminate-set'],
                ['DEFINE_BOX_ADAPTIVE_LOCAL', 'box'], ['DEFINE_COORDINATE_SYSTEM_IGES', 'coordinate-system'],
                ['DEFINE_CURVE_TRIM', 'trim-curve'], ['DEFINE_CURVE_TRIM_2D', 'trim-curve'],
                ['DEFINE_CURVE_TRIM_3D', 'trim-curve'], ['DEFINE_CURVE_TRIM_NEW', 'trim-curve'],
                ['DEFINE_CONNECTION_PROPERTIES', 'connection'], ['DEFINE_FILTER', 'filter'],
            ]) {
                for (const suffix of ['', '_TITLE']) {
                    const id = 8300000 + expected.length, keyword = base + suffix;
                    lines.push('*' + keyword, '$ ID header');
                    if (suffix) lines.push('8300999');
                    expected.push({ id, kind, keyword, line: lines.length });
                    lines.push(String(id).padStart(10));
                }
            }
            lines.push('*MAT_ADD_EROSION', '   8300000', '*END');
            fs.writeFileSync(file, lines.join('\n'));
            const snapshot = await buildProjectIndex(file);
            for (const { id, kind, keyword, line } of expected) {
                const result = await queryIndexedEntityId({ snapshot, id, targetKind: kind });
                assert.deepEqual(result.locations.filter(row => row.role === 'definition')
                    .map(row => [row.line, row.startCharacter, row.endCharacter]), [[line, 3, 10]], keyword);
            }
        });

        it('keeps the ISPG coupling definition separate from the part and surface fields', async () => {
            const file = path.join(root, 'coupling.k');
            fs.writeFileSync(file, ['*DEFINE_ISPG_TO_SURFACE_COUPLING_TITLE', '8800001',
                '   8800001   8800002         0         0   8800003', '*END'].join('\n'));
            const snapshot = await buildProjectIndex(file);
            for (const id of [8800001, 8800002, 8800003]) {
                const r = await queryIndexedEntityId({ snapshot, targetKind: 'ispg-surface-coupling', id });
                assert.deepEqual(r.locations.filter(x => x.role === 'definition').map(x => [x.line, x.startCharacter, x.endCharacter]),
                    id === 8800003 ? [[2, 43, 50]] : []);
            }
        });

        it('separates a trim curve number from a load curve and a numeric TITLE', async () => {
            const file = path.join(root, 'trim.k');
            fs.writeFileSync(file, ['*DEFINE_CURVE', '   8800001', '0,0', '1,1',
                '*DEFINE_CURVE_TRIM_NEW_TITLE', '8800001', '   8800002         1', '*END'].join('\n'));
            const snapshot = await buildProjectIndex(file);
            for (const [id, targetKind, lines] of [[8800001, 'curve', [1]], [8800001, 'trim-curve', []],
                [8800002, 'trim-curve', [6]], [8800002, 'curve', []]]) {
                const result = await queryIndexedEntityId({ snapshot, id, targetKind });
                assert.deepEqual(result.locations.filter(row => row.role === 'definition').map(row => row.line), lines);
            }
        });

        it('distinguishes wall, interface, EOS and strength IDs from same-number body fields', async () => {
            const file = path.join(root, 'owners.k');
            const cases = [
                ['RIGIDWALL_PLANAR_ID', 'rigidwall'], ['INTERFACE_DE_HBOND', 'interface-id'],
                ['EFV_EOS_004', 'efv-eos'], ['EFV_STRENGTH_004', 'efv-strength'],
                ['AIRBAG_ADIABATIC_GAS_MODEL_ID', 'airbag-id'], ['EFV_FAILURE_004', 'efv-failure'],
                ['BOUNDARY_PWP_NODE_ID', 'pore-pressure-boundary'],
            ];
            const lines = cases.flatMap(([keyword]) => ['*' + keyword, '   8000202', '   8000203']);
            fs.writeFileSync(file, lines.concat('*RIGIDWALL_PLANAR', '   8000202',
                '*AIRBAG_REFERENCE_GEOMETRY_ID', '   8000202', '*BOUNDARY_PWP_NODE', '   8000202',
                '*INTERFACE_COMPONENT_NODE', '   8000202', '*END').join('\n'));
            const snapshot = await buildProjectIndex(file);
            for (const [i, [, targetKind]] of cases.entries()) {
                const result = await queryIndexedEntityId({ snapshot, id: 8000202, targetKind });
                assert.deepEqual(result.locations.filter(row => row.role === 'definition')
                    .map(row => [row.line, row.startCharacter, row.endCharacter]), [[3 * i + 1, 3, 10]]);
                const body = await queryIndexedEntityId({ snapshot, id: 8000203, targetKind });
                assert.deepEqual(body.locations.filter(row => row.role === 'definition'), []);
            }
        });

        it('skips numeric titles and member rows on native set aliases', async () => {
            const file = path.join(root, 'native-sets.k');
            fs.writeFileSync(file, ['*SET_NODES_LIST_TITLE', '8100001', '$ header', '   8100002',
                '   8100003', '*SET_SEGMENT_N8_TITLE', '8100001', '   8100002', '   8100003', '*END'].join('\n'));
            const snapshot = await buildProjectIndex(file);
            for (const [kind, line] of [['node-set', 3], ['segment-set', 7]]) {
                for (const id of [8100001, 8100002, 8100003]) {
                    const r = await queryIndexedEntityId({ snapshot, targetKind: kind, id });
                    assert.deepEqual(r.locations.filter(x => x.role === 'definition')
                        .map(x => [x.line, x.startCharacter, x.endCharacter]), id === 8100002 ? [[line, 3, 10]] : []);
                }
            }
        });

        it('respects the MPP card before BAGID and optional joint IDs in either order', async () => {
            const file = path.join(root, 'options.k');
            fs.writeFileSync(file, ['*AIRBAG_PARTICLE_MPP_DECOMPOSITION_TITLE_JET_TIME', '   8000010',
                '   8000011Bag heading', '*CONSTRAINED_JOINT_REVOLUTE_LOCAL_FAILURE_ID', '   8000010',
                '*CONSTRAINED_JOINT_COOR_REVOLUTE_ID_FAILURE_LOCAL', '   8000010',
                '*CONSTRAINED_JOINT_REVOLUTE_FAILURE', '   8000010', '*AIRBAG_PARTICLE_MPP_INFLATION_ID',
                '   8000010', '   8000012Bag heading', '*END'].join('\n'));
            const snapshot = await buildProjectIndex(file);
            for (const [id, targetKind, lines] of [[8000010, 'airbag-id', []], [8000011, 'airbag-id', [2]],
                [8000012, 'airbag-id', [11]], [8000010, 'joint', [4, 6]]]) {
                const r = await queryIndexedEntityId({ snapshot, id, targetKind });
                assert.deepEqual(r.locations.filter(x => x.role === 'definition').map(x => x.line), lines);
            }
        });

        it('reads the adiabatic airbag TITLE alias ID and heading on the same row', async () => {
            const file = path.join(root, 'airbag.k');
            fs.writeFileSync(file, ['*AIRBAG_ADIABATIC_GAS_MODEL_TITLE', '   8500123Airbag example',
                '   8500124', '*END'].join('\n'));
            const snapshot = await buildProjectIndex(file);
            for (const [id, expected] of [[8500123, [[1, 3, 10]]], [8500124, []]]) {
                const result = await queryIndexedEntityId({ snapshot, targetKind: 'airbag-id', id });
                assert.deepEqual(result.locations.filter(x => x.role === 'definition')
                    .map(x => [x.line, x.startCharacter, x.endCharacter]), expected);
            }
        });

        it('reads only the optional cross-section identification card', async () => {
            const file = path.join(root, 'sections.k');
            fs.writeFileSync(file, ['*DATABASE_CROSS_SECTION_PLANE_ID', '   8500201Plane',
                '   8500202', '*DATABASE_CROSS_SECTION_SET_ID', '   8500201Set', '   8500202',
                '*DATABASE_CROSS_SECTION_SET', '   8500202', '*END'].join('\n'));
            const snapshot = await buildProjectIndex(file);
            for (const [id, expected] of [[8500201, [1, 4]], [8500202, []]]) {
                const result = await queryIndexedEntityId({ snapshot, targetKind: 'database-cross-section', id });
                assert.deepEqual(result.locations.filter(x => x.role === 'definition').map(x => x.line), expected);
            }
        });

        it('reads repeated two-card elbow elements on the native display-only alias', async () => {
            const file = path.join(root, 'elbows.k');
            fs.writeFileSync(file, ['*ELEMENT_BEAM_ELBOW_TITLE', ' 8100001', ' 9100001', ' 8100002',
                '$ continuation', ' 9100002', ' 8100003', '*END'].join('\n'));
            const snapshot = await buildProjectIndex(file);
            for (const [id, lines] of [[8100001, [1]], [8100002, [3]], [9100001, []], [8100003, []]]) {
                const result = await queryIndexedEntityId({ snapshot, targetKind: 'element-beam', id });
                assert.deepEqual(result.locations.filter(row => row.role === 'definition').map(row => row.line), lines);
            }
        });

        it('skips continuation fields on native multi-record TITLE elements', async () => {
            const file = path.join(root, 'multi.k'), rows = [], expected = [];
            for (const [base, kind, stride, width] of [
                ['ELEMENT_TSHELL_BETA', 'element-tshell', 2, 8],
                ['ELEMENT_SHELL_MCID', 'element-shell', 3, 8],
                ['ELEMENT_SHELL_THICKNESS_MCID', 'element-shell', 3, 8],
                ['ELEMENT_SOLID_H27_DOF', 'element-solid', 5, 8],
                ['ELEMENT_SOLID_H8TOH20_DOF', 'element-solid', 2, 8],
                ['ELEMENT_SOLID_H8TOH27_DOF', 'element-solid', 2, 8],
                ['ELEMENT_SOLID_H8TOH20_ORTHO_DOF', 'element-solid', 4, 8],
                ['ELEMENT_SOLID_H8TOH27_ORTHO_DOF', 'element-solid', 4, 8],
                ['ELEMENT_SOLID_TET4TOTET10_ORTHO_DOF', 'element-solid', 4, 8],
                ['ELEMENT_SEATBELT_SLIPRING', 'seatbelt-slipring', 2, 10],
            ]) {
                rows.push('*' + base + '_TITLE');
                for (let i = 0; i < 2 * stride; i++) {
                    const id = 8100000 + rows.length;
                    expected.push({ id, kind, positions: i % stride ? [] : [[rows.length, width - 7, width]] });
                    rows.push(String(id).padStart(width) + '1'.padStart(width));
                }
            }
            fs.writeFileSync(file, rows.concat('*END').join('\n'));
            const snapshot = await buildProjectIndex(file);
            for (const { id, kind, positions } of expected) {
                const result = await queryIndexedEntityId({ snapshot, targetKind: kind, id });
                assert.deepEqual(result.locations.filter(x => x.role === 'definition')
                    .map(x => [x.line, x.startCharacter, x.endCharacter]), positions, String(id));
            }
        });

        it('indexes each eight-column TSHELL TITLE element at its original position', async () => {
            const file = path.join(root, 'tshell.k'), ids = [8100101, 8100102];
            fs.writeFileSync(file, ['*ELEMENT_TSHELL_TITLE', ...ids.map(id =>
                [id, 1, 1, 2, 3, 4, 5, 6, 7, 8].map(value => String(value).padStart(8)).join('')), '*END'].join('\n'));
            const snapshot = await buildProjectIndex(file);
            for (const [index, id] of ids.entries()) {
                const result = await queryIndexedEntityId({ snapshot, targetKind: 'element-tshell', id });
                assert.deepEqual(result.locations.filter(x => x.role === 'definition')
                    .map(x => [x.line, x.startCharacter, x.endCharacter]), [[index + 1, 1, 8]]);
            }
        });

        it('keeps native constraint, ALE and DUALCESE header IDs separate from payload IDs', async () => {
            const file = path.join(root, 'owners.k'), lines = [], expected = [];
            for (const [kind, keyword, owners, length] of [
                ['ale-structured-mesh', 'ALE_STRUCTURED_MESH_TITLE', [0, 2], 4],
                ['ale-structured-mesh-control-points', 'ALE_STRUCTURED_MESH_CONTROL_POINTS_ID', [0], 4],
                ['joint-stiffness', 'CONSTRAINED_JOINT_STIFFNESS_FLEXION-TORSION', [0, 4], 8],
                ['point-constraint', 'CONSTRAINED_POINTS_TITLE', [0, 4], 8],
                ['spot-weld', 'CONSTRAINED_SPOTWELD_FILTERED_FORCE_TITLE', [0, 3], 6],
                ['ale-airbag', 'DEFINE_ALEBAG_BAG_TITLE', [1, 5], 8],
                ['ale-airbag-hole', 'DEFINE_ALEBAG_HOLE_TITLE', [1, 3], 4],
                ['dualcese-eos', 'DUALCESE_EOS_IDEAL_GAS', [0, 1], 2],
                ['dualcese-part-set', 'DUALCESE_PARTSET', [0], 3],
                ['joint-stiffness', 'CONSTRAINED_JOINT_STIFFNESS_GENERAL_ID', [1, 6], 10],
                ['hex-spot-weld', 'DEFINE_HEX_SPOTWELD_ASSEMBLY_16_TITLE', [1, 5], 8],
                ['sensor-control', 'SENSOR_CONTROL_TITLE', [1, 4], 6],
                ['sensor-define', 'SENSOR_DEFINE_NODE_SET_UPDATE_TITLE', [1, 4], 6],
                ['sensor-define', 'SENSOR_DEFINE_FUNCTION_UPDATE_TITLE', [1], 6],
                ['multi-set', 'SET_MULTI_MATERIAL_GROUP_LIST_GPNAME_TITLE', [1], 4],
                ['iga-edge-uvw', 'IGA_EDGE_UVW_TITLE', [0, 1], 2],
            ]) {
                lines.push('*' + keyword);
                for (let i = 0; i < length; i++) {
                    const id = 8100000 + lines.length;
                    expected.push([kind, id, owners.includes(i) ? [[lines.length, 3, 10]] : []]);
                    lines.push(String(id).padStart(10) + '   8999999');
                }
            }
            fs.writeFileSync(file, lines.concat('*END').join('\n'));
            const snapshot = await buildProjectIndex(file);
            for (const [targetKind, id, positions] of expected) {
                const result = await queryIndexedEntityId({ snapshot, targetKind, id });
                assert.deepEqual(result.locations.filter(x => x.role === 'definition')
                    .map(x => [x.line, x.startCharacter, x.endCharacter]), positions);
            }
        });

        it('indexes native curve aliases without treating their numeric titles as IDs', async () => {
            const file = path.join(root, 'curves.k'), lines = [], expected = [];
            for (const keyword of ['DEFINE_CURVE_3858', 'DEFINE_CURVE_5434A', 'DEFINE_CURVE_COMPENSATION_CONSTRAINT_BEGIN',
                'DEFINE_CURVE_COMPENSATION_CONSTRAINT_END'].flatMap(base => [base, base + '_TITLE'])
                .concat('DEFINE_CURVE_BOX_ADAPTIVITY_TITLE', 'DEFINE_CURVE_DRAWBEAD_TITLE')) {
                lines.push('*' + keyword);
                if (keyword.endsWith('_TITLE')) lines.push('8999999');
                const id = 8100000 + lines.length;
                expected.push([id, [[lines.length, 3, 10]]]);
                lines.push(String(id).padStart(10), '0,0', '1,1');
            }
            fs.writeFileSync(file, lines.concat('*END').join('\n'));
            const snapshot = await buildProjectIndex(file);
            for (const [id, positions] of expected.concat([[8999999, []]])) {
                const result = await queryIndexedEntityId({ snapshot, targetKind: 'curve', id });
                assert.deepEqual(result.locations.filter(x => x.role === 'definition')
                    .map(x => [x.line, x.startCharacter, x.endCharacter]), positions);
            }
        });

        it('reads fixed native element groups on exact base and TITLE spellings', async () => {
            const file = path.join(root, 'fixed-elements.k'), lines = [], expected = [];
            for (const [keyword, kind, count] of [
                ['ELEMENT_BEAM_PID', 'element-beam', 2], ['ELEMENT_BEAM_ORIENTATION_OFFSET_TITLE', 'element-beam', 3],
                ['ELEMENT_SOLID_H20_DOF_TITLE', 'element-solid', 4], ['ELEMENT_SOLID_H64_TITLE', 'element-solid', 8],
                ['ELEMENT_SOLID_H8TOH27', 'element-solid', 1], ['ELEMENT_SHELL_OFFSET', 'element-shell', 2],
                ['ELEMENT_MASS_NODE_SET', 'element-mass', 1], ['ELEMENT_SEATBELT_TITLE', 'element-seatbelt', 1],
            ]) {
                lines.push('*' + keyword);
                for (let i = 0; i < 2 * count; i++) {
                    const id = 8200000 + lines.length;
                    expected.push([kind, id, i % count ? [] : [[lines.length, 1, 8]]]);
                    lines.push(String(id).padStart(8) + '       1       1       2       3       4       5       6       7       8');
                }
            }
            fs.writeFileSync(file, lines.concat('*END').join('\n'));
            const snapshot = await buildProjectIndex(file);
            for (const [targetKind, id, locations] of expected) {
                const query = await queryIndexedEntityId({ snapshot, targetKind, id });
                assert.deepEqual(query.locations.filter(x => x.role === 'definition')
                    .map(x => [x.line, x.startCharacter, x.endCharacter]), locations);
            }
        });

        it('indexes the second record of MPP particle airbags with trailing ID and TITLE options', async () => {
            const file = path.join(root, 'particle.k'), lines = [], expected = [];
            for (const decomposition of ['', '_DECOMPOSITION']) for (const model of ['', '_INFLATION', '_JET', '_MOLEFRACTION']) {
                for (const segment of ['', '_SEGMENT']) for (const time of ['', '_TIME']) for (const suffix of ['_ID', '_TITLE']) {
                    const keyword = 'AIRBAG_PARTICLE_MPP' + decomposition + model + segment + time + suffix;
                    const id = 8800000 + lines.length;
                    lines.push('*' + keyword, '   8999999', '$ ID and heading', String(id).padStart(10) + 'Bag');
                    expected.push([id, lines.length - 1]);
                }
            }
            fs.writeFileSync(file, lines.concat('*END').join('\n'));
            const snapshot = await buildProjectIndex(file);
            for (const [id, line] of expected.concat([[8999999, -1]])) {
                const result = await queryIndexedEntityId({ snapshot, targetKind: 'airbag-id', id });
                assert.deepEqual(result.locations.filter(x => x.role === 'definition')
                    .map(x => [x.line, x.startCharacter, x.endCharacter]), line < 0 ? [] : [[line, 3, 10]]);
            }
        });

        it('reads native TITLE aliases with repeated entities and normalized owning headers', async () => {
            const file = path.join(root, 'native.k'), lines = ['*KEYWORD'], expected = [];
            for (const [keyword, kind, repeat] of [
                ['ELEMENT_DISCRETE_SPHERE_TITLE', 'element-discrete-sphere', true],
                ['ELEMENT_DISCRETE_SPHERE_VOLUME_TITLE', 'element-discrete-sphere', true],
                ['IGA_SHELL_TITLE', 'iga-shell', true],
                ['LOAD_SHELL_SET_TITLE', 'shell-load', false],
                ...['', '_ID', '_TITLE', '_LOCAL', '_LOCAL_ID', '_LOCAL_TITLE'].map(suffix =>
                    ['CONSTRAINED_INTERPOLATION' + suffix, 'interpolation-constraint', false]),
                ['AIRBAG_FLUID_AND_GAS_TITLE', 'airbag-id', false],
                ...['FLAT', 'PRISM'].flatMap(shape => ['ID_DISPLAY', 'ID_MOTION', 'ID_MOTION_DISPLAY', 'MOTION_ID_DISPLAY']
                    .map(options => ['RIGIDWALL_GEOMETRIC_' + shape + '_' + options, 'rigidwall', false])),
            ]) {
                lines.push('*' + keyword);
                for (let row = 0; row < 2; row++) {
                    const id = 8700000 + expected.length;
                    expected.push({ id, kind, line: row === 0 || repeat ? lines.length : -1 });
                    lines.push(String(id).padStart(10) + '         1');
                }
            }
            fs.writeFileSync(file, lines.concat('*END').join('\n'));
            const snapshot = await buildProjectIndex(file);
            for (const { id, kind, line } of expected) {
                const result = await queryIndexedEntityId({ snapshot, targetKind: kind, id });
                assert.deepEqual(result.locations.filter(x => x.role === 'definition')
                    .map(x => [x.line, x.startCharacter, x.endCharacter]), line < 0 ? [] : [[line, 3, 10]]);
            }
        });

        async function project(alternatePaths = false, repeat = true) {
            fs.writeFileSync(path.join(root, 'main.k'), `*KEYWORD\n*INCLUDE\na.k\n${repeat ? 'b.k\n' : ''}*END\n`);
            for (const name of ['a', 'b']) fs.writeFileSync(path.join(root, `${name}.k`),
                `${alternatePaths ? `*INCLUDE_PATH_RELATIVE\np${name}\n` : ''}*INCLUDE\nshared.k\n`);
            fs.writeFileSync(path.join(root, 'shared.k'), '*INCLUDE\nleaf.k\n');
            if (alternatePaths) {
                for (const [name, id] of [['a', 17], ['b', 23]]) {
                    fs.mkdirSync(path.join(root, `p${name}`));
                    fs.writeFileSync(path.join(root, `p${name}`, 'leaf.k'), `*NODE\n${String(id).padStart(8)}\n`);
                }
            } else fs.writeFileSync(path.join(root, 'leaf.k'), '*NODE\n      17\n');
            return buildProjectIndex(path.join(root, 'main.k'));
        }

        const scan = (snapshot, effectiveId, options = {}) => scanOnDemandDefinitions({
            referenceIndex: buildProjectReferenceIndex(snapshot), fileIndexes: snapshot.fileIndexes,
            effectiveId, targetKinds: ['node'], projectScoped: true,
            definitionKeywords: TEST_DEFINITION_KEYWORDS, ...options,
        });

        it('retains each shared descendant instance and keeps physical navigation deduplicated', async () => {
            const snapshot = await project();
            const lookup = await scan(snapshot, 17);
            assert.equal(lookup.totalMatchCount, 2);
            assert.equal(lookup.definitions.length, 2);
            assert.equal(new Set(lookup.definitions.map(definition => JSON.stringify(definition.occurrencePath))).size, 2);
            assert.equal(new Set(lookup.definitions.map(definition => definition.occurrenceId)).size, 2);
            assert.ok(!lookup.reasons.includes('on-demand-results-truncated'));
            const query = await queryIndexedEntityId({ snapshot, id: 17, targetKind: 'node', definitionKeywords: TEST_DEFINITION_KEYWORDS });
            assert.equal(query.locations.filter(location => location.role === 'definition').length, 1);
            assert.ok(!query.reasons.some(reason => reason.includes('on-demand-results-truncated')));
        });

        it('still reports actual result capacity and preserves complete single-path lookup', async () => {
            const snapshot = await project();
            const bounded = await scan(snapshot, 17, { maxStoredMatches: 1 });
            assert.equal(bounded.totalMatchCount, 2);
            assert.equal(bounded.definitions.length, 1);
            assert.ok(bounded.reasons.includes('on-demand-results-truncated'));
            fs.writeFileSync(path.join(root, 'main.k'), '*KEYWORD\n*INCLUDE\na.k\n*END\n');
            const single = await scan(await buildProjectIndex(path.join(root, 'main.k')), 17);
            assert.equal(single.state, 'complete');
            assert.equal(single.totalMatchCount, 1);
            assert.equal(single.definitions.length, 1);
        });

        it('keeps the default 256-result capacity while counting all streamed physical records', async () => {
            await project(false, false);
            fs.writeFileSync(path.join(root, 'leaf.k'), `*NODE\n${'      17\n'.repeat(257)}`);
            const lookup = await scan(await buildProjectIndex(path.join(root, 'main.k')), 17);
            assert.equal(lookup.totalMatchCount, 257);
            assert.equal(lookup.definitions.length, 256);
            assert.equal(lookup.state, 'partial');
            assert.ok(lookup.reasons.includes('on-demand-results-truncated'));
        });

        it('keeps unscanned occurrence search paths uncertain for matches, empty queries and cursor origin', async () => {
            const snapshot = await project(true);
            const leaf = path.join(root, 'pa', 'leaf.k');
            assert.ok(snapshot.fileIndexes.has(leaf));
            assert.ok(!snapshot.fileIndexes.has(path.join(root, 'pb', 'leaf.k')));
            const referenceIndex = buildProjectReferenceIndex(snapshot);
            const contexts = referenceIndex.parameterContextsByFile.get(leaf);
            assert.ok(contexts.some(context => context.uncertaintyReasons?.includes('occurrence-search-path-unavailable')));
            assert.ok(contexts.some(context => context.initialUncertaintyReasons.includes('occurrence-search-path-unavailable')));
            const lookup = await scanOnDemandDefinitions({
                referenceIndex, fileIndexes: snapshot.fileIndexes, effectiveId: 23,
                targetKinds: ['node'], projectScoped: true, definitionKeywords: TEST_DEFINITION_KEYWORDS,
            });
            assert.equal(lookup.state, 'partial');
            assert.deepEqual(lookup.definitions, []);
            assert.ok(lookup.reasons.includes('occurrence-search-path-unavailable'));
            const hit = await scan(snapshot, 17);
            assert.equal(hit.state, 'partial');
            assert.ok(hit.reasons.includes('occurrence-search-path-unavailable'));
            const lines = fs.readFileSync(leaf, 'utf8').split('\n');
            const origin = queryOnDemandDefinitionAtPosition({
                referenceIndex, fileIndex: snapshot.fileIndexes.get(leaf), filePath: leaf,
                position: { line: 1, character: 6 }, projectScoped: true,
                lineAt: index => lines[index], definitionKeywords: TEST_DEFINITION_KEYWORDS,
            });
            assert.equal(origin.state, 'incomplete');
            const query = await queryIndexedEntityId({ snapshot, id: 23, targetKind: 'node', definitionKeywords: TEST_DEFINITION_KEYWORDS });
            assert.equal(query.state, 'incomplete');
            assert.deepEqual(query.locations, []);
            assert.ok(query.reasons.some(reason => reason.includes('occurrence-search-path-unavailable')));
        });
    });

    it('deduplicates repeated contexts before counting even after the retained result cap', async () => {
        const filePath = path.resolve('model', 'repeated-context.k');
        const context = parent => ({
            occurrenceId: 'shared:leaf', occurrencePath: ['root', parent, 'shared:leaf'],
            idfoffOffset: 0, uncertaintyReasons: [], initialBindings: new Map(), timeline: [],
        });
        const first = context('first'), second = context('second');
        const lookup = await scanOnDemandDefinitions({
            referenceIndex: { parameterContextsByFile: new Map([[filePath, [first, first, second, second]]]) },
            fileIndexes: new Map([[filePath, { keywordBlocks: [{ filePath, keyword: '*NODE', startLine: 0, endLine: 1 }] }]]),
            effectiveId: 17, targetKinds: ['node'], projectScoped: true, maxStoredMatches: 1,
            definitionKeywords: TEST_DEFINITION_KEYWORDS,
            scanBlockLines: async (_block, visit) => {
                await visit('      17', 1); return { complete: true, lineCount: 1 };
            },
        });
        assert.equal(lookup.totalMatchCount, 2);
        assert.equal(lookup.definitions.length, 1);
        assert.ok(lookup.reasons.includes('on-demand-results-truncated'));
    });

    it('applies occurrence uncertainty to an empty relevant block without downgrading unrelated namespaces', async () => {
        const filePath = path.resolve('model', 'uncertain-empty.k');
        const referenceIndex = { parameterContextsByFile: new Map([[filePath, [{
            occurrenceId: 'root:leaf', occurrencePath: ['root', 'root:leaf'], idfoffOffset: 0,
            uncertaintyReasons: ['occurrence-search-path-unavailable'], initialBindings: new Map(), timeline: [],
        }]]]) };
        const scan = keyword => scanOnDemandDefinitions({
            referenceIndex, fileIndexes: new Map([[filePath, { keywordBlocks: [{ filePath, keyword, startLine: 0, endLine: 0 }] }]]),
            effectiveId: 17, targetKinds: ['node'], projectScoped: true, definitionKeywords: TEST_DEFINITION_KEYWORDS,
            scanBlockLines: async () => ({ complete: true, lineCount: 0 }),
        });
        const relevant = await scan('*NODE');
        assert.equal(relevant.state, 'partial');
        assert.ok(relevant.reasons.includes('occurrence-search-path-unavailable'));
        assert.deepEqual(relevant.definitions, []);
        const unrelated = await scan('*MAT_ELASTIC');
        assert.equal(unrelated.state, 'complete');
        assert.deepEqual(unrelated.reasons, []);
    });

    it('reuses the immutable runtime descriptor view', () => {
        assert.strictEqual(runtimeDefinitionKeywords(), runtimeDefinitionKeywords());
        assert.strictEqual(
            runtimeDefinitionKeywords({ allowCandidate: true }),
            runtimeDefinitionKeywords({ allowCandidate: true }),
        );
    });

    it('selects only official on-demand descriptors for the resolved namespace', () => {
        const node = selectOnDemandDefinitionDescriptors(['node'], []);
        const element = selectOnDemandDefinitionDescriptors(['element'], []);

        assert.deepEqual(node.map(item => item.keyword), ['NODE', 'NODE_NODES', 'NODES']);
        assert.equal(element.length, 16);
        for (const keyword of ['ELEMENT_DISCRETE_TITLE', 'ELEMENT_MASS_TITLE', 'ELEMENT_PLOTEL_TITLE'])
            assert.ok(element.some(item => item.keyword === keyword && item.recordMode === 'repeat-all-data-records'));
        for (const keyword of ['ELEMENT_BEAM_TITLE', 'ELEMENT_SHELL_TITLE'])
            assert.ok(element.some(item => item.keyword === keyword && item.recordStride === 1));
        assert.ok(element.some(item => item.keyword === 'ELEMENT_SHELL'));
        assert.ok(!element.some(item => item.keyword === 'ELEMENT_SEATBELT'));
        assert.ok(selectOnDemandDefinitionDescriptors(['element-seatbelt'], []).some(item => item.keyword === 'ELEMENT_SEATBELT'));
        assert.ok(!node.some(item => item.keyword === 'NODE_TRANSFORM'));
        assert.deepEqual(
            selectOnDemandDefinitionDescriptors([], ['NODE']).map(item => item.keyword),
            ['NODE'],
        );
    });

    it('uses the official standard, I10, long, and comma field forms without whitespace tokenization', () => {
        assert.deepEqual(fixedCandidateWidths(NODE_DESCRIPTOR, 'standard'), [8]);
        assert.deepEqual(fixedCandidateWidths(NODE_DESCRIPTOR, 'i10'), [10]);
        assert.deepEqual(fixedCandidateWidths(NODE_DESCRIPTOR, 'long'), [20]);

        const standard = parseOnDemandIdCandidates('    1001', NODE_DESCRIPTOR, {
            formatMode: 'standard',
        });
        const i10 = parseOnDemandIdCandidates('      1001', NODE_DESCRIPTOR, {
            formatMode: 'i10',
        });
        const long = parseOnDemandIdCandidates('                1001', NODE_DESCRIPTOR, {
            formatMode: 'long',
        });
        const comma = parseOnDemandIdCandidates('1001,0.0,0.0,0.0', NODE_DESCRIPTOR);

        assert.deepEqual(standard.map(item => [item.input.value, item.startCharacter]), [[1001, 4]]);
        assert.deepEqual(i10.map(item => [item.input.value, item.startCharacter]), [[1001, 6]]);
        assert.deepEqual(long.map(item => [item.input.value, item.startCharacter]), [[1001, 16]]);
        assert.deepEqual(comma.map(item => [item.input.value, item.startCharacter]), [[1001, 0]]);
        assert.deepEqual(parseOnDemandIdCandidates('1001 0 0', NODE_DESCRIPTOR), []);

        const packed = '1234567887654321';
        assert.equal(
            parseOnDemandIdCandidates(packed, NODE_DESCRIPTOR, { formatMode: 'standard' })[0].input.value,
            12345678,
        );
        assert.equal(
            parseOnDemandIdCandidates(packed, NODE_DESCRIPTOR, { formatMode: 'i10' })[0].input.value,
            1234567887,
        );
    });

    it('parses official alphanumeric label identities in fixed, long, and comma forms', () => {
        const descriptor = familyScannerHandoff.descriptors.find(item =>
            item.keyword === 'MAT_024'
        );
        assert.equal(definitionRecordMode(descriptor), 'exact-data-record-ordinal');
        assert.deepEqual(
            parseOnDemandIdCandidates('  HS Steel', descriptor).map(item => item.input),
            [{ kind: 'label', raw: 'HS Steel', value: 'HS Steel' }],
        );
        assert.deepEqual(
            parseOnDemandIdCandidates('            HS Steel', descriptor, { formatMode: 'long' })
                .map(item => item.input.value),
            ['HS Steel'],
        );
        assert.deepEqual(
            parseOnDemandIdCandidates('HS Steel,7.8e-9', descriptor).map(item => item.input.value),
            ['HS Steel'],
        );
    });

    it('never promotes recognized non-integer, zero or non-finite numbers to label identities', async () => {
        const descriptor = runtimeDefinitionKeywords().onDemand.MAT_024;
        const filePath = path.resolve('numeric-label-regression.k');
        for (const raw of ['0', '0.0', '+0', '-0.0', '1.5', '.5', '1e3', '1e309']) {
            const lines = ['*MAT_024', `${raw},7.8e-9`];
            const fileIndex = { keywordBlocks: [{ filePath, keyword: '*MAT_024', startLine: 0, endLine: 1 }] };
            assert.deepEqual(parseOnDemandIdCandidates(lines[1], descriptor), [], raw);
            const origin = queryOnDemandDefinitionAtPosition({
                filePath, fileIndex, position: { line: 1, character: 0 },
                lineAt: index => lines[index],
            });
            assert.equal(origin.state, 'none', raw);
            const lookup = await scanOnDemandDefinitions({
                fileIndexes: new Map([[filePath, fileIndex]]), effectiveId: raw,
                targetDefinitions: ['MAT_024'],
                scanBlockLines: async (_block, visit) => {
                    await visit(lines[1], 1);
                    return { complete: true, lineCount: 1 };
                },
            });
            assert.deepEqual(lookup.definitions, [], raw);
        }
        assert.equal(parseOnDemandIdCandidates('1.0,7.8e-9', descriptor)[0].input.value, 1);
        assert.equal(parseOnDemandIdCandidates('HS Steel,7.8e-9', descriptor)[0].input.kind, 'label');
        assert.equal(parseOnDemandIdCandidates('&MID,7.8e-9', descriptor)[0].input.kind, 'parameter');
        assert.equal(parseOnDemandIdCandidates('<1+2>,7.8e-9', descriptor)[0].input.kind, 'expression');
    });

    it('respects source label length in comma records without excluding embedded spaces', () => {
        const descriptor = runtimeDefinitionKeywords().onDemand.MAT_024;
        for (const formatMode of ['standard', 'i10', 'long']) {
            const maximum = formatMode === 'long' ? 20 : 10;
            const raw = 'HS Steel'.padEnd(maximum, 'A');
            assert.equal(parseOnDemandIdCandidates(`${raw},0`, descriptor, { formatMode })[0].input.value, raw);
            assert.deepEqual(parseOnDemandIdCandidates(`${raw}A,0`, descriptor, { formatMode }), []);
        }
    });

    it('uses exact base/TITLE physical data ordinals while preserving repeated NODE records', async () => {
        const byKeyword = keyword => familyScannerHandoff.descriptors.find(item =>
            item.keyword === keyword
        );
        const scan = async (descriptor, effectiveId, lines) => scanOnDemandDefinitions({
            fileIndexes: new Map([[path.resolve('family.k'), {
                keywordBlocks: [{
                    filePath: path.resolve('family.k'),
                    keyword: `*${descriptor.keyword}`,
                    rawKeyword: `*${descriptor.keyword}`,
                    startLine: 0,
                    endLine: lines.length,
                }],
            }]]),
            effectiveId,
            targetDefinitions: [descriptor.keyword],
            projectScoped: false,
            definitionKeywords: { onDemand: { [descriptor.keyword]: descriptor } },
            scanBlockLines: async (_block, visitLine) => {
                for (let index = 0; index < lines.length; index++) {
                    await visitLine(lines[index], index + 1, {
                        keywordLineText: `*${descriptor.keyword}`,
                    });
                }
                return { complete: true, lineCount: lines.length };
            },
        });

        const base = byKeyword('MAT_024');
        const laterOnly = await scan(base, 42, ['$ comment', '         7', '        42']);
        assert.equal(laterOnly.definitions.length, 0);
        const baseHit = await scan(base, 7, ['  $ indented comment', '         7', '         7']);
        assert.equal(baseHit.definitions.length, 1);
        assert.equal(baseHit.definitions[0].idLine, 2);

        const title = byKeyword('MAT_024_TITLE');
        const titleHit = await scan(title, 'HS Steel', [
            '$# title',
            'material title',
            '  HS Steel',
            '  HS Steel',
        ]);
        assert.equal(titleHit.definitions.length, 1);
        assert.equal(titleHit.definitions[0].idLine, 3);

        const blankConsumesOrdinal = await scan(base, 7, ['', '         7']);
        assert.equal(blankConsumesOrdinal.definitions.length, 0);
        assert.equal(definitionRecordMode(NODE_DESCRIPTOR), 'repeat-all-data-records');
    });

    it('honors deck-wide and per-keyword input format controls', () => {
        assert.equal(globalInputFormatFromKeywordLine('*KEYWORD LONG=Y'), 'long');
        assert.equal(globalInputFormatFromKeywordLine('*KEYWORD LONG=K'), 'long');
        assert.equal(globalInputFormatFromKeywordLine('*KEYWORD LONG=S', 'long'), 'standard');
        assert.equal(globalInputFormatFromKeywordLine('*KEYWORD I10=Y'), 'i10');
        assert.equal(keywordInputFormat('*NODE+', 'standard'), 'long');
        assert.equal(keywordInputFormat('*NODE +', 'standard'), 'long');
        assert.equal(keywordInputFormat('*NODE %', 'standard'), 'i10');
        assert.equal(keywordInputFormat('*NODE-', 'long'), 'standard');
        assert.equal(keywordInputFormat('*NODE', 'long'), 'long');
    });

    it('maps one streamed physical ID through its Include occurrence IDFOFF', async () => {
        const filePath = path.resolve('model', 'nodes.k');
        const fileIndexes = new Map([[filePath, {
            keywordBlocks: [{
                filePath,
                keyword: '*NODE',
                rawKeyword: '*NODE',
                startLine: 10,
                endLine: 12,
            }],
        }]]);
        const referenceIndex = {
            parameterContextsByFile: new Map([[filePath, [{
                occurrenceId: 'root:nodes',
                occurrencePath: ['root', 'root:nodes'],
                occurrencePathLabels: ['root', 'main.k:2 -> nodes.k'],
                idfoffOffset: 100,
                initialBindings: new Map(),
                initialUncertaintyReasons: [],
                timeline: [],
                uncertaintyReasons: [],
            }]]]),
        };
        const scanBlockLines = async (_block, visitLine) => {
            await visitLine('    1001', 11, { keywordLineText: '*NODE' });
            await visitLine('    1002', 12, { keywordLineText: '*NODE' });
            return { complete: true, keywordLineText: '*NODE', lineCount: 2 };
        };

        const lookup = await scanOnDemandDefinitions({
            referenceIndex,
            fileIndexes,
            effectiveId: 1101,
            targetKinds: ['node'],
            projectScoped: true,
            scanBlockLines,
            definitionKeywords: TEST_DEFINITION_KEYWORDS,
        });

        assert.equal(lookup.state, 'complete');
        assert.equal(lookup.scannedLineCount, 2);
        assert.equal(lookup.definitions.length, 1);
        assert.equal(lookup.definitions[0].sourceId, 1001);
        assert.equal(lookup.definitions[0].effectiveId, 1101);
        assert.equal(lookup.definitions[0].idfoffOffset, 100);
        assert.equal(lookup.definitions[0].idLine, 11);
        assert.equal(lookup.definitions[0].idStartChar, 4);
    });

    it('maps a definition-origin query through one occurrence and rejects ambiguous occurrences', () => {
        const filePath = path.resolve('model', 'origin-nodes.k');
        const lines = ['*NODE', '    1001', '    1002'];
        const fileIndex = { keywordBlocks: [{
            filePath,
            keyword: '*NODE',
            rawKeyword: '*NODE',
            startLine: 0,
            endLine: 2,
        }] };
        const context = offset => ({
            occurrenceId: `root:nodes:${offset}`,
            occurrencePath: ['root', `root:nodes:${offset}`],
            occurrencePathLabels: ['root', `nodes:${offset}`],
            idfoffOffset: offset,
            inputFormatMode: 'standard',
            initialBindings: new Map(),
            initialUncertaintyReasons: [],
            timeline: [],
            uncertaintyReasons: [],
        });
        const query = contexts => queryOnDemandDefinitionAtPosition({
            referenceIndex: { parameterContextsByFile: new Map([[filePath, contexts]]) },
            fileIndex,
            filePath,
            position: { line: 1, character: 5 },
            projectScoped: true,
            lineAt: index => lines[index],
            definitionKeywords: TEST_DEFINITION_KEYWORDS,
        });

        const ready = query([context(100)]);
        assert.equal(ready.state, 'ready');
        assert.equal(ready.query.id, 1101);
        assert.deepEqual(ready.query.targetKinds, ['node']);
        assert.equal(ready.declarations[0].line, 1);

        const same = query([context(100), context(100)]);
        assert.equal(same.state, 'ready');
        assert.equal(same.query.id, 1101);

        const ambiguous = query([context(100), context(200)]);
        assert.equal(ambiguous.state, 'ambiguous');
        assert.deepEqual(ambiguous.reasons, ['definition-occurrence-ambiguous']);
    });

    it('fails closed for label offsets, stale structure, comments, and non-ID cells', () => {
        const descriptor = familyScannerHandoff.descriptors.find(item => item.keyword === 'MAT_024');
        const filePath = path.resolve('model', 'origin-material.k');
        const lines = ['*MAT_024', '  HS Steel', '        42'];
        const fileIndex = { keywordBlocks: [{
            filePath,
            keyword: '*MAT_024',
            rawKeyword: '*MAT_024',
            startLine: 0,
            endLine: 2,
        }] };
        const referenceIndex = { parameterContextsByFile: new Map([[filePath, [{
            occurrenceId: 'root:mat', occurrencePath: [], occurrencePathLabels: [],
            idfoffOffset: 1, inputFormatMode: 'standard', initialBindings: new Map(),
            initialUncertaintyReasons: [], timeline: [], uncertaintyReasons: [],
        }]]]) };
        const query = overrides => queryOnDemandDefinitionAtPosition({
            referenceIndex, fileIndex, filePath, position: { line: 1, character: 4 },
            projectScoped: true, lineAt: index => lines[index],
            definitionKeywords: { onDemand: { MAT_024: descriptor } },
            ...overrides,
        });
        assert.deepEqual(query().reasons, ['label-idfoff-unsupported']);
        assert.equal(query({ position: { line: 2, character: 9 } }).state, 'none');
        assert.equal(query({ lineAt: () => undefined }).state, 'incomplete');
        assert.equal(query({ fileIndex: { keywordBlocks: [{
            filePath, keyword: '*COMMENT', startLine: 0, endLine: 2,
        }] } }).state, 'none');
    });

    it('resolves a parameterized definition only from the occurrence parameter timeline', async () => {
        const filePath = path.resolve('model', 'parameter-nodes.k');
        const binding = {
            name: 'NODEID',
            value: 42,
            valueState: 'integer',
        };
        const referenceIndex = {
            parameterContextsByFile: new Map([[filePath, [{
                occurrenceId: 'root:nodes',
                occurrencePath: ['root', 'root:nodes'],
                occurrencePathLabels: ['root', 'parameter-nodes.k'],
                idfoffOffset: 0,
                initialBindings: new Map([['NODEID', binding]]),
                initialUncertaintyReasons: [],
                timeline: [],
                uncertaintyReasons: [],
            }]]]),
        };
        const lookup = await scanOnDemandDefinitions({
            referenceIndex,
            fileIndexes: new Map([[filePath, {
                keywordBlocks: [{ filePath, keyword: '*NODE', startLine: 0, endLine: 1 }],
            }]]),
            effectiveId: 42,
            targetDefinitions: ['NODE'],
            projectScoped: true,
            scanBlockLines: async (_block, visitLine) => {
                await visitLine(' &NODEID', 1, { keywordLineText: '*NODE' });
                return { complete: true, keywordLineText: '*NODE', lineCount: 1 };
            },
            definitionKeywords: TEST_DEFINITION_KEYWORDS,
        });

        assert.equal(lookup.state, 'complete');
        assert.equal(lookup.definitions.length, 1);
        assert.equal(lookup.definitions[0].sourceId, 42);
        assert.equal(lookup.definitions[0].parameterResolution.resolved, true);
    });

    it('parses one physical block under each Include occurrence input-format mode', async () => {
        const filePath = path.resolve('model', 'mixed-format-nodes.k');
        const makeContext = (occurrenceId, inputFormatMode) => ({
            occurrenceId,
            occurrencePath: ['root', occurrenceId],
            occurrencePathLabels: ['root', occurrenceId],
            idfoffOffset: 0,
            inputFormatMode,
            initialBindings: new Map(),
            initialUncertaintyReasons: [],
            timeline: [],
            uncertaintyReasons: [],
        });
        const lookup = await scanOnDemandDefinitions({
            referenceIndex: {
                parameterContextsByFile: new Map([[filePath, [
                    makeContext('root:standard', 'standard'),
                    makeContext('root:long', 'long'),
                ]]]),
            },
            fileIndexes: new Map([[filePath, {
                keywordBlocks: [{ filePath, keyword: '*NODE', startLine: 0, endLine: 1 }],
            }]]),
            effectiveId: 17,
            targetKinds: ['node'],
            projectScoped: true,
            scanBlockLines: async (_block, visitLine) => {
                await visitLine('                  17', 1, { keywordLineText: '*NODE' });
                return { complete: true, keywordLineText: '*NODE', lineCount: 1 };
            },
            definitionKeywords: TEST_DEFINITION_KEYWORDS,
        });

        assert.equal(lookup.state, 'complete');
        assert.equal(lookup.definitions.length, 1);
        assert.equal(lookup.definitions[0].occurrenceId, 'root:long');
        assert.equal(lookup.definitions[0].idStartChar, 18);
    });

    it('keeps unresolved definition inputs partial and merges complete coverage conservatively', async () => {
        const filePath = path.resolve('model', 'dynamic-nodes.k');
        const partial = await scanOnDemandDefinitions({
            referenceIndex: { parameterContextsByFile: new Map() },
            fileIndexes: new Map([[filePath, {
                keywordBlocks: [{ filePath, keyword: '*NODE', startLine: 0, endLine: 1 }],
            }]]),
            effectiveId: 7,
            targetKinds: ['node'],
            projectScoped: false,
            scanBlockLines: async (_block, visitLine) => {
                await visitLine('  <NID>', 1, { keywordLineText: '*NODE' });
                return { complete: true, keywordLineText: '*NODE', lineCount: 1 };
            },
            definitionKeywords: TEST_DEFINITION_KEYWORDS,
        });
        assert.equal(partial.state, 'partial');
        assert.ok(partial.reasons.includes('on-demand-definition-expression'));

        const complete = mergeOnDemandDefinitions({
            state: 'uncertain',
            definitions: [],
            reasons: ['target-kind-on-demand'],
            id: 7,
        }, {
            state: 'complete',
            definitions: [{ filePath, id: 7 }],
            reasons: [],
        });
        assert.equal(complete.state, 'exact');
        assert.deepEqual(complete.reasons, []);

        const stillPartial = mergeOnDemandDefinitions({
            state: 'uncertain',
            definitions: [],
            reasons: ['target-kind-on-demand'],
        }, partial);
        assert.equal(stillPartial.state, 'uncertain');
        assert.ok(stillPartial.reasons.includes('target-kind-on-demand'));
    });

    it('does not publish a partial result after cancellation', async () => {
        const token = { isCancellationRequested: false };
        const filePath = path.resolve('model', 'cancelled-nodes.k');
        const lookup = await scanOnDemandDefinitions({
            referenceIndex: { parameterContextsByFile: new Map() },
            fileIndexes: new Map([[filePath, {
                keywordBlocks: [{ filePath, keyword: '*NODE', startLine: 0, endLine: 2 }],
            }]]),
            effectiveId: 1,
            targetKinds: ['node'],
            projectScoped: false,
            cancellationToken: token,
            scanBlockLines: async (_block, visitLine) => {
                await visitLine('       1', 1, { keywordLineText: '*NODE' });
                token.isCancellationRequested = true;
                return { complete: false, cancelled: true, lineCount: 1 };
            },
            definitionKeywords: TEST_DEFINITION_KEYWORDS,
        });

        assert.equal(lookup.state, 'cancelled');
    });
});
