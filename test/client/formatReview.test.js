'use strict';
const assert = require('node:assert/strict');
const { fakeDoc } = require('../support/helpers');
const { scanDocumentFormats, updateDocumentDiagnostics, clearDocumentDiagnostics } = require('../../out/client/runtime/diagnostics/includeDiagnostics');
const { reportData, provideFormatActions } = require('../../out/client/runtime/diagnostics/formatActions');
const { hideGroup, reviewFor, setReview, sameKind } = require('../../out/client/services/formatReview');

describe('Temporary LS-DYNA format review', function () {
    this.timeout(30000);
    const node = '    10 1' + '               0'.repeat(3);
    const rows = ['*NODE', ...Array(22).fill(node), '*NODE', node, '*ELEMENT_SOLID', '    30 1       2'];
    const doc = fakeDoc(rows.join('\n'), '/secret/impact.k');
    const findings = [];
    before(async () => {
        doc.version = 1;
        await scanDocumentFormats(doc, () => true, (issue, keyword, block, mode) => {
            findings.push({ issue, keyword, block, mode });
            return true;
        });
    });
    afterEach(() => {
        setReview(doc, []);
        clearDocumentDiagnostics(doc, { delete() {} });
    });
    const scan = () => scanDocumentFormats(doc, () => true, reviewFor(doc)?.filter);

    it('filters before the display cap, with accurate remaining counts', async () => {
        assert.equal(findings.length, 24);
        hideGroup(doc, { target: findings[0], scope: 'one', count: 1 });
        const result = await scan();
        assert.equal(result.issues[0].line, 2);
        assert.equal(result.issues[19].line, 21);
        assert.equal(result.omittedCount, 3);
    });

    it('keeps a different block visible and replaces narrower groups without double counting', async () => {
        hideGroup(doc, { target: findings[1], scope: 'one', count: 1 });
        hideGroup(doc, { target: findings[0], scope: 'block', count: 22 });
        assert.equal(reviewFor(doc).groups.length, 1);
        assert.deepEqual((await scan()).issues.map(i => i.line), [24, 26]);
        hideGroup(doc, { target: findings[22], scope: 'file', count: 23 });
        assert.equal(reviewFor(doc).groups.length, 1);
        assert.deepEqual((await scan()).issues.map(i => i.field), ['EID']);
        setReview(doc, []);
        assert.equal((await scan()).issues[0].line, 1);
    });

    it('separates modes, fields, diagnostic types and document instances', () => {
        const f = findings[0];
        const match = (values, mode = f.mode) => sameKind(f, { ...f.issue, ...values }, f.keyword, mode);
        assert.equal(match({ field: 'X' }), false);
        assert.equal(match({ code: 'format-field-overflow' }), false);
        assert.equal(match({}, 'i10'), false);
        hideGroup(doc, { target: f, scope: 'file', count: 23 });
        assert.equal(reviewFor({ ...doc }), undefined);
        doc.version++;
        assert.equal(reviewFor(doc), undefined);
    });

    it('preserves the real error on publication and cancels stale scans', async () => {
        hideGroup(doc, { target: findings[0], scope: 'file', count: 23 });
        let shown;
        await updateDocumentDiagnostics(doc, { set: (_, items) => { shown = items; } });
        assert.deepEqual(shown.filter(d => d.code === 'format-split-number').map(d => d.range.start.line), [26]);
        assert.equal(await scanDocumentFormats(doc, () => false), null);
    });

    it('excludes original input, paths and diagnostic samples from the default report', () => {
        const data = reportData(findings[0], '3.3.0', 'gbk');
        assert.equal(data.keyword, '*NODE');
        assert.equal(data.rule, 'format-split-number');
        assert.deepEqual(data.columns, [1, 8]);
        assert.doesNotMatch(JSON.stringify(data), /secret|impact|10 1|sample|message/);
    });

    it('offers no actions on other sources or the truncation summary', () => {
        const diagnostics = [{ source: 'other', code: 'format-tab' }, { source: 'lsdyna', code: 'format-issues-omitted' }];
        assert.deepEqual(provideFormatActions(doc, {}, { diagnostics }), []);
    });
});
describe('Format review commands', function () {
    const api = require('../support/vscode-mock');
    const { registerFormatReview } = require('../../out/client/runtime/diagnostics/formatActions');
    const doc = fakeDoc('*NODE\n    10 1\n    10 2\n*NODE\n    10 3', '/private/id.k');
    const calls = new Map();
    const context = { subscriptions: [], extension: { packageJSON: { version: '3.3.0' } } };
    let saved, copied, scanned, changed;
    beforeEach(() => {
        saved = [api.commands, api.window, api.workspace, api.env];
        doc.version = 1;
        copied = scanned = undefined;
        api.window = { ...api.window, activeTextEditor: { document: doc }, tabGroups: { onDidChangeTabs: () => ({}) } };
        api.commands = { registerCommand: (name, fn) => { calls.set(name, fn); return {}; },
            executeCommand: (...args) => { scanned = args; } };
        api.workspace = { ...api.workspace, onDidChangeTextDocument: fn => { changed = fn; return {}; } };
        api.env = { ...api.env, clipboard: { writeText: text => { copied = JSON.parse(text); } } };
        registerFormatReview(context, () => {}, () => 'main.k');
    });
    afterEach(() => {
        setReview(doc, []);
        for (const item of context.subscriptions.splice(0)) item.dispose?.();
        [api.commands, api.window, api.workspace, api.env] = saved;
    });
    const run = (id, line = 1) => calls.get('dynasense.formatAction')(doc.uri, doc.version, id, 'format-split-number', line, 4);
    it('shows the affected counts, respects cancel and restores before scanning the root', async () => {
        api.window.showQuickPick = rows => { assert.deepEqual(rows.map(r => r.count), [2, 3]); };
        await run('reviewBatch');
        assert.equal(reviewFor(doc), undefined);
        api.window.showQuickPick = rows => rows.find(r => r.scope === 'file' || r.scan);
        await run('reviewBatch');
        assert.equal(reviewFor(doc).groups[0].count, 3);
        await calls.get('extension.reviewFormat')();
        assert.equal(reviewFor(doc), undefined);
        assert.deepEqual(scanned, ['extension.scanIncludeTree', 'main.k']);
    });
    it('restores on edit and rejects a stale scope selection', async () => {
        await run('reviewOne');
        assert.equal(reviewFor(doc).groups.length, 1);
        changed({ document: doc, contentChanges: [{}] });
        assert.equal(reviewFor(doc), undefined);
        api.window.showQuickPick = rows => { doc.version++; return rows[0]; };
        await run('reviewBatch');
        assert.equal(reviewFor(doc), undefined);
    });
    it('keeps feedback separate and includes only a deliberately approved fixed-width line', async () => {
        api.window.showQuickPick = rows => rows[0];
        await run('reviewFeedback');
        assert.ok(copied && !('input' in copied));
        assert.equal(reviewFor(doc), undefined);
        const choices = ['input', 'copy'];
        api.window.showQuickPick = rows => { const id = choices.shift(); return rows.find(r => r.id === id); };
        api.window.showInputBox = ({ value }) => value;
        await run('reviewFeedback');
        assert.equal(copied.input, '    10 1');
        assert.doesNotMatch(JSON.stringify(copied), /private|10 2/);
    });
});
