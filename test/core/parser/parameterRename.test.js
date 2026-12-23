'use strict';
const assert = require('node:assert/strict');
const { evaluateRenameCandidate, inspectParameterScope, planParameterRename } = require('../../../src/core/parser/parameterRename');
const { scanParameterSymbols } = require('../../../src/core/parser/parameterScanner');

describe('engineering parameter rename', () => {
    const main = '*KEYWORD\n*PARAMETER\nRthick,1\n';
    const row = '*CONTROL_TERMINATION\n    &thick\n*END\n';
    const cursor = { file: 'main', line: 2, character: 2 };
    const plan = (files, where = cursor, to = 't_body', cancel) =>
        planParameterRename('main', where, 'thick', to, async file => {
            if (!Object.hasOwn(files, file)) throw new Error('missing include');
            return { file, lines: files[file].split('\n') };
        }, cancel);
    const inputs = { main: main + '*INCLUDE\npanel\nbumper\ndoor\npanel\n*END\n*INCLUDE\ngone',
        panel: row, door: row, bumper: '*PARAMETER_LOCAL\nRthick,3\n*INCLUDE\ninner\n*END', inner: row };

    it('uses card capacities for comma fields, including empty and expression fields', async () => {
        for (const row of ['1,0,0,0,&thick,0', '1,,,0,&thick,0', '1,<max(1,2)>,0,0,&thick,0']) {
            const read = async file => ({ file, lines: (main + '*NODE\n' + row).split('\n') });
            const scope = await inspectParameterScope('main', cursor, 'thick', read, () => false);
            const result = evaluateRenameCandidate(scope, 'fixity01');
            assert.equal(result.kind, 'overflow');
            assert.deepEqual(result.rows.get('main').get(4).overflow, { used: 9, width: 8 });
            assert.equal(evaluateRenameCandidate(scope, 'fixity1').canApply, true);
        }
        for (const keyword of ['*NODE %', '*NODE +'])
            await plan({ main: main + keyword + '\n1,0,0,0,&thick,0' }, cursor, 'fixity01');
        await plan({ main: main + '*NODE\n1,-&thick,0,0' }, cursor, 'longspeed');
        await assert.rejects(plan({ main: main + '*UNKNOWN\n1,&thick' }), /renameUnsupported/);
    });

    it('uses the declaring include as the base for relative search directories', async () => {
        const path = require('node:path');
        const root = path.resolve('project/main.k');
        const child = path.resolve('project/sub/panel.k');
        const input = new Map([[root, main + '*INCLUDE\nsub/panel.k'],
            [child, '*INCLUDE_PATH_RELATIVE\nparts\n*INCLUDE\nnested.k'], ['nested.k', row]]);
        const result = await planParameterRename(root, { ...cursor, file: root }, 'thick', 't_body', async (name, paths) => {
            if (name === 'nested.k') assert.equal(paths[1], path.resolve('project/sub/parts'));
            const file = name === 'sub/panel.k' ? child : name;
            return { file, lines: input.get(file).split('\n') };
        });
        assert.equal(result.changes.length, 2);
    });

    it('binds from a child, restores the parent and deduplicates physical references', async () => {
        const result = await plan(inputs, { file: 'panel', line: 1, character: 6 });
        assert.deepEqual(result.changes.map(x => x.file), ['main', 'panel', 'door']);
        assert.deepEqual(result.excluded, [
            { file: 'bumper', line: 1, reason: 'local-shadow' },
            { file: 'inner', line: 1, reason: 'local-shadow' },
        ]);
        assert.deepEqual(result.changes.map(x => x.text), ['t_body', '   &t_body', '   &t_body']);
        assert.equal(result.changes[1].cellWidth, 10);
        const local = await plan(inputs, { file: 'inner', line: 1, character: 6 });
        assert.deepEqual(local.changes.map(x => x.file), ['bumper', 'inner']);
    });
    it('rejects conflicting owners, cycles, collisions, incomplete and cancelled reads', async () => {
        await assert.rejects(plan({ main: main + '*INCLUDE\ninner +\n*END', inner: row }), /renameUnsupported/);
        await assert.rejects(plan({ ...inputs, bumper: inputs.bumper.replace('inner', 'panel') }), /renameAmbiguous/);
        await assert.rejects(plan({ ...inputs, door: '*INCLUDE\nmain' }), /renameAmbiguous/);
        await assert.rejects(plan({ ...inputs, door: '*PARAMETER\nRt_body,2' }), /renameCollision/);
        await assert.rejects(plan({ ...inputs, door: '*INCLUDE\nunknown' }), /missing include/);
        await assert.rejects(plan(inputs, cursor, 'foo', () => true), /cancelled/);
        await assert.rejects(plan({ ...inputs, door: '*UNKNOWN\n    &thick' }), /renameUnsupported/);
    });
    for (const depth of [253, 254, 500, 10000]) it('keeps NODE columns at depth ' + depth, async () => {
        const line = '  &thick' + '1'.padStart(16) + '2'.padStart(16) + '3'.padStart(16) + '0'.padStart(8).repeat(2);
        const files = { main: main + '*NODE\n' + '       1\n'.repeat(depth) + line };
        const { changes } = await plan(files, cursor, 'nodeidx');
        const { start, end, text } = changes[1];
        assert.equal(line.slice(0, start) + text + line.slice(end), '&nodeidx' + line.slice(8));
        await assert.rejects(plan(files, cursor, 'nodeidx1'), /cellInputTooWide/);
    });
    it('respects adjacent cells, including a valid longer name, in three fixed formats', async () => {
        for (const [header, width] of [['*ELEMENT_SHELL', 8], ['*NODE%', 10], ['*NODE+', 20]]) {
            const lines = [header, '&A'.padStart(width) + '12345678'];
            const refs = scanParameterSymbols(2, i => lines[i]).references;
            assert.deepEqual(refs.map(x => x.name), ['A']);
            assert.equal(refs[0].cell.width, width);
        }
    });
    it('handles bare expressions, continuations, comma expressions and negation', async () => {
        const { changes } = await plan({ main: main + '*PARAMETER_EXPRESSION\nRnext,thick+1\n          +thick\n*NODE\n1,<thick+1>,0,0\n*CONTROL_TERMINATION\n   -&thick' });
        assert.deepEqual(changes.map(x => x.line), [2, 4, 5, 7, 9]);
        assert.equal(changes.at(-1).text, '  -&t_body');
    });
    it('keeps character expressions and their continuations as literal text', async () => {
        const { changes } = await plan({ main: main + '*PARAMETER_EXPRESSION\nClabel,thick\n          thick\nRval,thick+thick' });
        assert.deepEqual(changes.map(c => c.line), [2, 6, 6]);
    });
    it('handles PORDER and rejects oversized comma IDs', async () => {
        const input = '*CONTROL_FORMING_AUTOPOSITION_PARAMETER\n' + ' '.repeat(70) + '     thick\n1,2,3,4,5,6,7,thick';
        const { changes } = await plan({ main: main + input });
        assert.deepEqual(changes.slice(1).map(c => c.text), ['    t_body', 't_body']);
        await assert.rejects(plan({ main: main + '*NODE\n&thick,1,2,3' }, cursor, 'nodeidx1'));
    });
    it('keeps a column-one keyword after a commented-out END', async () => {
        const { changes } = await plan({ main: main + '*COMMENT\n *END\n *INCLUDE\nignored\n' + row + row });
        assert.deepEqual(changes.map(x => x.line), [2, 8]);
    });
});

