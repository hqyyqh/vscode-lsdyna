'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    LARGE_FILE_LINE_MAX_BYTES,
    readLargeFileWindow,
    searchLargeFileLiteral,
} = require('../../../out/core/scanner/largeFileWindowReader');
const { buildFileIndex } = require('../../../out/core/scanner/fileIndexBuilder');

describe('largeFileWindowReader', () => {
    let root;

    beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'lsdyna-large-window-')); });
    afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

    it('builds sparse byte checkpoints during the existing skeleton pass', async () => {
        const filePath = path.join(root, 'mapped.key');
        const lines = ['\ufeff*KEYWORD'];
        for (let index = 1; index < 8200; index++) lines.push(`line-${index}`);
        fs.writeFileSync(filePath, lines.join('\r\n'));

        const index = await buildFileIndex(filePath, { largeFileThresholdBytes: 1, highWaterMark: 73 });
        assert.equal(index.largeFileLineMap.stride, 4096);
        assert.equal(index.largeFileLineMap.lineCount, lines.length);
        assert.equal(index.largeFileLineMap.offsets.length, 3);

        const window = await readLargeFileWindow(filePath, index.largeFileLineMap, 4097);
        assert.equal(window.stale, false);
        assert.equal(window.lines[0].lineNumber, 4097);
        assert.equal(window.lines[0].text, 'line-4097');
        assert.ok(window.lines.length <= 240);
        const bounded = await readLargeFileWindow(filePath, { stride: 4096, lineCount: lines.length,
            baseLine: 4096, offsets: [index.largeFileLineMap.offsets[1]] }, 4097);
        assert.deepEqual(bounded.lines, window.lines);
    });

    it('keeps Include-only leaf facts separate and reads mixed-case directives split across chunks', async () => {
        const file = path.join(root, 'leaf.k'), child = path.join(root, 'child.k');
        const { createProjectIndexer } = require('../../../out/core/project/projectIndexer');
        const indexer = createProjectIndexer();
        const prefix = '$ padding\n'.repeat(104857);
        fs.writeFileSync(file, prefix + '*NODE\n1,0,0,0\n');
        const leaf = await indexer.buildProjectIndex(file, { structureOnly: true, includeGraphOnly: true });
        assert.equal(leaf.fileIndexes.get(file).scanStats.mode, 'include-graph');
        const full = await indexer.buildProjectIndex(file, { structureOnly: true });
        assert(full.fileIndexes.get(file).keywordBlocks.some(row => row.keyword === '*NODE'));
        fs.writeFileSync(child, '*END\n');
        fs.writeFileSync(file, prefix + '  *iNcLuDe\nchild.k\n');
        const graph = await indexer.buildProjectIndex(file, { structureOnly: true, includeGraphOnly: true });
        assert(graph.files.includes(child));
    });

    it('upgrades an active Include probe when a full structure subscriber joins', async function () {
        this.timeout(10000);
        const file = path.join(root, 'shared-leaf.k');
        fs.writeFileSync(file, '*NODE\n' + '1,0,0,0\n'.repeat(140000));
        let started, loads = 0;
        const ready = new Promise(resolve => { started = resolve; });
        const indexer = require('../../../out/core/project/projectIndexer').createProjectIndexer({
            loadFileStructure: async (name, options) => {
                loads++;
                if (options.includeGraphOnly) {
                    started();
                    const deadline = Date.now() + 5000;
                    while (!options.needsFullStructure() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 1));
                }
                return require('../../../out/core/scanner/fileIndexBuilder').buildFileStructure(name, options);
            },
        });
        const graph = indexer.buildProjectIndex(file, { structureOnly: true, includeGraphOnly: true });
        await ready;
        const [tree, full] = await Promise.all([graph, indexer.buildProjectIndex(file, { structureOnly: true })]);
        assert.equal(loads, 1);
        assert.deepEqual(tree.files, full.files);
        assert.equal(full.fileIndexes.get(file).keywordBlocks[0].dataLineCount, 140000);
    });

    it('finds numeric literals spanning input chunks after skipping complete lines', async () => {
        const file = path.join(root, 'boundary.k');
        const prefix = '0\n'.repeat(65535);
        fs.writeFileSync(file, prefix + '12345\n0\n12345');
        const result = await searchLargeFileLiteral(file, '12345');
        assert.deepEqual(result.matches.map(row => row.lineNumber), [65535, 65537]);
    });

    it('continues before indexing, preserving byte cursors across BOM, CRLF and truncated lines', async () => {
        const filePath = path.join(root, 'progress.key');
        const rows = ['\ufeff*KEYWORD', '中'.repeat(30000), ...Array.from({ length: 1000 }, (_, i) => `row-${i}`)];
        fs.writeFileSync(filePath, rows.join('\r\n'));
        let page = await readLargeFileWindow(filePath, null, 0, { maxLines: 2 });
        assert.equal(page.lineCount, undefined);
        assert.equal(page.lines[1].truncated, true);
        assert.deepEqual(page.cursor, { line: 2, offset: Buffer.byteLength(rows.slice(0, 2).join('\r\n') + '\r\n') });
        const partial = { stride: 4096, offsets: [0], lineCount: 2, complete: false };
        page = await readLargeFileWindow(filePath, partial, 2, { cursor: page.cursor, maxLines: 300 });
        assert.equal(page.lines[0].text, 'row-0');
        assert.equal(page.lines.at(-1).text, 'row-299');
        while (page.lineCount === undefined) page = await readLargeFileWindow(filePath, partial, page.cursor.line, { cursor: page.cursor });
        assert.equal(page.lineCount, rows.length);
        assert.equal(page.lines.at(-1).text, 'row-999');
        const beyond = await readLargeFileWindow(filePath, partial, rows.length + 200);
        assert.equal(beyond.lineCount, rows.length);
        assert.deepEqual(beyond.lines, []);
    });

    it('reports actual scanned bytes and only closed keyword blocks before completion', async () => {
        const filePath = path.join(root, 'partial.key');
        fs.writeFileSync(filePath, '*KEYWORD I10\r\n*MAT_ELASTIC\r\n         7\r\n*NODE\r\n' + '       1       0\r\n'.repeat(1000) + '*END');
        const samples = [];
        const index = await buildFileIndex(filePath, { largeFileThresholdBytes: 0, highWaterMark: 101,
            onLargeFileProgress: value => samples.push({ bytes: value.scannedBytes, lines: value.largeFileLineMap.lineCount,
                keywords: value.keywordBlocks.map(block => block.keyword) }) });
        assert(samples.some(value => value.bytes > 0 && value.bytes < index.size && value.keywords.includes('*MAT_ELASTIC') && !value.keywords.includes('*NODE')));
        assert.equal(samples.at(-1).bytes, index.size);
        assert.equal(samples.at(-1).lines, index.largeFileLineMap.lineCount);
        assert(samples.every((value, i) => !i || value.bytes >= samples[i - 1].bytes));
    });

    it('does not send byte progress to the existing semantic progress callback', async () => {
        const filePath = path.join(root, 'small.key');
        fs.writeFileSync(filePath, '*KEYWORD\n*MAT_ELASTIC\n         7    7.8e-9    210000       0.3\n*END');
        const events=[];
        await buildFileIndex(filePath, { highWaterMark:16,onProgress:event=>events.push(event) });
        assert(events.length > 0);
        assert(events.every(event=>typeof event === 'object' && event.phase === 'references'));
    });

    it('bounds the initial preview without inventing a newline or caching a partial row', async () => {
        const file = path.join(root, 'long-first-line.k');
        fs.writeFileSync(file, 'x'.repeat(1024 * 1024) + '\n*END');
        const preview = await readLargeFileWindow(file, null, 0, { previewHead: true });
        assert.equal(preview.partialPreview, true);
        assert.equal(preview.lines.length, 1);
        assert.equal(preview.lines[0].truncated, true);
        assert.equal(preview.cursor, undefined);
        assert.equal(preview.lineCount, undefined);
        const full = await readLargeFileWindow(file, null, 0);
        assert.equal(full.lines[1].text, '*END');
        assert.equal(full.lineCount, 2);
    });

    it('bounds pathological lines and detects stale signatures', async () => {
        const filePath = path.join(root, 'long.key');
        fs.writeFileSync(filePath, `*KEYWORD\n${'X'.repeat(LARGE_FILE_LINE_MAX_BYTES + 100)}\n*END`);
        const index = await buildFileIndex(filePath, { largeFileThresholdBytes: 1 });
        const window = await readLargeFileWindow(filePath, index.largeFileLineMap, 1);
        assert.equal(window.lines[0].text.length, LARGE_FILE_LINE_MAX_BYTES);
        assert.equal(window.lines[0].truncated, true);

        const stale = await readLargeFileWindow(filePath, index.largeFileLineMap, 0, {
            expectedSignature: { size: index.size + 1, mtimeMs: index.mtimeMs },
        });
        assert.equal(stale.stale, true);
        assert.deepEqual(stale.lines, []);
    });

    it('searches case-insensitive literals and caps verified matches', async () => {
        const filePath = path.join(root, 'search.key');
        fs.writeFileSync(filePath, Array.from({ length: 510 }, (_, index) => `Curve Match ${index}`).join('\n'));
        const result = await searchLargeFileLiteral(filePath, 'curve match');
        assert.equal(result.matches.length, 500);
        assert.equal(result.matches[0].lineNumber, 0);
        assert.equal(result.truncated, true);
        assert.equal(result.stale, false);
    });
});
