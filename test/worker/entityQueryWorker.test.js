'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { createWorkerPool } = require('../../out/worker/workerPool');

describe('Entity source analysis', () => {
    const { EntityQueryWorker } = require('../../out/worker/entityQueryWorker');
    let worker;
    afterEach(async () => { await worker.dispose(); });
    it('retries an unpublished source read once and honors cancellation between attempts', async () => {
        worker = new EntityQueryWorker(async () => { throw Error('unexpected scan'); }, undefined, 0);
        let calls = 0;
        const token = { isCancellationRequested: false };
        worker.sourceAnalysis = async () => {
            if (++calls === 1) throw Object.assign(Error('changed'), { name: 'ScanChangedError' });
            return { status: 'stale' };
        };
        assert.deepEqual(await worker.sourceAnalysisWithRetry({}, token), { status: 'stale' });
        assert.equal(calls, 2);
        worker.sourceAnalysis = async () => {
            ++calls;
            token.isCancellationRequested = true;
            return { status: 'stale' };
        };
        await assert.rejects(worker.sourceAnalysisWithRetry({}, token), { name: 'CancellationError' });
        assert.equal(calls, 3);
    });
    it('keeps validation and cancellation when low memory disables scanning', async () => {
        let scans = 0;
        worker = new EntityQueryWorker(async () => { scans++; throw Error('unexpected scan'); }, undefined, 0);
        const file = path.resolve('missing-low-memory.k');
        const request = { rootFile: file, filePath: file, scope: 'single-file', line: 0, id: 1, targetKind: 'curve' };
        assert.deepEqual((await worker.query(request)).result.reasons, ['entity-query-low-memory']);
        assert.deepEqual((await worker.sourceAnalysis(request)).reasons, ['entity-query-low-memory']);
        await assert.rejects(worker.sourceAnalysis({ ...request, rootFile: 'relative.k' }), /Invalid source/);
        await assert.rejects(worker.query({ ...request, id: 0 }), /Invalid entity/);
        await assert.rejects(worker.query(request, { isCancellationRequested: true }), { name: 'CancellationError' });
        await assert.rejects(worker.sourceAnalysis(request, { isCancellationRequested: true }), { name: 'CancellationError' });
        worker.invalidate(file); await worker.stats();
        assert.equal(scans, 0);
    });
});

function registerIncludeInventoryTests(input, requestFor) {
    it('reuses verified nested paths without collapsing repeated parameter scopes', async () => {
        const { pool, file } = input(1);
        fs.writeFileSync(file, '*KEYWORD\n*INCLUDE\nchild.k\n*PARAMETER\nRbase,2\n*INCLUDE\nchild.k\n*END');
        fs.writeFileSync(path.join(path.dirname(file), 'child.k'), '*INCLUDE\nleaf.k\n');
        fs.writeFileSync(path.join(path.dirname(file), 'leaf.k'), '*NODE\n1,&base,0,0');
        const page = await pool.projectSession({ ...requestFor(file), scope: 'project' });
        assert.deepEqual(page.reasons, []);
        assert.equal(page.incomplete, false);
        const use = page.items.find(row => row.kind === 'use');
        assert.deepEqual([use.occurrences, use.missing, use.targetCounts], [2, 1, [1]]);
    });

    it('locates missing includes and keeps earlier unbound uses conclusive', async () => {
        const { pool, file } = input(1);
        fs.writeFileSync(file, '*KEYWORD\n*NODE\n1,&before,0,0\n*INCLUDE\nmissing.k\n*NODE\n2,&after,0,0\n*END');
        const page = await pool.projectSession({ ...requestFor(file), scope: 'project' });
        assert.deepEqual(page.reasons, ['missing-include']);
        assert.deepEqual(page.items.filter(r => r.kind === 'use').map(r => [r.name, r.uncertain]),
            [['before', false], ['after', true]]);
        const issue = page.items.find(r => r.kind === 'include');
        assert.deepEqual([issue.name, issue.line, issue.filePath], ['missing.k', 4, file]);
    });
}