describe('parameter rename cursor and error bounds', () => {
    const main = '*KEYWORD\n*PARAMETER\nRthick,1\n';
    const row = '*CONTROL_TERMINATION\n    &thick\n*END\n';
    const plan = (files, where, to = 't_body') =>
        planParameterRename('main', where, 'thick', to, async file => {
            if (!Object.hasOwn(files, file)) throw new Error('missing include');
            return { file, lines: files[file].split('\n') };
        });
    const inputs = { main: main + '*INCLUDE\npanel\ndoor\n*END', panel: row, door: row };

    it('accepts trailing caret on a token end without matching an abutting identifier', async () => {
        const trailing = await plan(inputs, { file: 'main', line: 2, character: 6 });
        assert.deepEqual(trailing.changes.map(x => x.file), ['main', 'panel', 'door']);
        const refTrailing = await plan(inputs, { file: 'panel', line: 1, character: 10 });
        assert.deepEqual(refTrailing.changes.map(x => x.file), ['main', 'panel', 'door']);
        await assert.rejects(
            plan({ main: main + '*ELEMENT_SHELL\n' + '      &A12345678       1       2       3       4\n*PARAMETER\nIA,1\n' },
                { file: 'main', line: 4, character: 8 }, 'B'),
            err => err.reason === 'cannotRenameSymbol',
        );
    });
    it('uses line -1 for file-level errors', async () => {
        await assert.rejects(
            plan({ ...inputs, door: '*INCLUDE\nmain' }, { file: 'main', line: 2, character: 2 }),
            err => err.reason === 'renameAmbiguous' && err.line === -1,
        );
    });
});

