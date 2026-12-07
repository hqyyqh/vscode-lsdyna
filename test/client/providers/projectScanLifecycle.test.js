const assert = require('node:assert/strict');
const path = require('node:path');
const vscode = require('vscode');
const { ProjectSessions } = require('../../../out/worker/projectSessions');
const { ProjectKeywordPages } = require('../../../out/client/providers/projectKeywordPages');
const { LsdynaKeywordIndexProvider } = require('../../../out/client/providers/keywordIndexProvider');
const { registerViewScanCancellation, withViewScanProgress } = require('../../../out/client/services/viewScanProgress');
const { LsdynaIncludeTreeProvider } = require('../../../out/client/providers/includeTreeProvider');
const { followProjectStructure } = require('../../../out/client/services/projectSessionClient');

describe('progressive project sidebars', () => {
    for (const command of ['extension.cancelIncludeScan', 'extension.cancelKeywordScan']) {
        it(command + ' stops both project views while leaving other subscriptions alone', async () => {
            const progress = vscode.window.withProgress, register = vscode.commands.registerCommand;
            const commands = new Map(), context = { subscriptions: [] }, tokens = [];
            vscode.commands.registerCommand = (id, run) => { commands.set(id, run); return { dispose() {} }; };
            vscode.window.withProgress = (_, task) => task({ report() {} });
            const run = (id, root) => withViewScanProgress(id, 'scan', (_, token) => {
                tokens.push(token);
                return new Promise(resolve => token.onCancellationRequested(resolve));
            }, root);
            try {
                registerViewScanCancellation(context);
                const views = [run('lsdynaIncludeTree', 'main.k'), run('lsdynaKeywordIndex', 'main.k'),
                    run('lsdynaEntityReferences'), run('other', 'other.k')];
                commands.get(command)();
                assert.deepEqual(tokens.map(t => t.isCancellationRequested), [true, true, false, false]);
                context.subscriptions.forEach(sub => sub.dispose()); await Promise.all(views);
            } finally { vscode.window.withProgress = progress; vscode.commands.registerCommand = register; }
        });
    }

    it('updates both copies of a shared leaf without rebuilding an unrelated branch', async () => {
        const root = path.resolve('root.k'), shared = path.resolve('shared.k'), sibling = path.resolve('sibling.k');
        const provider = new LsdynaIncludeTreeProvider({});
        const include = (filePath, lineIndex) => ({ type: 'include', fromFile: root, filePath, lineIndex, sequence: lineIndex + 1 });
        const pages = [
            { state: 'scanning', rows: [include(shared, 0), include(shared, 1), include(sibling, 2)] },
            { state: 'complete', rows: [{ type: 'file', filePath: shared, state: 'complete', size: 0 }] }
        ];
        let unchanged, touched = [], counts;
        const build = provider._buildItemFromTreeNode.bind(provider);
        provider._buildItemFromTreeNode = (node, ...args) => { touched.push(node.filePath); return build(node, ...args); };
        await followProjectStructure(async req => {
            if (req.action === 'open') return { lease: 'L', generation: 1 };
            if (req.action === 'read') return { ...pages.shift(), after: 3, pending: false };
        }, root, {}, event => {
            touched = []; provider.applyStructurePage(event, root);
            if (event.state === 'scanning') unchanged = provider.root.children[2];
            counts = event.counts;
        });
        assert.equal(provider.root.children[2], unchanged);
        assert.deepEqual(touched, [shared, shared, root]);
        assert.deepEqual(counts, { discovered: 3, completed: 1, missing: 0, failed: 0 });
        assert.ok(provider.root.children[0].description.includes('0 B'));
        assert.equal(provider.root.children[2].fileSizeVal, undefined);
        assert.notEqual(provider.root.children[0].id, provider.root.children[1].id);
    });
    it('retains the last keyword group across a concurrent commit and reads the next revision', async () => {
        const sessions = Object.create(ProjectSessions.prototype);
        const entry = { key: 'p', generation: 1, committed: 1, build: 'b', state: 'scanning' };
        sessions.entries = new Map([['p', entry]]);
        sessions.leases = new Map([['L', entry]]);
        let advance = false, retired = false;
        entry.store = { async projectRows() {
            if (advance) { advance = false; entry.committed++; }
            return { total: 1, values: [{ type: 'group', key: 'NODE', count: entry.committed }] };
        }};
        const pages = new ProjectKeywordPages(async req => req.action === 'status'
            ? { state: entry.state, sequence: entry.committed } : retired ? { state: 'stale' } : sessions.keywordPage(req),
            { lease: 'L', generation: 1 }, 'main.k', () => {});
        const groups = async () => { await pages.status(); return pages.children('keyword'); };
        assert.equal((await groups())[0].label, 'NODE');
        entry.committed++; advance = true;
        assert.equal((await groups())[0].label, 'NODE');
        assert.match((await groups())[0].description, /3/);
        entry.committed++; retired = true;
        assert.equal((await groups())[0].label, 'NODE');
    });

    it('releases the keyword subscription when stopped during a status request', async () => {
        const progress = vscode.window.withProgress, register = vscode.commands.registerCommand;
        const commands = new Map(), actions = [], context = { subscriptions: [] };
        vscode.commands.registerCommand = (name, fn) => { commands.set(name, fn); return { dispose() {} }; };
        vscode.window.withProgress = (_, task) => task({ report() {} });
        let pending;
        const ready = new Promise(resolve => pending = resolve);
        const provider = new LsdynaKeywordIndexProvider({ projectSession: async (req, token) => {
            actions.push(req.action);
            if (req.action === 'open') return { lease: 'L', generation: 1 };
            if (req.action === 'status') {
                pending();
                return new Promise((_, reject) => token.onCancellationRequested(() =>
                    reject(Object.assign(Error('Cancelled'), { name: 'CancellationError' }))));
            }
        }});
        try {
            registerViewScanCancellation(context);
            const scan = provider.scan({ rootFile: path.resolve('example.k') });
            await ready;
            commands.get('extension.cancelKeywordScan')();
            assert.equal(await scan, false);
            assert.deepEqual(actions, ['open', 'status', 'release']);
            assert.equal(provider.scanState, 'stopped');
        } finally {
            provider.dispose();
            context.subscriptions.forEach(item => item.dispose());
            vscode.window.withProgress = progress; vscode.commands.registerCommand = register;
        }
    });

    it('refreshes an expired continuation at its group and discards late replies from the old generation', async () => {
        const group = { projectPage: { keyword: 'NODE' } }, next = { parent: group, projectPage: { ...group.projectPage, offset: 30, revision: 1 } };
        const refreshed = [], handle = { lease: 'L', generation: 1 };
        let finish;
        const pages = new ProjectKeywordPages(async req => {
            if (req.action === 'status') return req.generation === 1 ? { state: 'stale', generation: 2 } : { state: 'scanning', sequence: 3 };
            if (req.offset) return { state: 'stale', reason: 'revision' };
            return new Promise(resolve => finish = resolve);
        }, handle, 'main.k', () => assert.fail('An old page cannot create a keyword'), item => refreshed.push(item));
        assert.deepEqual(await pages.children('keyword', next), []);
        assert.deepEqual(await pages.children('keyword', next), []);
        assert.deepEqual(refreshed, [group]);
        const old = pages.children('keyword');
        await pages.status(); finish({ rows: [{ type: 'keyword' }], revision: 1 });
        assert.deepEqual(await old, []);
    });

    it('reopens a retired keyword lease once and releases a late replacement after stop', async () => {
        for (const stopDuringOpen of [false, true]) {
            const releases = [];
            let finishOpen, count = 0;
            const pages = new ProjectKeywordPages(async req => {
                if (req.action === 'open') {
                    count++;
                    return new Promise(resolve => { finishOpen = resolve; });
                }
                if (req.action === 'release') { releases.push(req.lease); return; }
                return { state: 'stale', generation: req.generation };
            }, { lease: 'old', generation: 1 }, 'main.k', () => {});
            const reading = pages.status();
            await new Promise(resolve => setImmediate(resolve));
            if (stopDuringOpen) await pages.stop();
            finishOpen({ lease: 'new', generation: 2 });
            assert.equal((await reading).state, 'stale');
            await pages.status();
            await pages.stop();
            assert.equal(count, 1);
            assert.deepEqual(releases.sort(), ['new', 'old']);
        }
    });

    it('releases a late open reply after the view is disposed', async () => {
        const original = vscode.window.withProgress, actions = [];
        vscode.window.withProgress = (_, task) => task({ report() {} });
        let finish;
        const provider = new LsdynaKeywordIndexProvider({ projectSession: async req => {
            actions.push(req.action);
            if (req.action === 'open') return new Promise(resolve => finish = resolve);
        }});
        try {
            const scan = provider.scan({ rootFile: path.resolve('closing.k') });
            provider.dispose(); finish({ lease: 'L', generation: 1 });
            assert.equal(await scan, false);
            assert.deepEqual(actions, ['open', 'release']);
        } finally { vscode.window.withProgress = original; }
    });

    it('shows a wait while the status request is pending and clears it when results arrive', async () => {
        const progress = vscode.window.withProgress, now = Date.now, interval = global.setInterval;
        const view = { visible: true };
        let tick, clock = now();
        vscode.window.withProgress = (_, task) => task({ report() {} });
        Date.now = () => clock;
        global.setInterval = callback => { tick = callback; return undefined; };
        const provider = new LsdynaKeywordIndexProvider({ projectSession: async req => {
            if (req.action === 'open') return { lease: 'L', generation: 1 };
            if (req.action === 'status') {
                clock += 11000; tick();
                assert.match(view.message, /11/);
                return { state: 'complete', sequence: 1 };
            }
        }});
        try {
            provider.attachTreeView(view);
            assert.equal(await provider.scan({ rootFile: path.resolve('slow.k') }), true);
            assert.doesNotMatch(view.message, /11/);
        } finally {
            provider.dispose(); Date.now = now; global.setInterval = interval; vscode.window.withProgress = progress;
        }
    });

    it('keeps the new generation running when an older page read fails', async () => {
        for (const method of ['keywordPage', 'read']) {
            const sessions = Object.create(ProjectSessions.prototype);
            const entry = { key: 'project', generation: 1, sequence: 2, committed: 2, build: 'old', state: 'scanning' };
            entry.store = { async projectRows() { entry.generation++; throw Error('Old generation expired'); } };
            sessions.entries = new Map([[entry.key, entry]]); sessions.leases = new Map([['L', entry]]);
            const result = await sessions[method]({ lease: 'L', generation: 1 });
            assert.equal(result.state, 'stale'); assert.equal(result.reason, undefined);
            assert.equal(entry.state, 'scanning'); assert.equal(entry.error, undefined);
        }
    });
});
