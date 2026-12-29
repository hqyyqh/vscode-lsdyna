'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { trackTempDirectories } = require('../support/tempDirectories');
const { evaluateStation, findCurveCardLine, freshHistory, resolveAnchor, stepHint } = require('../../src/client/learn/check');
const { createCopy, inspect, compare, curveSfoValue, exercise, saveProgress } = require('../../src/client/learn/practice');
const { page } = require('../../src/client/learn/page');
const { buildInlineMarkdown } = require('../../src/client/learn/inlineGuide');
const course = require('../../src/client/learn/course');

describe('DynaSense Learn barrier-case storage and evaluation', () => {
    let dir;
    const makeTempDir = trackTempDirectories();
    beforeEach(async () => {
        // Resolve Windows short names in TEMP the same way as the practice store.
        dir = await fs.realpath(makeTempDir(path.join(require('node:os').tmpdir(), 'dynasense-learn-unit-')));
    });

    it('checks the new LCID line after applying the ID option, not the previous search', async () => {
        const record = await createCopy(dir, 3);
        const copy = await inspect(dir, record.id);
        copy.disk['loads.k'] = copy.files['loads.k'].replace('_RIGID\n', '_RIGID_ID\n$# ID HEADING\n' + ' '.repeat(80) + '\n')
            .replace('201       1.0', '201       1.2');
        const history = { ...freshHistory(), staged: true, applied: true };
        const check = line => evaluateStation(copy, 3, undefined, null, null, {
            getActiveSession: () => ({
                state: 'ready', identity: { scope: { rootFile: path.join(copy.root, 'main.k') }, id: '201' },
                locations: [{ role: 'definition', filePath: path.join(copy.root, 'curves.k') },
                    { role: 'reference', filePath: path.join(copy.root, 'loads.k'), line }],
            }),
        }, null, history);
        assert.deepEqual(await check(4), ['open', 'stage', 'apply']);
        assert.deepEqual(await check(6), ['open', 'stage', 'apply', 'verify-curve']);
        assert.deepEqual(resolveAnchor(copy, 3, new Set(['apply'])), ['loads.k', 6, 37]);
    });

    it('creates an isolated 6-file rigid-barrier copy with version 3 persistence', async () => {
        const record = await createCopy(dir, 0);
        assert.equal(record.version, 3);
        const { files, disk } = await inspect(dir, record.id);
        assert.deepEqual(Object.keys(files).sort(), ['barrier.k', 'check.k', 'curves.k', 'loads.k', 'main.k', 'transform.k']);
        assert.ok(compare(files, disk));
        assert.ok(disk['main.k'].includes('*INCLUDE_TRANSFORM'));
        assert.ok(disk['loads.k'].includes('*BOUNDARY_PRESCRIBED_MOTION_RIGID'));
        assert.ok(disk['curves.k'].includes('*DEFINE_CURVE'));
        record.station = 2;
        record.completed = { assemble: ['scan', 'repair', 'hover-inc'] };
        await saveProgress(dir, record);
        assert.deepEqual((await inspect(dir, record.id)).record, record);
    });

    it('rejects foreign paths, hard links, added files, forged markers, and old versions', async () => {
        await assert.rejects(inspect(dir, '../main.k'));
        await assert.rejects(inspect(dir, 'DynaSense-A-0123456789abcdef0123456789abcdef'));
        for (const kind of ['link', 'extra', 'marker', 'version']) {
            const record = await createCopy(dir, 0);
            const root = path.join(dir, record.id);
            if (kind === 'link') await fs.link(path.join(root, 'main.k'), path.join(dir, 'link'));
            if (kind === 'extra') await fs.writeFile(path.join(root, 'extra.k'), '');
            if (kind === 'marker') await fs.writeFile(path.join(root, '.dynasense-learn'), 'fake');
            if (kind === 'version') await fs.writeFile(root + '.json', JSON.stringify({ ...record, version: 2 }));
            await assert.rejects(inspect(dir, record.id));
        }
    });

    it('evaluates assemble, curve, completions/fixed-width, params/checks, and conditional manual stations', async () => {
        const a = await inspect(dir, (await createCopy(dir, 0)).id);
        const b = await inspect(dir, (await createCopy(dir, 0)).id);
        const tree = {
            scanPhase: 'complete',
            root: { filePath: path.join(a.root, 'main.k') },
            missingPaths: new Set([path.join(a.root, 'missing-curves.k')]),
            resolvedPaths: new Map(['main.k', 'barrier.k', 'transform.k', 'loads.k', 'check.k'].map(f => [path.join(a.root, f), true])),
        };
        assert.deepEqual(await evaluateStation(a, 0, undefined, tree, null, null, null, freshHistory()), ['scan']);
        assert.deepEqual(await evaluateStation(b, 0, undefined, tree, null, null, null, freshHistory()), []);

        const fixedMain = a.files['main.k'].replace('missing-curves.k', 'curves.k');
        await fs.writeFile(path.join(a.root, 'main.k'), fixedMain);
        tree.missingPaths.clear();
        tree.resolvedPaths.set(path.join(a.root, 'curves.k'), true);
        const aRepaired = await inspect(dir, a.record.id);
        const h0 = { ...freshHistory(), hoverInclude: true };
        assert.deepEqual(await evaluateStation(aRepaired, 0, undefined, tree, null, null, null, h0), ['scan', 'repair', 'hover-inc']);

        const h1 = { ...freshHistory(), hoverCurve: true };
        assert.deepEqual(await evaluateStation(aRepaired, 1, undefined, tree, { _mode: 'recursive' }, null, null, h1), ['kw-scope', 'hover-curve']);

        const h2 = { ...freshHistory(), enumChecked: true };
        const withHeader = a.files['curves.k'].replace('*DEFINE_CURVE\n', '*DEFINE_CURVE\n$#    lcid      sidr       sfa       sfo      offa      offo    dattyp     lcint\n');
        await fs.writeFile(path.join(a.root, 'curves.k'), curveSfoValue(withHeader, '1.2'));
        assert.deepEqual(await evaluateStation(await inspect(dir, a.record.id), 2, undefined, null, null, null, null, h2), ['header', 'enum', 'fixed']);

        const h4 = { ...freshHistory(), hoverParam: true };
        assert.deepEqual(await evaluateStation(aRepaired, 4, undefined, null, null, null, null, h4), ['hover-param']);
        await fs.writeFile(path.join(a.root, 'check.k'), a.files['check.k'].replace(/(\r?\n)\r?\n/, '$1'));
        assert.deepEqual(await evaluateStation(await inspect(dir, a.record.id), 4, undefined, null, null, null, null, h4), ['hover-param', 'fix-blank']);

        const h5 = { ...freshHistory(), hoverManual: true, manualOpened: true };
        assert.deepEqual(await evaluateStation(aRepaired, 5, undefined, null, null, null, null, h5), ['hover-kw', 'open-manual']);

        // Active-file anchor keeps comment card visible when navigating across files (Step 3 loads.k, Step 5 main.k after F12)
        const fakeEditor = name => ({ document: { fileName: path.join(aRepaired.root, name), isClosed: false } });
        assert.deepEqual(resolveAnchor(aRepaired, 2, new Set(['header']), fakeEditor('loads.k'), [fakeEditor('loads.k')]), ['loads.k', 4, 29]);
        assert.deepEqual(resolveAnchor(aRepaired, 4, new Set(['hover-param', 'jump-param']), fakeEditor('main.k'), [fakeEditor('main.k')]), ['main.k', 5, 0]);
        assert.deepEqual(resolveAnchor(aRepaired, 4, new Set(['hover-param', 'jump-param']), fakeEditor('check.k'), [fakeEditor('check.k')]), ['check.k', 4, 0]);
        assert.ok(stepHint(aRepaired, 0, new Set(['scan']), true).includes('$(refresh)'));
    });
});

