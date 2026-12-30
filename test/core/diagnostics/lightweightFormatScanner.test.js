'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const makeTempDirectory = require('../../support/tempDirectories').trackTempDirectories();
const { fakeDoc, vscodeMock } = require('../../support/helpers');

const {
    MAX_FORMAT_ISSUES_PER_FILE,
    createByteFormatScanner,
    collectDocumentFormatIssuesAsync,
} = require('../../../out/core/diagnostics/lightweightFormatScanner');
const { buildFileStructure } = require('../../../out/core/scanner/fileIndexBuilder');
const {
    createProjectDiagnosticStore,
    collectProjectDiagnostics,
} = require('../../../out/client/services/projectDiagnosticStore');
const {
    setForegroundFormatOwner,
    translateFormatDiagnostics,
} = require('../../../out/client/services/formatDiagnostics');
const {
    updateDocumentDiagnostics,
    clearDocumentDiagnostics,
} = require('../../../out/client/runtime/diagnostics/includeDiagnostics');
const i18n = require('../../../out/core/i18n');

function scanString(deckText, options = {}) {
    const scanner = createByteFormatScanner(options);
    deckText.split(/\r?\n/).forEach((line, i) => scanner.acceptLineBuffer(Buffer.from(line, 'utf8'), i));
    return scanner.finish();
}

describe('lightweightFormatScanner positive solver-backed hazards', () => {
    it('flags UTF-8 BOM and leading NBSP before recognized keywords', async () => {
        const bom = scanString('\uFEFF*KEYWORD\n*END\n');
        assert.equal(bom.issues.length, 1);
        assert.equal(bom.issues[0].code, 'format-utf8-bom');

        const editor = await collectDocumentFormatIssuesAsync(1, () => '*KEYWORD', { hasUtf8Bom: true });
        assert.deepStrictEqual(editor.issues, bom.issues);

        const nbsp = scanString('\u00A0*KEYWORD\n*END\n');
        assert.equal(nbsp.issues.length, 1);
        assert.equal(nbsp.issues[0].code, 'format-leading-nbsp');

        const dir = makeTempDirectory(path.join(os.tmpdir(), 'lsdyna-bom-'));
        const bomFile = path.join(dir, 'bom.k');
        fs.writeFileSync(bomFile, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('*KEYWORD\n*END\n')]));
        const structure = await buildFileStructure(bomFile);
        assert.equal(structure.formatIssues.length, 1);
        assert.equal(structure.formatIssues[0].code, 'format-utf8-bom');
    });

    it('flags leading ASCII spaces before recognized keywords without double-reporting Tabs', () => {
        const indented = scanString('*KEYWORD\n *CONTROL_TERMINATION\n  *NODE\n       1             0.0             0.0             0.0\n*END\n');
        assert.deepStrictEqual(
            indented.issues.map(item => [item.line, item.code, item.keyword]),
            [
                [1, 'format-keyword-leading-space', '*CONTROL_TERMINATION'],
                [2, 'format-keyword-leading-space', '*NODE'],
            ],
        );

        const tabLead = scanString('\t*KEYWORD\n*END\n');
        assert.equal(tabLead.issues.length, 1);
        assert.equal(tabLead.issues[0].code, 'format-tab');
        assert.equal(tabLead.issues[0].severity, 'error');
    });

    it('reports header and fixed-column tabs but accepts comma separators', () => {
        const result = scanString([
            '*KEYWORD\t',
            '*NODE',
            '       1\t    0.0             0.0             0.0',
            '2,\t1.0,0.0,0.0',
            '*END',
        ].join('\n'));
        assert.deepStrictEqual(
            result.issues.map(item => [item.line, item.code, item.severity]),
            [
                [0, 'format-tab', 'error'],
                [2, 'format-tab', 'error'],
            ],
        );
    });
});

