'use strict';
const makeTemp = require('../support/tempDirectories').trackTempDirectories();

const fs = require('fs');
const os = require('os');
const path = require('path');

function createRuntimeManualPack({
    documents = [{
        slug: 'keyword-vol-ii-material-models',
        title: 'LS-DYNA dev Keyword Manual Vol II - Material Models',
        order: 2,
        pdfFile: 'pdf/keyword-vol-ii.pdf',
    }],
    sections = [],
    keywords = {},
    createPdfs = true,
} = {}) {
    const root = makeTemp(path.join(os.tmpdir(), 'lsdyna-runtime-pack-'));
    const indexes = path.join(root, 'indexes');
    fs.mkdirSync(indexes);
    fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify({
        schemaVersion: 1,
        generatedAt: '2026-07-28T00:00:00Z',
        flavor: 'bilingual',
        languages: ['en', 'zh-CN'],
        documents,
    }));
    fs.writeFileSync(path.join(indexes, 'keywords.json'), JSON.stringify({
        schemaVersion: 1,
        keywords,
    }));
    fs.writeFileSync(path.join(indexes, 'sections.json'), JSON.stringify({
        schemaVersion: 1,
        sections,
    }));
    fs.writeFileSync(path.join(indexes, 'anchors.json'), JSON.stringify({
        schemaVersion: 1,
        anchors: {},
    }));
    if (createPdfs) {
        for (const document of documents) {
            if (!document.pdfFile) continue;
            const pdfPath = path.join(root, document.pdfFile);
            fs.mkdirSync(path.dirname(pdfPath), { recursive: true });
            fs.writeFileSync(pdfPath, '');
        }
    }
    return root;
}

const { vscodeMock } = require('../support/helpers');
const FIXTURE_DIR = path.join(__dirname, "../Bolt_A_Explicit");

function decodeCommandUriArgs(uri) {
    const text = uri.toString ? uri.toString() : uri.fsPath;
    const query = text.slice(text.indexOf('?') + 1);
    return JSON.parse(decodeURIComponent(query));
}

function makeEditableEditor(lines, activeLine = 0) {
    const editableLines = lines.slice();
    const document = {
        get lineCount() {
            return editableLines.length;
        },
        uri: { fsPath: '/project/main.k' },
        languageId: 'lsdyna',
        lineAt(index) {
            const text = editableLines[index] || '';
            return { text, range: new vscodeMock.Range(index, 0, index, text.length) };
        },
        getText(range) {
            if (!range) return editableLines.join('\n');
            if (range.start.line === range.end.line) {
                return editableLines[range.start.line].slice(range.start.character, range.end.character);
            }
            return editableLines.slice(range.start.line, range.end.line + 1)
                .map((line, index, all) => {
                    if (index === 0) return line.slice(range.start.character);
                    if (index === all.length - 1) return line.slice(0, range.end.character);
                    return line;
                })
                .join('\n');
        },
    };

    function applyReplace(range, text) {
        const before = editableLines.slice(0, range.start.line);
        const after = editableLines.slice(range.end.line);
        if (range.end.line < editableLines.length) {
            after[0] = editableLines[range.end.line].slice(range.end.character);
        }
        const firstPrefix = editableLines[range.start.line].slice(0, range.start.character);
        const lastSuffix = range.end.line < editableLines.length
            ? editableLines[range.end.line].slice(range.end.character)
            : '';
        const replacement = (firstPrefix + text + lastSuffix).split('\n');
        editableLines.splice(0, editableLines.length, ...before, ...replacement, ...after.slice(1));
    }

    let selection = new vscodeMock.Selection(
        new vscodeMock.Position(activeLine, 0),
        new vscodeMock.Position(activeLine, 0)
    );

    return {
        document,
        lines: editableLines,
        get selection() { return selection; },
        set selection(value) { selection = value; },
        async edit(callback) {
            const edits = [];
            callback({
                replace(range, text) {
                    edits.push({ range, text });
                },
                insert(position, text) {
                    edits.push({ range: new vscodeMock.Range(position, position), text });
                },
            });
            edits.sort((a, b) => {
                if (a.range.start.line !== b.range.start.line) return b.range.start.line - a.range.start.line;
                return b.range.start.character - a.range.start.character;
            });
            for (const edit of edits) {
                applyReplace(edit.range, edit.text);
            }
            return true;
        },
    };
}

module.exports = { makeTemp, createRuntimeManualPack, FIXTURE_DIR, decodeCommandUriArgs, makeEditableEditor };
