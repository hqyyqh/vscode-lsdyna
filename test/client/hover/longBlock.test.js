'use strict';
const assert = require('node:assert/strict');
const { fakeDoc } = require('../../support/helpers');
const vscode = require('../../support/vscode-mock');
const { LsdynaFieldHoverProvider, LsdynaFieldCompletionProvider, setFileIndexForTesting } =
    require('../../../out/extension')._internals;

const keyword = '*CONSTRAINED_RIGID_BODIES';
const row = '    141001    101401         0';
const token = { isCancellationRequested: false };
function model(last, head = 1, name = keyword) {
    const doc = fakeDoc('$\n'.repeat(head - 1) + name + ('\n' + row).repeat(last - head), '/test/long-field.key');
    doc.version = 1;
    return doc;
}
function complete(doc, line, col = 6, cancellation = token) {
    return new LsdynaFieldCompletionProvider().provideCompletionItems(doc,
        new vscode.Position(line, col), cancellation, { triggerKind: 0 });
}
function hover(doc, line) {
    return new LsdynaFieldHoverProvider().provideHover(doc, new vscode.Position(line, 6), token);
}

describe('Cold long-block field requests', function () {
    this.timeout(30000);
    for (const indexed of [false, true]) {
        for (const last of [255, 256, 257, 258, 259, 511, 512, 513, 520, 4096, 4097, 4098, 10000]) {
            it(`resolves both providers independently at line ${last}, indexed=${indexed}`, async () => {
                const doc = model(last);
                if (indexed) setFileIndexForTesting(doc.uri.fsPath, {
                    documentVersion: 1, keywordBlocks: [{ keyword, startLine: 0, endLine: last - 1 }],
                });
                try {
                    const items = await complete(doc, last - 1);
                    assert.deepEqual(items.map(item => item.label.split(' ')[0]), ['PIDC', 'IFLAG']);
                    const result = await hover(model(last), last - 1);
                    assert.ok(result);
                    assert.equal(result.range.start.character, 0);
                    assert.equal(result.range.end.character, 10);
                } finally {
                    if (indexed) setFileIndexForTesting(doc.uri.fsPath, null);
                }
            });
        }
    }
});

const { resolveFieldLocation, updateFieldLocation } = require('../../../out/client/runtime/presentation/fieldLocation');

describe('Long field location and checkpoint safety', function () {
    this.timeout(30000);
    it('follows shifted boundaries and shares work when one consumer cancels', async () => {
        const doc = model(10001, 51);
        const cancel = { isCancellationRequested: false };
        const pos = new vscode.Position(9999, 6);
        let reads = 0;
        const read = doc.lineAt;
        doc.lineAt = line => { reads++; return read(line); };
        const a = resolveFieldLocation(doc, pos, cancel);
        const b = resolveFieldLocation(doc, pos, token);
        cancel.isCancellationRequested = true;
        assert.equal((await a).status, 'cancelled');
        assert.equal((await b).keywordLine, 50);
        assert.ok(reads < 10000);
        reads = 0;
        for (const line of [306, 307, 308, 10000]) {
            assert.equal((await resolveFieldLocation(doc, new vscode.Position(line, 6))).keywordLine, 50);
        }
        assert.ok(reads < 12, reads);
        assert.equal((await complete(doc, 307)).length, 2);
    });

    it('protects opaque ranges including indented stars and rechecks changed headers', async () => {
        for (const head of ['*COMMENT', '*COMMENT_NOECHO', '*COMMENT  *NODE']) {
            const doc = model(600, 1, head);
            const read = doc.lineAt;
            doc.lineAt = line => line === 500 ? { text: '    *NODE' } : read(line);
            assert.equal(await hover(doc, 490), null);
            assert.deepEqual(await complete(doc, 599), []);
            assert.equal(await hover(doc, 599), null);
            doc.version++;
            doc.lineAt = line => line === 500 ? { text: keyword } : read(line);
            assert.equal((await complete(doc, 599)).length, 2);
        }
    });

    it('never publishes after document replacement, cancellation or an unreadable prefix', async () => {
        const doc = model(10000);
        const first = complete(doc, 9999);
        doc.version++;
        assert.deepEqual(await first, []);
        const cancel = { isCancellationRequested: false };
        const pending = complete(doc, 9999, 6, cancel);
        cancel.isCancellationRequested = true;
        assert.deepEqual(await pending, []);
        const read = doc.lineAt;
        doc.lineAt = line => { if (line === 9901) throw Error('unavailable'); return read(line); };
        assert.deepEqual(await complete(doc, 9999), []);
    });

    it('reuses the proven ordinal only after a same-row edit and rejects a new COMMENT boundary', async () => {
        const doc = model(10000);
        const read = doc.lineAt;
        let reads = 0;
        doc.lineAt = line => { reads++; return read(line); };
        assert.equal((await complete(doc, 9999)).length, 2);
        const change = (line, text) => {
            doc.version++;
            doc.lineAt = i => { reads++; return i === line ? { text } : read(i); };
            updateFieldLocation({ document: doc, contentChanges: [{ range: new vscode.Range(line, 0, line, 30), text }] });
        };
        change(9999, row.replace('141001', '141002'));
        reads = 0;
        assert.equal((await complete(doc, 9999)).length, 2);
        assert.ok(await new LsdynaFieldHoverProvider().provideHover(doc, new vscode.Position(9998, 24), token));
        assert.ok(reads < 500, reads);
        change(9998, '*COMMENT');
        assert.deepEqual(await complete(doc, 9999), []);
    });

    it('keeps template numbers and limits header completion to the same block', async () => {
        const doc = fakeDoc([keyword, ...Array(520).fill(row), '$', ...Array(530).fill('$ note'), row].join('\n'));
        doc.version = 1;
        const template = await complete(doc, 1052, 0);
        assert.ok(template.some(item => item.sortText === '0_520'));
        const header = await complete(doc, 521, 1);
        assert.ok(header.some(item => item.label.includes('pidl')));
        const next = fakeDoc([keyword, '$#', ...Array(520).fill('$'), '*NODE', row].join('\n'));
        next.version = 1;
        assert.deepEqual(await complete(next, 1, 2), []);
    });
});