function registerInventoryTests(input) {
    const requestFor = file => ({ protocolVersion: require('../../out/shared/indexPages').INDEX_PROTOCOL_VERSION,
        action: 'source-analysis', rootFile: file, scope: 'single-file', filePath: file,
        mode: 'parameter-inventory', line: 0, offset: 0 });

    it('pages the inventory without mixing revisions and resolves bare dependencies in record order', async () => {
        const { pool, file } = input(1);
        const text = '*KEYWORD\n*PARAMETER\nRbase,2\n*PARAMETER_EXPRESSION\nRcalc,sin(pi)+base+lost\n*NODE\n' +
            Array.from({ length: 230 }, (_, i) => (i + 1) + ',&base,0,0').join('\n') + '\n*END';
        fs.writeFileSync(file, text);
        const request = requestFor(file);
        const first = await pool.projectSession(request);
        assert.equal(first.more, true);
        assert.deepEqual(first.items.slice(2, 4).map(r => [r.name, r.missing]), [['base', 0], ['lost', 1]]);
        const next = { ...request, revision: first.revision, offset: first.items.length };
        const second = await pool.projectSession(next);
        assert.equal(second.more, false);
        assert.equal(first.items.length + second.items.length, 234);
        assert.equal(second.items.at(-1).line, 235);
        fs.writeFileSync(file, text.replace('Rbase,2', 'Rbase,200'));
        assert.equal((await pool.projectSession(next)).status, 'stale');
    });

    registerIncludeInventoryTests(input, requestFor);

    it('keeps shared file locations distinct from the number of Include occurrences', async () => {
        const { pool, file } = input(1);
        fs.writeFileSync(file, '*KEYWORD\n*INCLUDE\nchild.k\n*PARAMETER\nRbase,2\n*INCLUDE\nchild.k\n*END');
        fs.writeFileSync(path.join(path.dirname(file), 'child.k'), '*NODE\n1,&base,0,0');
        const page = await pool.projectSession({ ...requestFor(file), scope: 'project' });
        assert.equal(page.items.length, 2);
        assert.equal(page.items[1].occurrences, 2);
        assert.equal(page.items[1].missing, 1);
        assert.equal(page.items[1].targets.length, 1);
        assert.deepEqual(page.items[1].targetCounts, [1]);
    });

    it('ignores exponents and text while tracking unknown operands in numeric fields', async () => {
        const { pool, file } = input(1);
        fs.writeFileSync(file, '*KEYWORD\n*PARAMETER\nRbase,2\n*PARAMETER_EXPRESSION\nRcalc,1.e-3+2.D+4+1.e5+base\n' +
            '*TITLE\nTitle,<test>\n*PART\nTitle,<part>\n1,1,1\n*DEFINE_FUNCTION\n1\nf(x),<other>\n' +
            '*NODE\n1,<max(base,2)+lost>,0,0\n*END');
        const { items } = await pool.projectSession(requestFor(file));
        assert.deepEqual(items.filter(row => row.kind === 'use').map(row => row.name), ['base', 'base', 'lost']);
    });

    it('filters character values before paging numeric suggestions across decks', async () => {
        const { pool, file } = input(1);
        const defs = Array.from({ length: 201 }, (_, i) => 'Ca' + i + ',text\nRb' + i + ',2').join('\n');
        fs.writeFileSync(file, '*KEYWORD\n*PARAMETER\n' + defs + '\nRspeed,3\n*NODE\n1,&,0,0\n*END');
        const request = { ...requestFor(file), mode: 'parameter-completion', prefix: '', line: 406, character: 3 };
        const first = await pool.projectSession(request);
        assert.equal(first.more, true);
        assert.equal(first.items.length, 200);
        const next = await pool.projectSession({ ...request, revision: first.revision, offset: first.items.length });
        assert.deepEqual(next.items.map(item => item.name), ['b99', 'speed']);
        assert.equal(next.more, false);
    });

    it('keeps successful values and counts repeated bindings even if another occurrence fails', () => {
        const { parameterInventory } = require('../../out/core/references/parameterInventory');
        const file = 'part.k';
        const contexts = [10, null, 10].map((value, i) => {
            const binding = { filePath: file, definitionLine: i === 1 ? 1 : 0, definitionStart: 1,
                occurrenceId: String(i), parameterType: 'R', name: 'x', value };
            return { initialBindings: new Map([['X', binding]]),
                timeline: [{ definitionBinding: { ...binding, definitionLine: 0 }, lineIndex: 4, updates: [] }] };
        });
        const data = parameterInventory({ parameterContextsByFile: new Map([[file, contexts]]) }, new Set());
        const [definition] = data.definitions.values();
        assert.deepEqual(definition.values, ['10']);
        assert.equal(definition.unresolved, true);
        data.inFile(file, contexts)({ lineIndex: 3, nameStartChar: 2, name: 'x' }, '*NODE');
        assert.deepEqual(data.uses[0].targetCounts, [2, 1]);
        assert.equal(data.uses[0].missing, 0);
    });

    it('counts an ignored duplicate without assigning it any uses', async () => {
        const { pool, file } = input(1);
        fs.writeFileSync(file, '*KEYWORD\n*PARAMETER\nRbase,2\nRbase,3\n*NODE\n1,&base,0,0\n*END');
        const { items } = await pool.projectSession(requestFor(file));
        assert.equal(items[1].inactive, true);
        assert.deepEqual(items[2].targets, [JSON.stringify([file, 2, 1])]);
    });

    it('binds mutable references to the value visible before each use', async () => {
        const { pool, file } = input(1);
        fs.writeFileSync(file, '*KEYWORD\n*PARAMETER_MUTABLE\nRbase,2\n*PARAMETER_EXPRESSION\nRbase,base+1\n*NODE\n1,&base,0,0\n*END');
        const inventory = await pool.projectSession(requestFor(file));
        assert.deepEqual(inventory.items.map(row => [row.kind, row.line]), [
            ['definition', 2], ['definition', 4], ['use', 4], ['use', 6]]);
        for (const [i, row] of inventory.items.slice(2).entries()) {
            const definition = inventory.items[i];
            assert.deepEqual(row.targets, [JSON.stringify([file, definition.line, definition.start])]);
        }
    });
}