describe('lightweightFormatScanner solid continuation and numeric column hazards', () => {
    it('flags blank line breaking two-line *ELEMENT_SOLID while allowing blank lines around one-line solids', () => {
        const broken = scanString([
            '*KEYWORD',
            '*ELEMENT_SOLID',
            '       1       1',
            '',
            '       1       2       3       4       5       6       7       8',
            '*END',
        ].join('\n'));
        assert.equal(broken.issues.length, 1);
        assert.equal(broken.issues[0].code, 'format-solid-blank-continuation');
        assert.equal(broken.issues[0].line, 3);

        const validOneLine = scanString([
            '*KEYWORD',
            '*ELEMENT_SOLID',
            '',
            '       1       1       1       2       3       4       5       6       7       8',
            '',
            '       2       1       1       2       3       4       5       6       7       8',
            '',
            '*END',
        ].join('\n'));
        assert.deepStrictEqual(validOneLine.issues, []);
    });

    it('flags space-separated split numbers and fixed-width integer overflows across mesh and schema cards', async () => {
        const dir = makeTempDirectory(path.join(os.tmpdir(), 'lsdyna-split-'));
        const file = path.join(dir, 'hazards.k');
        fs.writeFileSync(file, [
            '*KEYWORD',
            '*ELEMENT_SOLID',
            '   1 2         1       1       2       3       4       5       6       7       8',
            '123456789       1       1       2       3       4       5       6       7       8',
            '*INITIAL_VELOCITY_GENERATION',
            '         1         2       0.0     1 2         0.0       0.0',
            '*END',
        ].join('\n'));

        const structure = await buildFileStructure(file);
        assert.deepStrictEqual(
            structure.formatIssues.map(item => [item.line, item.code, item.field, item.sample || item.width]),
            [
                [2, 'format-split-number', 'EID', '1 2'],
                [3, 'format-field-overflow', 'EID', 8],
                [5, 'format-split-number', 'VX', '1 2'],
            ],
        );
    });
});

describe('lightweightFormatScanner mixed mesh formats', () => {
    it('marks a displaced PID on repeated mass rows in both the editor and project scan', async () => {
        const rows = ['*ELEMENT_MASS', '$#   eid     nid            mass     pid',
            '  900001  900001         7.50E-2            0',
            '  920001  920001         7.50E-2            0'];
        const base = rows[2].slice(0, 32);
        rows.push(base, base + '       0', base + '           ', base + '   $        0',
            '900001,900001,7.50E-2,                       0', ...Array(64).fill(base + '       1'),
            base + '          123');
        const file = path.join(makeTempDirectory(path.join(os.tmpdir(), 'element-mass-')), 'mass.k');
        fs.writeFileSync(file, rows.join('\r\n'));
        for (const issues of [(await buildFileStructure(file)).formatIssues,
            (await collectDocumentFormatIssuesAsync(rows.length, i => rows[i])).issues]) {
            assert.deepStrictEqual(issues.map(i => [i.line, i.startChar, i.endChar, i.field, i.colStart, i.colEnd, i.severity]),
                [[2, 44, 45, 'PID', 33, 40, 'warning'], [3, 44, 45, 'PID', 33, 40, 'warning'],
                    [rows.length - 1, 42, 45, 'PID', 33, 40, 'warning']]);
            assert.match(translateFormatDiagnostics(issues)[0].message, /45.*PID.*33.*40/);
        }
    });

    it('uses the selected mass card width and does not apply it to other mass options', () => {
        for (const [mode, start, end] of [['I10=Y', 37, 46], ['LONG=Y', 61, 80]]) {
            const rows = ['*KEYWORD ' + mode, '*ELEMENT_MASS_NODE_SET', '1'.padStart(end), '2'.padStart(end + 1)];
            assert.deepStrictEqual(scanString(rows.join('\n')).issues.map(i => [i.line, i.colStart, i.colEnd]),
                [[3, start, end]]);
        }
        assert.deepStrictEqual(scanString('*ELEMENT_MASS_PART\n' + '1'.padStart(56)).issues, []);
    });

    it('handles numeric tails by physical card, including late real pairs and an occupied final field', () => {
        const rows = ['*DEFINE_CURVE', '         1', ...Array(70).fill('1'.padStart(20) + '2'.padStart(20)),
            ' '.repeat(40) + '-2.5D-03', ' '.repeat(37) + '1.2E-5', ' '.repeat(40) + '+.1-3',
            '*ELEMENT_BEAM', ' '.repeat(80) + '8', '*DATABASE_POWER_SPECTRAL_DENSITY',
            ' '.repeat(39) + '1   3', ' '.repeat(40) + '   $ 1234', ' '.repeat(38) + '&x',
            '1,2,3,4,                         12345', ' '.repeat(40) + '&param', '*TITLE', ' '.repeat(40) + '2'];
        const issues = scanString(rows.join('\n')).issues;
        assert.deepStrictEqual(issues.map(i => [i.line, i.startChar, i.endChar, i.field]), [
            [72, 40, 48, 'O1'], [73, 40, 43, 'O1'], [74, 40, 45, 'O1'], [76, 80, 81, 'LOCAL'], [78, 43, 44, undefined],
        ]);
    });

    it('uses nested INCLUDE formats, intersects conflicting occurrences and isolates shared file caches', async () => {
        const { createProjectIndexer } = require('../../../out/core/project/projectIndexer');
        const dir = makeTempDirectory(path.join(os.tmpdir(), 'input-mode-'));
        const child = path.join(dir, 'child.k');
        fs.writeFileSync(child, '*ELEMENT_MASS\n' + '1'.padStart(45) + '\n*ELEMENT_MASS-\n' + '2'.padStart(45));
        fs.writeFileSync(path.join(dir, 'sub.k'), '*INCLUDE\nchild.k\n');
        const indexer = createProjectIndexer();
        for (const [name, text, lines] of [
            ['long', '*INCLUDE+\nsub.k', [3]], ['both', '*INCLUDE+\nsub.k\n*INCLUDE-\nchild.k', [3]],
            ['standard', '*INCLUDE\nsub.k', [1, 3]], ['i10', '*KEYWORD I10=Y\n*INCLUDE\nsub.k', [3]],
        ]) {
            const root = path.join(dir, name + '.k');
            fs.writeFileSync(root, text + '\n*END\n');
            const snapshot = await indexer.buildProjectIndex(root);
            assert.deepStrictEqual(snapshot.fileIndexes.get(child).formatIssues?.map(i => i.line), lines, name);
        }
    });

});

