'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { computeChangeMarks } = require('../../src/client/changeMarks/changeMarksDiff');
const { createChangeMarksController } = require('../../src/client/changeMarks/changeMarksController');
const { createCardCellEditGuard } = require('../../src/client/services/cardCellEditGuard');
const { createDocumentOutlineProviders } = require('../../src/client/providers/documentOutlineProviders');

function createVscodeStub() {
    class Position { constructor(line, character) { this.line = line; this.character = character; } }
    class Range { constructor(a, b, c, d) {
        if (typeof a === 'number') { this.start = new Position(a, b); this.end = new Position(c, d); }
        else { this.start = a; this.end = b; }
    } }
    class Selection extends Range { constructor(a, b) { super(a, b); this.anchor = a; this.active = b; } }
    class DocumentSymbol { constructor(name, detail, kind, range, selectionRange) {
        Object.assign(this, { name, detail, kind, range, selectionRange });
    } }
    const handlers = {};
    return {
        Position, Range, Selection, DocumentSymbol,
        SymbolKind: { Property: 6 },
        TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
        OverviewRulerLane: { Left: 1, Right: 4 },
        MinimapPosition: { Inline: 1 },
        ThemeColor: class ThemeColor { constructor(id) { this.id = id; } },
        commands: { registerCommand: () => ({ dispose() {} }), executeCommand: () => Promise.resolve() },
        window: {
            activeTextEditor: null, visibleTextEditors: [], activeColorTheme: { kind: 2 },
            createTextEditorDecorationType: () => ({ dispose() {} }),
            onDidChangeActiveColorTheme: () => ({ dispose() {} }),
            onDidChangeVisibleTextEditors: () => ({ dispose() {} }),
            onDidChangeActiveTextEditor: () => ({ dispose() {} }),
            showInformationMessage: () => Promise.resolve(),
            showErrorMessage: () => Promise.resolve(),
        },
        workspace: {
            textDocuments: [],
            onDidOpenTextDocument: () => ({ dispose() {} }),
            onDidChangeTextDocument: () => ({ dispose() {} }),
            onDidSaveTextDocument: cb => { handlers.save = cb; return { dispose() {} }; },
            onDidCloseTextDocument: () => ({ dispose() {} }),
            onDidChangeConfiguration: () => ({ dispose() {} }),
            registerTextDocumentContentProvider: () => ({ dispose() {} }),
        },
        _handlers: handlers,
    };
}

describe('Field ownership during fixed-width input', () => {
    it('keeps the displayed field and completion target on the same side as typing', () => {
        const { activeCellAtCaret, rememberCardCellTypingSession } = require('../../src/client/services/cardCellEditSession');
        const card = [{ p: 0, w: 4 }, { p: 4, w: 6 }];
        const document = { version: 1, lineAt: () => ({ text: ' 123' }) };
        const active = { line: 0, character: 4 };
        const selection = { isEmpty: true, active };
        const editor = { document, selection, selections: [selection] };
        assert.strictEqual(activeCellAtCaret(editor, active, card), 0);
        rememberCardCellTypingSession(editor, 0, 1, 4, true);
        assert.strictEqual(activeCellAtCaret(editor, active, card), 1);
        assert.strictEqual(activeCellAtCaret({ ...editor }, active, card), 0);
        assert.strictEqual(activeCellAtCaret(editor, { ...active, character: 3 }, card), null);
        document.version++;
        assert.strictEqual(activeCellAtCaret(editor, active, card), 0);
    });
});