describe('Background entity query pages', function() {
    this.timeout(60000);
    const pools = [];
    afterEach(async () => { for (const pool of pools.splice(0)) await pool.dispose(); });
    const temporary = require('../support/tempDirectories').trackTempDirectories();
    function input(count = 450) {
        const root = temporary(path.join(os.tmpdir(), 'entity-worker-')), file = path.join(root, 'model.k');
        fs.writeFileSync(file, '*NODE\n' + '       1\n'.repeat(count));
        const pool = createWorkerPool({ workerPath: path.resolve('out/worker/scanWorker.js'),
            entityStorageDirectory: path.join(root, 'storage') }); pools.push(pool);
        return { pool, file, request: { rootFile: file, scope: 'single-file', id: 1, targetKind: 'node' } };
    }
    registerInventoryTests(input);
    it('routes parameter queries through scoped pages and expires values after disk changes', async () => {
        const { pool, file } = input(1);
        const original = '*KEYWORD\n*PARAMETER_MUTABLE\nRbase,2\n*PARAMETER_EXPRESSION\nRbase,base+1\n*NODE\n1,&base,0,0\n*END';
        fs.writeFileSync(file, original);
        const request = { protocolVersion: require('../../out/shared/indexPages').INDEX_PROTOCOL_VERSION,
            action: 'source-analysis', rootFile: file, scope: 'single-file', filePath: file, line: 6, character: 4 };
        const complete = () => pool.projectSession({ ...request, mode: 'parameter-completion', prefix: 'ba' });
        assert.equal((await complete()).items[0].value, 3);
        const navigate = await pool.projectSession({ ...request, mode: 'parameter-navigation', name: 'base',
            declaration: false, references: false, includeDeclaration: true });
        assert.equal(navigate.status, 'ready'); assert.equal(navigate.items.length, 1);
        assert.equal(navigate.items[0].line, 4);
        const differentCase = await pool.projectSession({ ...request, mode: 'parameter-navigation', name: 'BASE',
            declaration: false, references: false, includeDeclaration: true });
        assert.deepEqual(differentCase.items, navigate.items, 'case variants resolve to the same definition');
        const refs = await pool.projectSession({ ...request, line: 2, character: 2, mode: 'parameter-navigation',
            name: 'base', declaration: true, references: true, includeDeclaration: true });
        assert.deepEqual(refs.items.map(row => row.line), [2, 4, 4, 6]);
        fs.writeFileSync(file, original.replace('Rbase,2', 'Rbase,20'));
        assert.equal((await complete()).items[0].value, 21);
        const outside = await pool.projectSession({ ...request, filePath: path.join(path.dirname(file), 'outside.k'),
            mode: 'parameter-completion', prefix: '' });
        assert.deepEqual(outside.items, []); assert.equal(outside.incomplete, true);
        await assert.rejects(pool.projectSession({ ...request, mode: 'parameter-navigation', name: 'BASE',
            declaration: false, references: true, includeDeclaration: true, character: -1 }), /Invalid parameter query/);
        assert.equal(fs.readFileSync(file, 'utf8'), original.replace('Rbase,2', 'Rbase,20'));
    });
    it('searches explicit current-file references without following includes and refreshes candidate metadata', async () => {
        const { pool, file } = input(1);
        const request = { protocolVersion: require('../../out/shared/indexPages').INDEX_PROTOCOL_VERSION,
            action: 'source-analysis', rootFile: file, scope: 'single-file', filePath: file,
            line: 1, character: 2, mode: 'parameter-navigation', name: 'base', declaration: true,
            references: true, includeDeclaration: true };
        fs.writeFileSync(file, '*PARAMETER\nRbase,2\n*NODE\n1,0,0,0\n*INCLUDE\nmissing.k\n*END');
        assert.deepEqual((await pool.projectSession(request)).items.map(row => row.line), [1]);
        fs.writeFileSync(file, '*PARAMETER\nRbase,2\n*NODE\n1,&base,0,0\n*INCLUDE\nmissing.k\n*END');
        const updated = await pool.projectSession(request);
        assert.equal(updated.incomplete, false);
        assert.deepEqual(updated.items.map(row => row.line), [1,3]);
        assert.ok(updated.items.every(row => row.filePath === file));
        const definition = await pool.projectSession({ ...request, references: false });
        assert.ok(definition.reasons.includes('parameter-project-context-unavailable'),
            'file-only reference search does not relax definition or completion scope checks');
    });

    it('matches the complete scanner when switching demanded curve, part and node namespaces', async () => {
        const { pool, file } = input(1);
        fs.writeFileSync(file, '*KEYWORD\n*NODE\n1,0,0,0\n2,1,0,0\n3,1,1,0\n4,0,1,0\n' +
            '*ELEMENT_SHELL\n1,7,1,2,3,4\n*PART\npart\n7,0,5\n' +
            '*MAT_ELASTIC\n5,1,1,0.3\n*DEFINE_CURVE\n9\n0,0\n1,1\n*LOAD_BODY_Z\n9,1.0\n*END\n');
        const snapshot = await require('../../out/core/project/projectIndexer').buildProjectIndex(file, { singleFileOnly: true });
        const service = new (require('../../out/core/references/entityReferenceQueryService').EntityReferenceQueryService)();
        for (const [targetKind, id] of [['curve', 9], ['part', 7], ['node', 1], ['curve', 9]]) {
            const expected = await service.queryById(snapshot, id, targetKind);
            const actual = await pool.queryEntity({ rootFile: file, scope: 'single-file', targetKind, id });
            assert.equal(actual.status, 'ready');
            const positions = rows => rows.map(row => [row.role, row.filePath, row.line, row.startCharacter, row.endCharacter]);
            assert.deepEqual(positions(actual.result.locations), positions(expected.locations), targetKind);
            const labels = rows => rows.map(row => [row.entityId, row.entityKind, row.entityName]);
            assert.deepEqual(labels(actual.result.locations), labels(expected.locations), targetKind);
            for (const row of actual.result.locations.filter(row => row.role === 'reference'))
                assert.ok(actual.result.page.groupCounts[row.entityKind || ''] > 0);
            assert.equal(actual.result.state, expected.state, targetKind);
        }
    });

    it('omits mesh facts without removing keyword blocks or reusing full-policy SQLite results', async () => {
        const { pool, file } = input(1);
        const source = '*KEYWORD\n*NODE\n1,0,0,0\n*ELEMENT_SHELL\n1,7,1,1,1,1\n' +
            '*PART\npart\n7,0,5\n*MAT_ELASTIC\n5,1,1,0.3\n*DEFINE_CURVE\n9\n0,0\n1,1\n*LOAD_BODY_Z\n9,1\n*END\n';
        fs.writeFileSync(file, source);
        const request = { rootFile: file, scope: 'single-file', targetKind: 'part', id: 7 };
        const full = await pool.queryEntity(request);
        assert.ok(full.result.locations.some(row => row.role === 'reference'));
        const filtered = await pool.queryEntity({ ...request, excludeMeshEntities: true });
        assert.equal(filtered.result.page.counts.reference, 0);
        assert.equal(filtered.result.page.counts.definition, 1);
        assert.equal((await pool.queryEntity(request)).result.page.counts.reference, full.result.page.counts.reference);
        const curve = await pool.queryEntity({ ...request, targetKind: 'curve', id: 9, excludeMeshEntities: true });
        assert.equal(curve.result.page.counts.definition, 1);
        assert.equal(curve.result.page.counts.reference, 1);
        const node = await pool.queryEntity({ ...request, targetKind: 'node', id: 1, excludeMeshEntities: true });
        assert.equal(node.result.state, 'unsupported');
        const index = await require('../../out/core/scanner/fileIndexBuilder').buildFileIndex(file, { excludeMeshEntities: true });
        assert.ok(index.keywordBlocks.some(block => block.keyword === '*NODE'));
        assert.ok(index.keywordBlocks.some(block => block.keyword === '*ELEMENT_SHELL'));
        assert.equal(fs.readFileSync(file, 'utf8'), source);
    });

    it('returns only result pages, preserves counts, and expires cursors after edits', async () => {
        const { pool, file, request } = input();
        const first = await pool.queryEntity(request);
        assert.equal(first.status, 'ready'); assert.equal(first.result.locations.length, 200);
        assert.equal(first.result.page.counts.definition, 450);
        assert.equal(first.result.state, 'ambiguous');
        assert.equal((await pool.queryEntity({ ...request, id: 2, cursor: first.result.page.next.definition })).status, 'expired');
        assert.equal(first.snapshot, undefined); assert.equal(first.result.referenceIndex, undefined);
        assert.ok(!JSON.stringify(first).includes('fileIndexes'));
        const second = await pool.queryEntity({ ...request, cursor: first.result.page.next.definition });
        const third = await pool.queryEntity({ ...request, cursor: second.result.page.next.definition });
        assert.equal(second.result.locations.length, 200); assert.equal(third.result.locations.length, 50);
        assert.equal(third.result.page.next.definition, undefined);
        assert.equal(new Set([...first.result.locations, ...second.result.locations, ...third.result.locations].map(item => item.line)).size, 450);
        fs.appendFileSync(file, '       1\n');
        assert.equal((await pool.queryEntity({ ...request, cursor: first.result.page.next.definition })).status, 'expired');
        const fresh = await pool.queryEntity(request);
        assert.equal(fresh.result.page.counts.definition, 451);
    });
    it('restores resolved pages after worker restart without rebuilding a project snapshot', async () => {
        const { EntityQueryWorker } = require('../../out/worker/entityQueryWorker');
        const root = temporary(path.join(os.tmpdir(), 'entity-resolved-')), file = path.join(root, 'model.k');
        fs.writeFileSync(file, '*KEYWORD\n*NODE\n' + '       1\n'.repeat(450));
        const indexer = require('../../out/core/project/projectIndexer').createProjectIndexer({
            getFileSignature: require('../../out/core/cache/entityFileRevision').entityFileSignature });
        const firstWorker = new EntityQueryWorker((file, options, progress, token) =>
            indexer.buildProjectIndex(file, { ...options, cancellationToken: token }, progress), path.join(root, 'storage'));
        pools.push(firstWorker);
        const request = { rootFile: file, scope: 'single-file', id: 1, targetKind: 'node' };
        const first = await firstWorker.query(request);
        await firstWorker.dispose();
        let rebuilds = 0;
        const restored = new EntityQueryWorker(async () => { rebuilds++; throw Error('Unexpected project rebuild'); }, path.join(root, 'storage'));
        pools.push(restored);
        const again = await restored.query(request);
        assert.deepEqual(again, first);
        const second = await restored.query({ ...request, cursor: again.result.page.next.definition });
        const third = await restored.query({ ...request, cursor: second.result.page.next.definition });
        assert.deepEqual([second.result.locations.length, third.result.locations.length], [200, 50]);
        assert.equal(rebuilds, 0);
        fs.appendFileSync(file, '       2\n');
        await assert.rejects(restored.query(request), /Unexpected project rebuild/);
        assert.equal(rebuilds, 1);
    });

    it('invalidates resolved pages when a higher-priority Include appears without editing existing files', async () => {
        const { pool, file } = input(1), root = path.dirname(file), fallback = path.join(root, 'fallback');
        fs.mkdirSync(fallback);
        const curve = id => '*DEFINE_CURVE\n' + id + '\n0,0\n1,1\n';
        fs.writeFileSync(path.join(fallback, 'child.k'), curve(1));
        fs.writeFileSync(file, '*KEYWORD\n*INCLUDE_PATH\n' + fallback + '\n*INCLUDE\nchild.k\n*END\n');
        const request = { rootFile: file, scope: 'project', targetKind: 'curve', id: 1 };
        const first = await pool.queryEntity(request);
        assert.equal(first.result.page.counts.definition, 1);
        fs.writeFileSync(path.join(root, 'child.k'), curve(2));
        const changed = await pool.queryEntity(request);
        assert.equal(changed.result.page.counts.definition, 0);
        assert.notEqual(changed.revision, first.revision);
    });

    it('cancels one subscriber without cancelling an identical query still awaited by another', async () => {
        const { pool, request } = input(500);
        let callback;
        const token = { isCancellationRequested: false, onCancellationRequested: cb => {
            callback = cb; return { dispose() {} };
        } };
        const cancelled = pool.queryEntity(request, null, token);
        const waiting = pool.queryEntity(request);
        token.isCancellationRequested = true; callback();
        await assert.rejects(cancelled, { name: 'CancellationError' });
        assert.equal((await waiting).result.page.counts.definition, 500);
    });
    it('reports and clears the persistent generations through the worker without changing model content', async () => {
        const { pool, file, request } = input(20), original = fs.readFileSync(file);
        await pool.queryEntity(request);
        const before = await pool.controlEntityIndex('stats');
        assert.ok(before.sqlite.generations >= 1); assert.ok(before.sqlite.bytes > 0);
        assert.equal(before.memoryBudget, 256 * 1024 * 1024);
        const cleared = await pool.controlEntityIndex('clear');
        assert.ok(cleared.cleared.removed >= 1); assert.equal(cleared.sqlite.generations, 0);
        assert.equal((await pool.queryEntity(request)).result.page.counts.definition, 20);
        assert.deepEqual(fs.readFileSync(file), original);
        await assert.rejects(pool.controlEntityIndex('delete-model'), /Invalid entity index operation/);
    });
    it('clears SQLite through the loader before recycling its worker and rebuilds on demand', async () => {
        const root = temporary(path.join(os.tmpdir(), 'entity-loader-')), file = path.join(root, 'model.k');
        fs.writeFileSync(file, '*NODE\n       1\n');
        const loader = require('../../out/worker/projectIndexLoader').createProjectIndexLoader({
            workerPath: path.resolve('out/worker/scanWorker.js'), entityStorageDirectory: path.join(root, 'storage') });
        pools.push(loader);
        assert.equal(await loader.getEntityIndexStats(), null);
        const request = { rootFile: file, scope: 'single-file', id: 1, targetKind: 'node' };
        await loader.queryEntity(request);
        assert.ok((await loader.getEntityIndexStats()).sqlite.generations >= 1);
        const cleared = await loader.clearPersistentCache();
        assert.ok(cleared.entityIndex.cleared.removed >= 1);
        assert.equal(await loader.getEntityIndexStats(), null);
        assert.equal((await loader.queryEntity(request)).result.page.counts.definition, 1);
    });
    it('retries persistence initialization after cancellation rather than disabling SQLite', async () => {
        const { EntityIndexStore } = require('../../out/core/cache/entityIndexStore');
        const { EntityQueryWorker } = require('../../out/worker/entityQueryWorker');
        const root = temporary(path.join(os.tmpdir(), 'entity-init-cancel-')), file = path.join(root, 'model.k');
        fs.writeFileSync(file, '*NODE\n       1\n');
        const indexer = require('../../out/core/project/projectIndexer').createProjectIndexer({
            getFileSignature: require('../../out/core/cache/entityFileRevision').entityFileSignature });
        const diagnostics = [], worker = new EntityQueryWorker((file, options, progress, token) =>
            indexer.buildProjectIndex(file, { ...options, cancellationToken: token }, progress),
            path.join(root, 'storage'), undefined, undefined, error => diagnostics.push(error), 1234);
        pools.push(worker);
        let opened, resume;
        const ready = new Promise(resolve => { opened = resolve; }), gate = new Promise(resolve => { resume = resolve; });
        const original = EntityIndexStore.open;
        const originalPrune = EntityIndexStore.prototype.prune, ages = [];
        EntityIndexStore.prototype.prune = function(age, ...args) { ages.push(age); return originalPrune.call(this, age, ...args); };
        EntityIndexStore.open = async (...args) => { const store = await original(...args); opened(); await gate; return store; };
        const request = { rootFile: file, scope: 'single-file', id: 1, targetKind: 'node' }, token = { isCancellationRequested: false };
        try {
            const pending = worker.query(request, token);
            await ready; token.isCancellationRequested = true; resume();
            await assert.rejects(pending, { name: 'CancellationError' });
        } finally { resume(); EntityIndexStore.open = original; EntityIndexStore.prototype.prune = originalPrune; }
        assert.deepEqual(ages, [1234]);
        assert.equal((await worker.query(request)).result.page.counts.definition, 1);
        assert.ok((await worker.stats()).sqlite); assert.deepEqual(diagnostics, []);
    });
});