describe('physical format layouts', () => {
    it('derives numeric boundaries from read slots and leaves gaps and text open', () => {
        const { numericGrid } = require('../../../out/core/diagnostics/formatLayout');
        const first = { n: 'ITEM', p: 0, w: 7, t: 'integer' };
        const last = { n: 'SCALE', p: 7, w: 12, t: 'real' };
        assert.deepStrictEqual(numericGrid([first, last]).bounds, [0, 7, 19]);
        assert.deepStrictEqual(numericGrid([{ ...first, n: 'OTHER', w: 11 }]).labels, ['OTHER']);
        assert.equal(numericGrid([first, { ...last, p: 9 }]), undefined);
        assert.equal(numericGrid([first, { ...last, t: 'string' }]), undefined);
    });

    it('advances optional rows and counted continuations after the scan prefix, including free format', async () => {
        const rows = ['*BOUNDARY_AMBIENT', ...Array(65).fill('1,2,1,0'), '1,2,4,0', '$ LCID',
            '1'.padStart(21), '1'.padStart(40), '*SECTION_SHELL', '1,2,1,129,0,0,1,0',
            '1,1,1,1', ...Array(16).fill('1,1,1'), '1'.padStart(81), '1'.padStart(81)];
        const file = path.join(makeTempDirectory(path.join(os.tmpdir(), 'card-order-')), 'conditional.k');
        fs.writeFileSync(file, rows.join('\r\n'));
        for (const issues of [(await buildFileStructure(file, { highWaterMark: 37 })).formatIssues,
            (await collectDocumentFormatIssuesAsync(rows.length, i => rows[i])).issues]) {
            assert.deepStrictEqual(issues.map(i => [i.line, i.field, i.colEnd]),
                [[68, 'LCID2', 20], [rows.length - 2, 'Bi', 80], [rows.length - 1, 'SETYP', 80]]);
        }
    });

    it('reports the extra column when an exponent pushes the final node constraints to the right', () => {
        const row = '       1             0.0             1.0          -2.5E-3       0       0';
        const aligned = row.slice(0, 40) + row.slice(41);
        const { issues } = scanString(['*NODE', row, aligned, aligned + ' $ 1 2 3'].join('\n'));
        assert.deepStrictEqual(issues.map(i => [i.line, i.startChar, i.endChar, i.colEnd]), [[1, 72, 73, 72]]);
    });

    it('keeps parameters local and intersects occurrences before applying the cap', () => {
        const row = '&eid'.padStart(8) + '0'.padStart(37);
        const rows = ['*ELEMENT_MASS', ...Array(30).fill(row), '*ELEMENT_MASS-', row,
            ' '.repeat(32) + ' $ abc  1234', '1, 2, 3, ' + '1'.padStart(42)];
        const result = scanString(rows.join('\n'), { modes: ['standard', 'long'] });
        assert.deepStrictEqual(result.issues.map(i => i.line), [32]);
        assert.equal(result.omittedCount, 0);
    });

    it('keeps the same byte range before Chinese UTF-8 and GBK comments', () => {
        for (const bytes of [Buffer.from('载荷'), Buffer.from('d4d8bac9', 'hex')]) {
            const scan = createByteFormatScanner();
            scan.acceptLineBuffer(Buffer.from('*ELEMENT_MASS'), 0);
            scan.acceptLineBuffer(Buffer.concat([Buffer.from('1'.padStart(45) + ' $ '), bytes]), 1);
            scan.acceptLineBuffer(Buffer.concat([bytes, Buffer.from('1'.padStart(45))]), 2);
            assert.deepStrictEqual(scan.finish().issues.map(i => [i.line, i.startChar, i.endChar]), [[1,44,45]]);
        }
    });
});