describe('DynaSense Learn spatial guide, conditional manual, and Webview rendering', () => {
    it('preserves 80-char curve SFO column geometry and locates shifted lines after header insertion', () => {
        const original = exercise()['curves.k'];
        const updated = curveSfoValue(original, '1.2');
        assert.equal(original.length, updated.length);
        assert.equal(findCurveCardLine(updated).line, 4);
        const withHeader = updated.replace('*DEFINE_CURVE\n', '*DEFINE_CURVE\n$#    lcid      sidr       sfa       sfo\n');
        assert.equal(findCurveCardLine(withHeader).line, 5);
        assert.throws(() => curveSfoValue(original, '12345678901'));
    });

    it('renders clean native home list with conditional 5-step vs 6-step manual gate', () => {
        assert.equal(course.stations.length, 5);
        assert.equal(course.activeStations(false).length, 5);
        assert.equal(course.activeStations(true).length, 6);
        for (const zh of [true, false]) {
            const home5 = page(zh, 1, 'home', undefined, undefined, '<script>', false);
            assert.ok(home5.includes("default-src 'none'"));
            assert.ok(home5.includes('&lt;script&gt;'));
            assert.ok(!home5.includes('<svg'));
            assert.ok(!home5.includes('sim-sandbox'));
            assert.match(home5, /data-count="5"/);
            assert.ok(!home5.includes('data-action="start:5"'));

            const home6 = page(zh, 2, 'home', undefined, undefined, '', true);
            assert.match(home6, /data-count="6"/);
            assert.ok(home6.includes('data-action="start:5"'));

            const done = page(zh, 3, 'tour', {
                id: 'DynaSense-T-' + '0'.repeat(32), version: 3, station: 5, completed: {}, skipped: [], paused: false,
            }, undefined, '', false);
            assert.ok(done.includes(zh ? '练习已完成' : 'Practice complete'));

            const sc = page(zh, 4, 'shortcuts');
            assert.match(sc, /sc-filter/);
            assert.match(sc, /<kbd>Ctrl\+K Ctrl\+I<\/kbd>/);
            assert.match(sc, /<kbd>Ctrl\+K Ctrl\+0<\/kbd>/);
        }
        assert.ok(course.manualStation.zh.action.includes('*CONTROL_TERMINATION'));
        assert.ok(course.stations[0].tasks[0].zh[0].includes('$(warning)'));
        assert.ok(!course.stations[1].tasks[2].zh[0].includes('右键 `201`'));
    });

    it('formats concise inline guide Markdown with real codicons across core + conditional manual stops', () => {
        const row = findCurveCardLine(exercise()['curves.k']).text;
        const expectedIcons = {
            assemble: '$(refresh)',
            curve: '$(split-horizontal)',
            edit: '$(list-selection)',
            manager: '$(settings-gear)',
            params: '$(symbol-variable)',
            manual: '$(book)',
        };
        for (const zh of [true, false]) {
            const all = course.activeStations(true);
            for (let i = 0; i < all.length; i++) {
                const st = all[i];
                const record = { id: 'DynaSense-T-' + '0'.repeat(32), version: 3, station: i, completed: {}, skipped: [], paused: false };
                const md = buildInlineMarkdown({ zh, hasManual: true, record, doneTasks: [st.tasks[0].id], curveRow: row });
                assert.ok(md.includes('command:extension.dynasenseLearn?'));
                assert.ok(md.includes('$(check)'));
                assert.ok(md.includes('$(circle-large-outline)'));
                assert.ok(md.includes(expectedIcons[st.id]), `${st.id} should include ${expectedIcons[st.id]}`);
                assert.ok(md.includes('  \n'));
                assert.ok(!md.includes('### '));
                assert.ok(!md.includes('[[') && !md.includes('{{icon:') && !md.includes('&nbsp;'));
                if (st.id === 'edit') assert.ok(md.includes('SFO 1.0'));
            }
        }
    });
});