describe('Repeated field layouts beyond the retained prefix', function () {
    this.timeout(30000);
    it('restores ORTHO card positions across checkpoints when jumping between elements', async () => {
        const head = '20870445 2000026';
        const nodes = '       1'.repeat(10);
        const directions = ['               1               0               0', '               0               1               0'];
        const group = [head, nodes, ...directions, '$ comment', head + nodes.slice(0, 64), ...directions];
        const doc = fakeDoc('*ELEMENT_SOLID_ORTHO' + ('\n' + group.join('\n')).repeat(700));
        doc.version = 1;
        for (const start of [5201, 265, 4097]) {
            for (const [offset, expected] of [[0, 'PID'], [1, 'N2'], [2, 'A2'], [3, 'D2'], [5, 'PID'], [7, 'D2']]) {
                const labels = (await complete(doc, start + offset, 2)).map(item => item.label);
                assert.ok(labels.some(label => label.startsWith(expected + ' ')), [start, offset, labels].join(':'));
            }
        }
    });
    for (const key of ['NODE', 'ELEMENT_SHELL', 'ELEMENT_SOLID', 'ELEMENT_BEAM', 'DEFINE_CURVE']) {
        it('matches the short layout for ' + key, async () => {
            const doc = fakeDoc('*' + key + ('\n' + '       1'.repeat(10)).repeat(5110));
            doc.version = 1;
            const labels = async i => (await complete(doc, i, 2)).map(item => item.label);
            const short = await labels(4);
            assert.ok(short.length);
            assert.deepEqual(await labels(5100), short);
            assert.ok(await hover(doc, 5100));
        });
    }
});

describe('Field index sources and limits', () => {
    const { keywordStructureState } = require('../../../out/client/runtime/presentation/documentPresentation');
    const { documentPresentationCache } = require('../../../out/client/runtime/workspace');
    const pos = new vscode.Position(519, 6);
    const block = { startLine: 0, endLine: 519, keyword };

    it('uses card and presentation indexes without a prefix search', async () => {
        const original = keywordStructureState.cardEditKeywordIndexProviderRef;
        try {
            for (const source of ['card', 'presentation']) {
                const doc = model(520);
                const index = { ready: true, version: 1, blocks: [block] };
                if (source === 'card') {
                    keywordStructureState.cardEditKeywordIndexProviderRef = {
                        getDocumentBlockIndexIfReady: current => current === doc ? index : null,
                    };
                } else documentPresentationCache.set(doc, index);
                const read = doc.lineAt;
                doc.lineAt = line => { assert.equal(line, 0); return read(line); };
                assert.equal((await resolveFieldLocation(doc, pos)).keywordBlockEnd, 519);
            }
        } finally {
            keywordStructureState.cardEditKeywordIndexProviderRef = original;
        }
    });

    it('rejects stale, incomplete and mismatched file blocks', async () => {
        const doc = model(520, 1, '*COMMENT');
        try {
            for (const [version, candidate] of [[0, block], [1, block],
                [1, { ...block, endLine: 100 }], [1, { ...block, keyword: '*COMMENT' }]]) {
                setFileIndexForTesting(doc.uri.fsPath, { documentVersion: version, keywordBlocks: [candidate] });
                assert.equal((await resolveFieldLocation({ ...doc }, pos)).status, 'opaque');
            }
        } finally { setFileIndexForTesting(doc.uri.fsPath, null); }
    });

    it('honors the existing large file setting before reading any rows', async () => {
        const original = vscode.workspace.getConfiguration;
        try {
            vscode.workspace.getConfiguration = () => ({ get: (k, value) => k === 'largeFile.enableRendering' ? false : value });
            const doc = model(3);
            doc.lineCount = 100001;
            doc.lineAt = () => assert.fail('disabled');
            assert.deepEqual(await complete(doc, 100000), []);
            assert.equal(await hover(doc, 100000), null);
        } finally { vscode.workspace.getConfiguration = original; }
    });
});

describe('Native list evidence boundaries', function () {
    this.timeout(15000);
    for (const [name, label] of [['SET_NODE_LIST', 'NID1'], ['SET_PART_LIST', 'PID1']]) {
        it('keeps ' + name + ' read-only and honors the native byte limit', async () => {
            const doc = fakeDoc('*' + name + ('\n' + '       1'.repeat(10)).repeat(5100));
            doc.version = 1;
            for (const line of [4, 257, 520]) {
                const result = await new LsdynaFieldHoverProvider().provideHover(doc, new vscode.Position(line, 2), token);
                assert.ok(result.contents[0].value.includes(label));
                assert.deepEqual(await complete(doc, line, 2), []);
            }
            assert.equal(await hover(doc, 5100), null);
            assert.deepEqual(await complete(doc, 5100), []);
        });
    }
});