describe('solid card order', () => {
    const solid = [
        '20870408 2000026',
        '2030069920299822203020252030203720281308202807712028080520280800       0       0',
        '  -1.7873556E-12      0.98289055      0.18419056',
        '  -1.7554713E-13      0.18419056     -0.98289055',
        '20870445 2000026',
    ];
    it('starts each ORTHO element at EID, including beyond the mesh scan prefix', async () => {
        const rows = ['*ELEMENT_SOLID_ORTHO', ...solid, '$ nodes', ...solid.slice(1, 4)];
        for (let n = 0; n < 50; n++) rows.push(...solid.slice(0, 4));
        rows.push(solid[4], solid[1], solid[2], '  1 2           ' + solid[3].slice(16));
        const file = path.join(makeTempDirectory(path.join(os.tmpdir(), 'solid-ortho-')), 'solid.k');
        fs.writeFileSync(file, rows.join('\r\n'));
        for (const issues of [(await buildFileStructure(file)).formatIssues,
            (await collectDocumentFormatIssuesAsync(rows.length, i => rows[i])).issues]) {
            assert.deepStrictEqual(issues.map(i => [i.line, i.field, i.sample]), [[rows.length - 1, 'D1', '1 2']]);
        }
    });
    it('uses the same card boundaries for field lookup and diagnostics in both solid formats', () => {
        const ks = require('../../../out/core/keywordSchema');
        const schema = ks.loadKeywordSchema(() => 'en');
        for (const ortho of [false, true]) {
            const directions = ortho ? solid.slice(2, 4) : [];
            const rows = ['*ELEMENT_SOLID' + (ortho ? '_ORTHO' : ''), solid[0] + solid[1].slice(0, 64),
                ...directions, solid[4], solid[1], ...directions, solid[0]];
            const doc = fakeDoc(rows.join('\n'));
            const fields = rows.slice(1).map((_, i) => ks.resolveCardForDocumentLine(doc, i + 1, schema).cardInfo.card[0].n);
            assert.deepStrictEqual(fields, ortho ? ['EID', 'A1', 'D1', 'EID', 'N1', 'A1', 'D1', 'EID'] : ['EID', 'EID', 'N1', 'EID']);
            assert.deepStrictEqual(scanString(rows.join('\n')).issues, []);
        }
    });
    it('keeps free format and adjacent left-aligned values out of fixed-width errors', () => {
        assert.deepStrictEqual(scanString('*NODE\n123456781.0\n123456789,1,2,3\n1 2,3,4,5').issues, []);
        assert.deepStrictEqual(scanString('\uFEFF *NODE\n1,2,3').issues.map(x => x.code), ['format-utf8-bom']);
    });

    it('rechecks column format and tabs when mesh rows change', () => {
        const scanner = createByteFormatScanner();
        scanner.acceptLineBuffer(Buffer.from('*NODE'), 0);
        for (const [i, text] of ['1,0,0,0', '2,0,0,0', '     1 2             0.0', '3,0,0,0', '4,\t0,0,0'].entries()) {
            const row = Buffer.from(text);
            scanner.acceptMeshFastRow(row, 0, row.length, i + 1, row.includes(9), false);
        }
        assert.deepStrictEqual(scanner.finish().issues.map(item => [item.line, item.code]),
            [[3, 'format-split-number']]);
    });
});