describe('Batch 1 regressions', () => {
    it('B1-2: keeps the left field when the next fixed-width field is full', () => {
        const line = '         11234567890    210000';
        const card = [{ p: 0, w: 10 }, { p: 10, w: 10 }, { p: 20, w: 10 }];
        const doc = { languageId: 'lsdyna', lineCount: 1, lineAt: () => ({ text: line }) };
        const guard = createCardCellEditGuard({
            getConfig: () => ({ enableCellEditProtect: true }),
            getCardFieldsForLine: () => card,
            isLsdynaFile: () => true,
        });
        const target = guard.getEmptyCellTypeTarget(
            doc, { start: { line: 0, character: 10 }, end: { line: 0, character: 10 }, isEmpty: true }, '9',
        );
        assert.equal(target.fieldIndex, 0);
    });

    it('B1-3: cycles across mixed saved and unsaved change marks in ascending line order', () => {
        const vscode = createVscodeStub();
        let text = Array.from({ length: 60 }, (_, i) => `line-${i}`).join('\n');
        const lines = () => text.split('\n');
        const doc = {
            uri: { toString: () => 'file:///cm.k', fsPath: 'cm.k' },
            languageId: 'lsdyna', get lineCount() { return lines().length; },
            getText: () => text, lineAt: i => ({ text: lines()[i] || '' }),
        };
        const editor = {
            document: doc,
            selection: new vscode.Selection(new vscode.Position(5, 0), new vscode.Position(5, 0)),
            setDecorations() {}, revealRange() {},
        };
        vscode.window.visibleTextEditors = [editor];
        vscode.window.activeTextEditor = editor;
        const ctrl = createChangeMarksController({
            vscode, isLsdynaDocument: () => true,
            getConfig: () => ({ enabled: true, colorScheme: 'adaptive', maxLineCount: 100000, debounceMs: 0, showLineBackground: true, showOverviewRuler: true, showMinimap: true }),
        });
        ctrl.register({ subscriptions: [] });
        const edited1 = lines(); edited1[10] = 'saved-10'; text = edited1.join('\n');
        ctrl.recomputeNow(doc);
        vscode._handlers.save(doc);
        const edited2 = lines(); edited2[50] = 'unsaved-50'; text = edited2.join('\n');
        ctrl.recomputeNow(doc);

        const visited = [];
        for (let i = 0; i < 3; i++) {
            assert.equal(ctrl.jumpNext(editor), true);
            visited.push(editor.selection.active.line);
        }
        assert.deepStrictEqual(visited, [10, 50, 10]);
        ctrl.dispose();
    });

    it('B1-4: aligns equal-length block moves without flagging unchanged intermediate lines', () => {
        const origin = ['*KEYWORD', '*CONTROL_TERMINATION', '$# endtim', '0.05', '*NODE',
            ...Array.from({ length: 30 }, (_, i) => `       ${i + 1}             0.0`), '*END'];
        const moved = origin.slice();
        const block = moved.splice(1, 3);
        moved.splice(32, 0, ...block);
        assert.equal(origin.length, moved.length);
        const res = computeChangeMarks(origin.join('\n'), origin.join('\n'), moved.join('\n'));
        assert.equal(res.unsavedModifiedLines.length, 0);
        assert.ok(res.unsavedInsertedLines.length <= 3, `expected <=3 inserted lines, got ${res.unsavedInsertedLines.length}`);
    });

    it('B1-8 & B1-9: hides extension.openManual from Command Palette and spans full keyword block in DocumentSymbol', () => {
        const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'));
        const openManualCmd = pkg.contributes.commands.find(c => c.command === 'extension.openManual');
        assert.equal(openManualCmd.category, undefined);
        assert.ok(pkg.contributes.menus.commandPalette.some(m => m.command === 'extension.openManual' && m.when === 'false'));

        const vscode = createVscodeStub();
        const { LsdynaKeywordSymbolProvider } = createDocumentOutlineProviders({
            vscode,
            getReadyKeywordBlocksForDocument: () => [
                { rawKeyword: '*MAT_024', startLine: 1, endLine: 8, keywordStartChar: 0, displayIdentity: 'MID 24' },
            ],
            shouldSkipAutomaticDocumentScan: () => false,
            parseKeywordBlocksFromDocument: () => [],
        });
        const hugeDoc = { lineCount: 100001, lineAt() { throw new Error('must not call lineAt'); } };
        const [sym] = new LsdynaKeywordSymbolProvider().provideDocumentSymbols(hugeDoc);
        assert.equal(sym.range.start.line, 1);
        assert.equal(sym.range.end.line, 8);
        assert.equal(sym.selectionRange.start.line, 1);
        assert.equal(sym.selectionRange.end.line, 1);
        assert.equal(sym.detail, 'MID 24');
    });
});
