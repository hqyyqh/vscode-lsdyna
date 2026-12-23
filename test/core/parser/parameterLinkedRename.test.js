'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { inspectLinkedRename } = require('../../../out/core/parser/linkedRename');
const { checkRenameName, evaluateRenameCandidate, verifyRename } = require('../../../out/core/parser/parameterRename');
const { scanKeywordSkeletonFromFile } = require('../../../out/core/scanner/keywordSkeletonScanner');
const { readRenameDeck } = require('../../../out/core/scanner/renameDeck');
const { parameterNavigation } = require('../../../out/core/references/parameterNavigation');

const main = (value, includes) => '*KEYWORD\n*PARAMETER\nRspeed,' + value + '\n*PARAMETER_EXPRESSION\nRvel,&speed/3.6\n' +
    includes.map(f => '*INCLUDE\n' + f + '\n').join('') + '*END';
const node = '*NODE\n1,&speed,0,0\n*END';
const inspect = (roots, files, file = 'front', line = 2, character = 2) =>
    inspectLinkedRename(roots, { file, line, character }, 'speed',
        async key => ({ file: key, lines: files[key].split('\n') }), () => false);

describe('Linked parameter editing', function () {
    it('checks typing without visiting edits and verifies every edit across the old boundary', async () => {
        for (const n of [1, 19, 20, 21, 1001, 10001]) {
            const lines = ['*KEYWORD', '*PARAMETER', 'Rspeed,56', 'Rmass,1500', '*NODE',
                ...Array.from({ length: n - 1 }, (_, i) => (i + 1) + ',&speed,0,0'), '*END'];
            const scope = await inspect(['front'], { front: lines.join('\n') });
            const input = { ...scope, get occurrences() { assert.fail('Typed names must not rebuild rows'); } };
            for (const [value, kind] of [['speed','same'], ['0a','invalid'], ['mass','collision'], ['velocity','ready']])
                assert.equal(checkRenameName(input, value).kind, kind);
            const rows = (await verifyRename(scope, evaluateRenameCandidate(scope, 'velocity'), () => false)).get('front');
            assert.equal(rows.size, n);
            for (const [line, row] of rows) assert.equal(row.after, lines[line].replace('speed', 'velocity'));
        }
    });
    it('keeps the typed length limit aligned with signed fixed fields', async () => {
        const scope = await inspect(['front'], { front: '*KEYWORD\n*PARAMETER\nRspeed,56\n*ELEMENT_SHELL\n -&speed       1       2       3       4       5' });
        assert.equal(scope.maxAllowedLength, 6);
        for (const name of ['veloc', 'veloct', 'velocty', 'speed_limit'])
            assert.equal(checkRenameName(scope, name).kind, evaluateRenameCandidate(scope, name).kind);
    });
    it('follows shared uses transitively and excludes an independent same-name deck', async () => {
        const files = { front: main(56, ['a']), side: main(32, ['a', 'b']), rear: main(40, ['b']),
            standalone: main(60, []), a: node, b: node };
        const scope = await inspect(['rear', 'standalone', 'side', 'front'], files);
        assert.equal(scope.linked.length, 3);
        assert.equal(scope.occurrences.length, 8);
        const candidate = evaluateRenameCandidate(scope, 'velocity');
        const rows = await verifyRename(scope, candidate, () => false);
        assert.equal(rows.has('standalone'), false);
        assert.equal(rows.get('side').get(2).after, 'Rvelocity,32');
        assert.equal(rows.get('front').get(2).after, 'Rvelocity,56');
        assert.equal(rows.get('a').get(1).after, '1,&velocity,0,0');
        assert.equal(rows.get('b').size, 1);
        candidate.rows.get('a').get(1).after = '1,&wrong,0,0';
        await assert.rejects(verifyRename(scope, candidate, () => false), /renameAmbiguous/);
        files.side = files.side.replace('Rspeed,32', 'Rspeed,32\nRvelocity,10');
        const collision = await inspect(['front', 'side'], files);
        assert.equal(evaluateRenameCandidate(collision, 'velocity').kind, 'collision');
    });
    it('deduplicates a common definition and resolves selection at a shared reference', async () => {
        const files = { a: '*INCLUDE\ncommon\n*INCLUDE\nbody', b: '*INCLUDE\ncommon\n*INCLUDE\nbody',
            common: '*PARAMETER\nRspeed,9', body: node };
        const scope = await inspect(['a','b'], files, 'body', 1, 4);
        assert.equal(scope.occurrences.length, 2);
        assert.equal(scope.linked.length, 2);
        await verifyRename(scope, evaluateRenameCandidate(scope, 'v0'), () => false);
    });
    it('ignores unrelated offset diagnostics and still refuses unverified cases', async () => {
        const files = { front: '*KEYWORD\n*PARAMETER\nRspeed,2\n*INCLUDE_TRANSFORM\nbody\n0,0,0,0,0,0,0', body: node };
        assert.equal((await inspect(['front'], files)).occurrences.length, 2);
        for (const card of ['0,0,0,0,0,&foo,0', '0.2,0,0,0,0,0,0', '']) {
            const scoped = await inspect(['front'], { ...files, front: files.front.replace('0,0,0,0,0,0,0', card) });
            assert.equal(scoped.occurrences.length, 2);
            await verifyRename(scoped, evaluateRenameCandidate(scoped, 'v0'), () => false);
        }
        await assert.rejects(inspect(['front'], { front: main(3, []).replace('*END', '*CASE') }), /renameUnsupported/);
    });
    it('edits a parameter in the transform itself and leaves unrelated offsets intact', async () => {
        const files = { front: '*KEYWORD\n*PARAMETER\nRspeed,2\n*INCLUDE_TRANSFORM\nbody\n0.2,0,0,0,0,&speed,0', body: node };
        const scope = await inspect(['front'], files);
        const rows = await verifyRename(scope, evaluateRenameCandidate(scope, 'v0'), () => false);
        assert.equal(rows.get('front').get(5).after, '0.2,0,0,0,0,&v0,0');
        assert.equal(rows.get('body').get(1).after, '1,&v0,0,0');
        files.front = files.front.replace('0.2,0,0,0,0,&speed,0', '        &speed');
        await assert.rejects(inspect(['front'], files), e => e.reason === 'renameTransform' && e.line === 5);
    });
    it('preserves the last unpadded field and fits a nine-character name into a fixed definition', async () => {
        const lines = ['*KEYWORD', '*PARAMETER_EXPRESSION', 'R    VEL_1 56.33*277.778',
            '*INITIAL_VELOCITY_GENERATION', '   2000107         1     0.000&VEL_1', '*END'];
        const scope = await inspectLinkedRename(['front'], { file: 'front', line: 2, character: 6 }, 'VEL_1',
            async file => ({ file, lines }), () => false);
        assert.equal(scope.maxAllowedLength, 9);
        for (const name of ['VEL_2', 'VEL_22', 'VELOCITY1']) {
            const rows = (await verifyRename(scope, evaluateRenameCandidate(scope, name), () => false)).get('front');
            assert.equal(rows.get(2).after, 'R' + name.padStart(9) + ' 56.33*277.778');
            assert.equal(rows.get(4).after, lines[4].replace('VEL_1', name));
        }
        assert.equal(evaluateRenameCandidate(scope, 'VELOCITY12').canApply, false);
    });
    it('keeps all edits beyond the navigation result limit and refuses cancelled replay', async () => {
        const files = { front: main(56, ['body']), side: main(32, ['body']),
            body: '*NODE\n' + '1,&speed,0,0\n'.repeat(1100) + '*END' };
        const scope = await inspect(['front', 'side'], files);
        const candidate = evaluateRenameCandidate(scope, 'v0');
        assert.equal(candidate.changes.length, 1104);
        await assert.rejects(verifyRename(scope, candidate, () => true), /cancelled/);
        const rows = await verifyRename(scope, candidate, () => false);
        assert.equal(rows.get('body').get(1100).after, '1,&v0,0,0');
    });
    it('rejects incompatible shared input formats and missing definitions', async () => {
        const files = { front: main(56, ['body']), side: main(32, ['body']).replace('*INCLUDE', '*INCLUDE+'), body: node };
        await assert.rejects(inspect(['front', 'side'], files), /renameAmbiguous/);
        files.side = '*INCLUDE\nbody\n*END';
        await assert.rejects(inspect(['front', 'side'], files), /renameAmbiguous/);
    });
});