describe('LS-DYNA R16.1.1 input boundaries', () => {
    it('checks indented comments only where the solver consumes them as input', () => {
        for (const key of ['NODE', 'ELEMENT_SHELL', 'ELEMENT_SOLID', 'SECTION_SOLID', 'PART', 'MAT_ELASTIC',
            'CONTROL_TIMESTEP', 'TITLE', 'INCLUDE', 'INITIAL_VELOCITY_NODE']) {
            const result = scanString('*KEYWORD\n*' + key + '\n$ ok\n  $# nid\n\t$ comment\n*END\n  $ draft');
            assert.deepStrictEqual(result.issues.map(i => [i.code, i.line, i.endChar]),
                [['format-comment-indent', 3, 3], ['format-comment-indent', 4, 2]], key);
        }
        const deck = ' $ before\n*KEYWORD\n  $ ok\n*COMMENT\n  $ ok\n*NODE\n-----BEGIN PGP MESSAGE-----\n  $ hidden\n-----END PGP MESSAGE-----\n*END';
        assert.deepStrictEqual(scanString(deck).issues.map(i => i.line), [0]);
    });

    it('keeps tabs on strict headers and before the first ID, ignoring harmless padding', () => {
        const deck = '*KEYWORD\t\n*MAT_ELASTIC\t\n1,\t1.,10000.,0.3\n*NODE\t\n1,0,0,0\t\n\t2,0,0,0\n*ELEMENT_SOLID\t\n       1       1\t\n*END\t';
        assert.deepStrictEqual(scanString(deck).issues.map(i => [i.line,i.code]), [[0,'format-tab'],[1,'format-tab'],[5,'format-tab']]);
    });

    it('accepts left-aligned neighbors and keeps a shifted full record as a warning', () => {
        const result = scanString('*ELEMENT_SOLID\n123456781       1              2       3       4       5       6       7       8\n123456789       1       1       2       3       4       5       6       7       8');
        assert.deepStrictEqual(result.issues.map(i => [i.line, i.code, i.severity]), [[2, 'format-field-overflow', 'warning']]);
    });

    it('shows the possible joined integer without inventing a decimal interpretation', () => {
        const result = scanString('*NODE\n     1 2\n       1         1.0 2.0');
        const diagnostics = translateFormatDiagnostics(result.issues);
        assert.match(diagnostics[0].message, /“12”/);
        assert.doesNotMatch(diagnostics[1].message, /1\.02\.0/);
    });

    it('detects indented comments across a large-file probe boundary', async () => {
        const file = path.join(makeTempDirectory(path.join(os.tmpdir(), 'lsdyna-comment-')), 'large.k');
        fs.writeFileSync(file, '*NODE\n' + '$test\n'.repeat(174761) + '$\n  $ ANSA\n*END');
        const structure = await buildFileStructure(file, { includeGraphOnly: true });
        assert.deepStrictEqual(structure.formatIssues.map(i => i.code), ['format-comment-indent']);
    });
});