describe('two-phase scope inspection and live evaluation', () => {
    const readFrom = files => async file => {
        if (!Object.hasOwn(files, file)) throw new Error('missing include');
        return { file, lines: files[file].split('\n') };
    };

    it('computes column budget, bottleneck, keyword header and occupied names', async () => {
        const files = {
            main: '*KEYWORD\n*PARAMETER\nRthick,1\nIexisting,2\n*INCLUDE\nnode.k\n*END\n',
            'node.k': '*NODE\n  &thick               1               2               3       0       0\n*END\n',
        };
        const scope = await inspectParameterScope('main', { file: 'main', line: 2, character: 2 }, 'thick', readFrom(files));
        assert.equal(scope.maxAllowedLength, 7);
        assert.equal(scope.bottleneck.file, 'node.k');
        assert.equal(scope.bottleneck.line, 1);
        assert.equal(scope.bottleneck.keywordHeader, '*NODE');
        assert.equal(scope.bottleneck.cellWidth, 8);
        assert.deepEqual(scope.occupiedNames.get('existing'), { file: 'main', line: 3 });

        assert.equal(evaluateRenameCandidate(scope, 'thick').kind, 'same');
        assert.equal(evaluateRenameCandidate(scope, 'pi').kind, 'invalid');
        assert.equal(evaluateRenameCandidate(scope, 'existing').kind, 'collision');
        assert.equal(evaluateRenameCandidate(scope, 't_body').kind, 'ready');
        assert.equal(evaluateRenameCandidate(scope, 't_body').canApply, true);

        const tight = evaluateRenameCandidate(scope, 't_body1');
        assert.equal(tight.kind, 'ready');
        assert.equal(tight.canApply, true);

        const over = evaluateRenameCandidate(scope, 't_body12');
        assert.equal(over.kind, 'overflow');
        assert.equal(over.canApply, false);
        assert.equal(over.overflowCount, 1);
        assert.equal(over.rows.get('node.k').get(1).status, 'overflow');
    });
});

describe('rename binding and preview invariants', () => {
    const read = files => async file => ({ file, lines: files[file].split('\n') });
    const root = '*KEYWORD\n*PARAMETER\nRthick,1\n';
    const cursor = { file: 'main', line: 2, character: 3 };
    const inspect = tail => inspectParameterScope('main', cursor, 'thick', read({ main: root + tail }));
    it('tracks every edit on the same row, including individual overflow boundaries', async () => {
        const scope = await inspect('*NODE\n  &thick          &thick          &thick          &thick       0       0\n*PARAMETER_EXPRESSION\nRtotal,thick*2+thick');
        const valid = evaluateRenameCandidate(scope, 't_body');
        const rows = valid.rows.get('main');
        assert.equal(rows.get(4).count, 4);
        assert.equal(rows.get(4).changes.length, 4);
        assert.equal(rows.get(4).after.slice(56), '       0       0');
        assert.equal(rows.get(6).changes.length, 2);
        assert.equal(rows.get(6).after, 'Rtotal,t_body*2+t_body');
        assert.equal(valid.changes.length, 7);
        const over = evaluateRenameCandidate(scope, 't_body12');
        assert.equal(over.canApply, false);
        assert.equal(over.rows.get('main').get(4).changes[0].text.slice(8), '2');
        assert.equal(over.overflowCount, 1);
    });
    it('checks comma fields independently and prevents capturing bare references', async () => {
        const scope = await inspect('*NODE\n&thick,<thick+1>,2,3\n*PARAMETER_EXPRESSION\nRtotal,foo*2');
        assert.equal(evaluateRenameCandidate(scope, 'foo').kind, 'collision');
        assert.equal(evaluateRenameCandidate(scope, 't_body12').kind, 'overflow');
    });
    it('permits unrelated sibling locals and replays the same include order', async () => {
        const files = { main: '*KEYWORD\n*INCLUDE\none\ntwo\n*END',
            one: '*PARAMETER_LOCAL\nRthick,1\n*CONTROL_TERMINATION\n    &thick',
            two: '*PARAMETER_LOCAL\nRother,2\n*CONTROL_TERMINATION\n    &other' };
        const result = await planParameterRename('main', { file: 'one', line: 1, character: 2 }, 'thick', 'other', read(files));
        assert.deepEqual(result.changes.map(c => c.file), ['one', 'one']);
    });
    for (const flag of ['', '1', '2', '3', '4', '5']) {
        it('blocks overlapping local definitions with DFLAG ' + (flag || 'default'), async () => {
            const files = { main: '*KEYWORD\n' + (flag ? '*PARAMETER_DUPLICATION\n' + flag + '\n' : '') + '*INCLUDE\none',
                one: '*PARAMETER_LOCAL\nRthick,1\n*INCLUDE\ntwo',
                two: '*PARAMETER_LOCAL\nRthick,2\n*CONTROL_TERMINATION\n    &thick' };
            await assert.rejects(planParameterRename('main', { file: 'one', line: 1, character: 2 }, 'thick', 'other', read(files)), /renameDuplicateLocal/);
        });
    }
});