describe('Mesh parameter navigation', function () {
    let dir, b;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dynasense-parameter-scan-'));
        b = path.join(dir, 'mesh.key');
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
    it('recognizes a BOM before the first keyword in the sparse scanner', async () => {
        await fs.promises.writeFile(b, '\uFEFF*NODE\r\n1,2,3,4\r\n2,&old,1,1\r\n*END');
        const deck = await readRenameDeck(b);
        assert.equal(deck.lines[0], '*NODE');
        assert.deepEqual(deck.retained, [0, 2, 3]);
    });
    it('keeps physical positions for mesh format suffixes without retaining numeric rows', async () => {
        for (const header of ['*NODE+', '*NODE%', '*NODE-']) {
            await fs.promises.writeFile(b, header + '\n1,2,3,4\n2,&old,1,1\n*END');
            const deck = await readRenameDeck(b);
            assert.deepEqual(deck.retained, [0, 2, 3]);
            assert.equal(deck.ordinals.get(2), 2);
        }
    });
    it('drops optional hit offsets before rejecting required structure', async () => {
        await fs.promises.writeFile(b, '*NODE\n' + '1,&old,1,1\n'.repeat(10) + '*END');
        const blocks = await scanKeywordSkeletonFromFile(b, { maxStructureBytes: 2600 });
        assert.equal(blocks[0].parameterCandidates, true);
        assert.equal(blocks[0].parameterRows, null);
        assert.equal(blocks[1].keyword, '*END');
    });
    it('retains the last match when a dense mesh falls back to streaming', async () => {
        await fs.promises.writeFile(b, '*NODE\n' + '1,&old,1,1\n'.repeat(4097) + '2,&late,1,1\n*END');
        const [block] = await scanKeywordSkeletonFromFile(b);
        assert.equal(block.parameterRows, null);
        assert.equal(block.parameterCandidates, true);
        const deck = await readRenameDeck(b);
        assert.equal(deck.lines[4098], '2,&late,1,1');
    });
    it('reports missing input as an incomplete reference query', async () => {
        const file = b;
        const index = { parameterContextsByFile: new Map([[file, [{}]]]) };
        const block = { keyword: '*NODE', startLine: 0, parameterRows: [{ offset: 6, length: 14, at: 1, ordinal: 1 }] };
        const result = await parameterNavigation(index, new Map([[file, { keywordBlocks: [block] }]]),
            { filePath: file, name: 'speed', references: true });
        assert.equal(result.incomplete, true);
        assert.ok(result.reasons.includes('on-demand-file-read-failed'));
    });
    it('finds PORDER and the last reference after 64 MiB and preserves physical rows on replay', async () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dynasense-mesh-'));
        const file = path.join(tmp, 'late.key');
        try {
            fs.writeFileSync(file, '*KEYWORD\n*PARAMETER\nRspeed,9\n*CONTROL_FORMING_AUTOPOSITION_PARAMETER\n1,2,3,4,5,6,7,speed\n*NODE\n');
            const batch = '10000001,0.0000000000,1.0000000000,2.0000000000\n'.repeat(25000);
            for (let n = 0; n < 60; n++) fs.appendFileSync(file, batch);
            fs.appendFileSync(file, '2,&speed,0,0\n*END');
            const blocks = await scanKeywordSkeletonFromFile(file);
            const index = { parameterContextsByFile: new Map([[file, [{ inputFormatMode: 'standard' }]]]) };
            const result = await parameterNavigation(index, new Map([[file, { keywordBlocks: blocks }]]),
                { filePath: file, name: 'speed', references: true, includeDeclaration: true });
            assert.equal(result.incomplete, false);
            assert.deepEqual(result.items.map(o => o.line), [2,4,1500006]);
            const deck = await readRenameDeck(file);
            assert.equal(deck.retained.length, 8);
            const scope = await inspectLinkedRename([file], { file, line: 2, character: 2 }, 'speed', async () => deck, () => false);
            assert.equal(scope.occurrences.length, 3);
            await verifyRename(scope, evaluateRenameCandidate(scope, 'v0'), () => false);
        } finally { fs.unlinkSync(file); fs.rmdirSync(tmp); }
    });
});