describe('lightweightFormatScanner large files and capping', () => {
    it('finds an indented keyword across a large include probe boundary', async () => {
        const file = path.join(makeTempDirectory(path.join(os.tmpdir(), 'lsdyna-probe-')), 'large.k');
        fs.writeFileSync(file, '$test\n'.repeat(174762) + '$\n  *NODE\n*END');
        const structure = await buildFileStructure(file, { includeGraphOnly: true });
        assert.equal(structure.formatIssues[0].code, 'format-keyword-leading-space');
    });

    it('stays silent on valid comments, titles, PGP blocks, post-*END scratch, touching negatives, and max IDs', () => {
        const valid = scanString([
            '*keyword  ',
            '  $ ANSA indented comment\twith\ttabs',
            '*TITLE',
            '  * Drop Test 1 2\twith\ttab',
            '*PART',
            'Part 1 2\tHeading',
            '$#     pid     secid       mid',
            '         1         1         1',
            '*CONTACT_AUTOMATIC_SINGLE_SURFACE_ID',
            '         1\tContact Title With Tab',
            '         0         0         0         0',
            '*PARAMETER',
            'R Stre_003       1.0',
            '*DEFINE_FUNCTION',
            '         1',
            '\treturn 2 * x;',
            '  *NODE\t',
            '*NODE',
            '99999999-1.234567890E+02-9.876543210E+01 1.000000000E+00       0       0',
            '       110000000',
            '2,,0.0,&Stre_003',
            '*COMMENT',
            '  *NODE\t1 2',
            '-----BEGIN PGP MESSAGE-----',
            '  *NODE\t1 2',
            '-----END PGP MESSAGE-----',
            '*INCLUDE',
            'sub folder/part\tname.k',
            '*END',
            '  *NODE',
            '\t1 2',
        ].join('\n'));
        assert.deepStrictEqual(valid.issues, []);
        assert.equal(valid.omittedCount, 0);
    });

    it('caps per-file issues at 20 and reports exact omitted count', async () => {
        const rows = ['*KEYWORD', '*NODE'];
        for (let i = 1; i <= 35; i++) rows.push(`\t${i},0.0,0.0,0.0`);
        rows.push('*END');
        const summary = await collectDocumentFormatIssuesAsync(rows.length, i => rows[i]);
        assert.equal(summary.issues.length, MAX_FORMAT_ISSUES_PER_FILE);
        assert.equal(summary.omittedCount, 15);

        const translated = translateFormatDiagnostics(summary.issues, summary.omittedCount);
        assert.equal(translated.length, MAX_FORMAT_ISSUES_PER_FILE + 1);
        assert.equal(translated[MAX_FORMAT_ISSUES_PER_FILE].code, 'format-issues-omitted');
        assert.equal(translated[MAX_FORMAT_ISSUES_PER_FILE].severity, vscodeMock.DiagnosticSeverity.Information);
    });
});

describe('foreground and background diagnostic coordination', () => {
    it('deduplicates project format diagnostics while open in editor and restores them on close', async () => {
        const dir = makeTempDirectory(path.join(os.tmpdir(), 'lsdyna-coord-'));
        const subFile = path.join(dir, 'sub.k');
        fs.writeFileSync(subFile, '*KEYWORD\n *NODE\n       1             0.0             0.0             0.0\n*END\n');
        const structure = await buildFileStructure(subFile);

        const projectSets = new Map();
        const projectCollection = {
            set(uri, diags) { projectSets.set(path.normalize(uri.fsPath), diags); },
            delete(uri) { projectSets.delete(path.normalize(uri.fsPath)); },
        };
        const store = createProjectDiagnosticStore(projectCollection);
        const docSets = new Map();
        const docCollection = {
            set(uri, diags) { docSets.set(path.normalize(uri.fsPath), diags); },
            delete(uri) { docSets.delete(path.normalize(uri.fsPath)); },
        };

        try {
            const snapshot = {
                rootFile: subFile,
                files: [subFile],
                missingFiles: [{ fromFile: subFile, fileName: 'missing.k', lineIndex: 0, startChar: 0, endChar: 9 }],
                cycles: [],
                fileStates: new Map([[subFile, { filePath: subFile, state: 'complete', formatIssues: structure.formatIssues }]]),
            };
            store.publish(subFile, collectProjectDiagnostics(snapshot));
            const normSub = path.normalize(subFile);
            assert.equal(projectSets.get(normSub).length, 2);

            const doc = fakeDoc(fs.readFileSync(subFile, 'utf8'), subFile);
            doc.languageId = 'lsdyna';
            await updateDocumentDiagnostics(doc, docCollection, { mode: 'off' });

            assert.equal(docSets.get(normSub).some(d => d.code === 'format-keyword-leading-space'), true);
            assert.deepStrictEqual(projectSets.get(normSub).map(d => d.code), ['missing-include']);

            const prevLang = i18n.getLanguage();
            try {
                clearDocumentDiagnostics(doc, docCollection);
                assert.equal(docSets.has(normSub), false);
                assert.equal(projectSets.get(normSub).some(d => d.code === 'format-keyword-leading-space'), true);
                store.refresh();
            } finally {
                i18n.setLanguage?.(prevLang);
            }
        } finally {
            setForegroundFormatOwner(subFile, false);
            store.dispose();
        }
    });
});
