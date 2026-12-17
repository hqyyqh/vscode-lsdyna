'use strict';

const {
    assert,
    fakeDoc,
    vscodeMock,
    i18n,
    LsdynaFieldCompletionProvider,
    getCardFieldsForLine,
    handleCardCellDelete,
    handleCardCellType,
    ensureCardCellEditGuard,
    startInlineEditChoiceSession,
    applyInlineEditChoice,
    clearInlineEditChoiceSession,
    LsdynaEditChoiceCompletionProvider
} = require('./advancedFixtures');

module.exports = function registerCommands() {
describe('adjacent field merge choice', () => {
        for (const keyword of ['SET_PART_LIST', 'SET_PART_LIST_TITLE']) {
            it(`${keyword}: delegates deletion and typing on comma records to the editor`, async () => {
                const sourceLine = '1,95200,501';
                const titled = keyword.endsWith('_TITLE');
                const line = titled ? 3 : 1;
                const document = fakeDoc(titled
                    ? `*${keyword}\nSET_Dummy\n   8100001\n${sourceLine}\n`
                    : `*${keyword}\n${sourceLine}\n`, '/project/set.k');
                document.languageId = 'lsdyna';
                document.version = 1;
                const selection = new vscodeMock.Selection(line, 27, line, 27);
                let edits = 0;
                const editor = { document, selection, selections: [selection],
                    edit: async () => { edits++; return true; } };
                const previousEditor = vscodeMock.window.activeTextEditor;
                const previousExecute = vscodeMock.commands.executeCommand;
                const commands = [];
                vscodeMock.window.activeTextEditor = editor;
                vscodeMock.commands.executeCommand = async (...args) => commands.push(args);
                const guard = ensureCardCellEditGuard();
                guard.clearNav();
                try {
                    const info = require('../../../src/core/keywordSchema')
                        .getCardInfoForDocumentLine(document, line);
                    assert.equal(info.resolutionSource, 'native-file-reader');
                    assert.ok(info.card.every(field => field.nativeIdentity));
                    assert.equal(getCardFieldsForLine(document, line), null);
                    await handleCardCellDelete('left');
                    guard.markAp(document, line, 2, 27);
                    await handleCardCellType({ text: '9' });
                    assert.deepStrictEqual(commands, [['deleteLeft'], ['default:type', { text: '9' }]]);
                    assert.equal(edits, 0, 'display evidence must not authorize automatic cell rewrites');
                    assert.deepStrictEqual(new LsdynaEditChoiceCompletionProvider()
                        .provideCompletionItems(document, selection.active), []);
                } finally {
                    clearInlineEditChoiceSession();
                    guard.clearNav();
                    vscodeMock.window.activeTextEditor = previousEditor;
                    vscodeMock.commands.executeCommand = previousExecute;
                }
            });
        }

        it('cancels an open inline edit choice on Backspace without deleting source bytes', async () => {
            const sourceLine = '         1     95200       501';
            const document = fakeDoc(`*SET_PART_LIST\n${sourceLine}\n`, '/project/set.k');
            document.languageId = 'lsdyna';
            document.version = 1;
            const selection = new vscodeMock.Selection(
                new vscodeMock.Position(1, 27),
                new vscodeMock.Position(1, 27),
            );
            let editCalled = false;
            const commands = [];
            const editor = {
                document,
                selections: [selection],
                selection,
                edit: async () => {
                    editCalled = true;
                    return true;
                },
            };
            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            const originalExecuteCommand = vscodeMock.commands.executeCommand;
            vscodeMock.window.activeTextEditor = editor;
            vscodeMock.commands.executeCommand = async command => commands.push(command);
            try {
                await startInlineEditChoiceSession(editor, 1, sourceLine, [{
                    id: 'dangerous',
                    label: 'dangerous',
                    apply: () => { editCalled = true; },
                }]);
                await handleCardCellDelete('left');

                assert.equal(editCalled, false);
                assert.equal(document.lineAt(1).text, sourceLine);
                assert.ok(commands.includes('hideSuggestWidget'));
                const provider = new LsdynaEditChoiceCompletionProvider();
                assert.deepEqual(await provider.provideCompletionItems(document, selection.active), []);
            } finally {
                clearInlineEditChoiceSession();
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
                vscodeMock.commands.executeCommand = originalExecuteCommand;
            }
        });

        it('merges adjacent fixed fields atomically after explicit confirmation', async () => {
            const sourceLine = '  92201101  92201301  93200101  93700101  95200001  95200301     95200       501';
            const document = fakeDoc(
                `*DEFINE_CURVE\n${sourceLine}\n`,
                '/project/curve.k',
            );
            document.languageId = 'lsdyna';
            document.version = 1;
            assert.deepStrictEqual(getCardFieldsForLine(document, 1).slice(6).map(field =>
                [field.n, field.p, field.w, field.t]),
            [['DATTYP', 60, 10, 'integer'], ['LCINT', 70, 10, 'integer']]);
            const selection = new vscodeMock.Selection(
                new vscodeMock.Position(1, 77),
                new vscodeMock.Position(1, 77),
            );
            let replacement = null;
            let editOptions = null;
            let selectionValue = selection;
            const editor = {
                document,
                selections: [selection],
                edit: async (callback, options) => {
                    callback({ replace: (_range, value) => { replacement = value; } });
                    editOptions = options;
                    return true;
                },
                get selection() { return selectionValue; },
                set selection(value) { selectionValue = value; },
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            const originalExecuteCommand = vscodeMock.commands.executeCommand;
            vscodeMock.window.activeTextEditor = editor;
            vscodeMock.commands.executeCommand = async () => undefined;
            ensureCardCellEditGuard().clearNav();

            try {
                await handleCardCellDelete('left');
                assert.strictEqual(replacement, null);
                const provider = new LsdynaEditChoiceCompletionProvider();
                const items = await provider.provideCompletionItems(document, selectionValue.active).items;
                assert.strictEqual(items.length, 2);
                assert.strictEqual(items[0].command.arguments[1], 'keep-separate');
                assert.ok(items[0].preselect, 'the byte-identical merge choice should be default');
                const merge = items.find(item => item.command.arguments[1] === 'merge-left');
                assert.ok(merge.label.description.includes('95200501'));
                assert.ok(!merge.preselect, 'the modifying choice must not be preselected');
                await applyInlineEditChoice(...merge.command.arguments);
                assert.ok(replacement);
                assert.strictEqual(replacement.slice(60, 70).trim(), '95200501');
                assert.strictEqual(replacement.slice(70, 80).trim(), '');
                assert.deepStrictEqual(editOptions, {
                    undoStopBefore: true,
                    undoStopAfter: true,
                });
                assert.strictEqual(selectionValue.active.character, 70);
            } finally {
                clearInlineEditChoiceSession();
                ensureCardCellEditGuard().clearNav();
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
                vscodeMock.commands.executeCommand = originalExecuteCommand;
            }
        });

        it('leaves the row untouched when the user keeps the fields separate', async () => {
            const sourceLine = '  92201101  92201301  93200101  93700101  95200001  95200301     95200       501';
            const document = fakeDoc(`*DEFINE_CURVE\n${sourceLine}\n`, '/project/curve.k');
            document.languageId = 'lsdyna';
            document.version = 1;
            const selection = new vscodeMock.Selection(
                new vscodeMock.Position(1, 77),
                new vscodeMock.Position(1, 77),
            );
            let editCalled = false;
            const editor = {
                document,
                selection,
                selections: [selection],
                edit: async () => { editCalled = true; return true; },
            };
            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            const originalExecuteCommand = vscodeMock.commands.executeCommand;
            vscodeMock.window.activeTextEditor = editor;
            vscodeMock.commands.executeCommand = async () => undefined;
            ensureCardCellEditGuard().clearNav();

            try {
                await handleCardCellDelete('left');
                const provider = new LsdynaEditChoiceCompletionProvider();
                const items = await provider.provideCompletionItems(document, selection.active).items;
                const keep = items.find(item => item.command.arguments[1] === 'keep-separate');
                await applyInlineEditChoice(...keep.command.arguments);
                assert.strictEqual(editCalled, false);
            } finally {
                clearInlineEditChoiceSession();
                ensureCardCellEditGuard().clearNav();
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
                vscodeMock.commands.executeCommand = originalExecuteCommand;
            }
        });
    });

describe('empty fixed-width field typing', () => {
        for (const transition of ['unchanged', 'focus-changed', 'document-closed']) {
            it(`waits for native cell repair before typing (${transition})`, async () => {
                const document = fakeDoc('native edit pending', '/project/pending-repair.key');
                document.languageId = 'plaintext';
                const position = new vscodeMock.Position(0, 0);
                const editor = { document, selection: new vscodeMock.Selection(position, position) };
                const originalEditor = vscodeMock.window.activeTextEditor;
                const originalExecuteCommand = vscodeMock.commands.executeCommand;
                const delegated = [];
                const args = { text: 'X' };
                const release = require('../../../src/extension')._internals
                    .beginCardCellPostEditBarrier(document);
                vscodeMock.window.activeTextEditor = editor;
                vscodeMock.commands.executeCommand = async (...commandArgs) => {
                    delegated.push(commandArgs);
                };
                try {
                    const typing = handleCardCellType(args);
                    await Promise.resolve();
                    assert.deepStrictEqual(delegated, [], 'typing must not bypass pending repair');
                    if (transition === 'focus-changed') {
                        vscodeMock.window.activeTextEditor = { document };
                    } else if (transition === 'document-closed') {
                        document.isClosed = true;
                    }
                    release();
                    await typing;
                    assert.deepStrictEqual(delegated, transition === 'unchanged'
                        ? [['default:type', args]] : []);
                } finally {
                    release();
                    vscodeMock.window.activeTextEditor = originalEditor;
                    vscodeMock.commands.executeCommand = originalExecuteCommand;
                }
            });
        }

        it('keeps an established edit choice visible without a second semantic-index gate', async () => {
            const document = fakeDoc('fixed row', '/project/pending-choice.key');
            document.languageId = 'plaintext';
            const position = new vscodeMock.Position(0, 3);
            const editor = {
                document,
                selection: new vscodeMock.Selection(position, position),
                selections: [new vscodeMock.Selection(position, position)],
            };
            const originalEditor = vscodeMock.window.activeTextEditor;
            const originalExecuteCommand = vscodeMock.commands.executeCommand;
            vscodeMock.window.activeTextEditor = editor;
            vscodeMock.commands.executeCommand = async () => undefined;
            try {
                await startInlineEditChoiceSession(editor, 0, 'fixed row', [
                    { id: 'left', label: 'Left', apply: () => undefined },
                    { id: 'right', label: 'Right', apply: () => undefined },
                ]);
                const items = new LsdynaEditChoiceCompletionProvider()
                    .provideCompletionItems(document, position).items;
                assert.strictEqual(items.length, 2);
            } finally {
                clearInlineEditChoiceSession();
                vscodeMock.window.activeTextEditor = originalEditor;
                vscodeMock.commands.executeCommand = originalExecuteCommand;
            }
        });

        it('previews both valid shared-boundary meanings before writing a fixed-field value', async () => {
            const sourceLine = '  92201101  92201301  93200101  93700101  95200001  95200301  95200501';
            const document = fakeDoc(
                `*DEFINE_CURVE\n${sourceLine}\n`,
                '/project/curve.k',
            );
            document.languageId = 'lsdyna';
            document.version = 1;
            const selection = new vscodeMock.Selection(
                new vscodeMock.Position(1, 70),
                new vscodeMock.Position(1, 70),
            );
            let selectionValue = selection;
            let replacement = null;
            const delegatedCommands = [];
            const editor = {
                document,
                selections: [selection],
                edit: async callback => {
                    callback({ replace: (_range, value) => { replacement = value; } });
                    return true;
                },
                get selection() { return selectionValue; },
                set selection(value) { selectionValue = value; },
            };
            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            const originalExecuteCommand = vscodeMock.commands.executeCommand;
            vscodeMock.window.activeTextEditor = editor;
            vscodeMock.commands.executeCommand = async command => {
                delegatedCommands.push(command);
            };
            const guard = ensureCardCellEditGuard();
            guard.clearNav();
            // A collapsed A-prime mark can survive at the same physical boundary
            // after navigation. Without an active typing session it must not own
            // the next keystroke or suppress the two valid interpretations.
            guard.markAp(document, 1, 6, 70);

            try {
                await handleCardCellType({ text: '9' });
                assert.strictEqual(replacement, null, 'ambiguous boundary must not edit before a choice');
                const provider = new LsdynaEditChoiceCompletionProvider();
                const items = await provider.provideCompletionItems(document, selectionValue.active).items;
                assert.strictEqual(items.length, 2);
                assert.deepStrictEqual(
                    items.map(item => item.label.label),
                    [i18n.get('cellTypeAppendPrevious'), i18n.get('cellTypeStartNext')],
                );
                assert.ok(items[0].label.description.includes('952005019'));
                assert.ok(items[1].label.description.includes('9'));
                assert.deepStrictEqual(
                    await new LsdynaFieldCompletionProvider()
                        .provideCompletionItems(document, selectionValue.active),
                    [],
                    'ordinary field suggestions must stay hidden during the boundary choice',
                );

                const nextField = items.find(item => item.command.arguments[1] === 'start-next-field');
                await applyInlineEditChoice(...nextField.command.arguments);
                assert.ok(replacement);
                assert.strictEqual(replacement.slice(60, 70).trim(), '95200501');
                assert.strictEqual(replacement.slice(70, 80), '         9');
                assert.strictEqual(selectionValue.active.character, 80);
                assert.ok(!delegatedCommands.includes('default:type'));
            } finally {
                clearInlineEditChoiceSession();
                guard.clearNav();
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
                vscodeMock.commands.executeCommand = originalExecuteCommand;
            }
        });

        it('keeps insertion one column before the boundary in the current field', async () => {
            const sourceLine = '                            45       143';
            const document = fakeDoc([
                '*MAT_DAMAGE_1_TITLE',
                '$# title',
                '                                                                  0.5        -1',
                '$#     mid        ro         e        pr      sigy      lcss      lcds',
                '                                                        1.5       1.5       1.5',
                '$#      q1        c1        q2        c2      epsd    espr/s        dc      flag',
                sourceLine,
                '$#      vk       vm     r00/f     r45/g     r90/h         l         m         n',
                '$    aopt    unused    unused      macf',
            ].join('\n'), '/project/damage-boundary.key');
            document.languageId = 'lsdyna';
            document.version = 1;
            const position = new vscodeMock.Position(6, 29);
            const selection = new vscodeMock.Selection(position, position);
            let selectionValue = selection;
            let replacement = null;
            const editor = {
                document,
                selections: [selection],
                get selection() { return selectionValue; },
                set selection(value) { selectionValue = value; },
                edit: async callback => {
                    callback({ replace: (_range, value) => { replacement = value; } });
                    return true;
                },
            };
            const originalEditor = vscodeMock.window.activeTextEditor;
            const originalExecuteCommand = vscodeMock.commands.executeCommand;
            const delegatedCommands = [];
            vscodeMock.window.activeTextEditor = editor;
            vscodeMock.commands.executeCommand = async command => {
                delegatedCommands.push(command);
            };
            ensureCardCellEditGuard().clearNav();
            try {
                await handleCardCellType({ text: '1' });
                assert.ok(replacement, 'direct in-cell typing must produce a fixed-width edit');
                assert.strictEqual(replacement.slice(20, 30).trim(), '415');
                assert.strictEqual(replacement.slice(30, 40).trim(), '143');
                assert.ok(!delegatedCommands.includes('default:type'));
            } finally {
                clearInlineEditChoiceSession();
                ensureCardCellEditGuard().clearNav();
                vscodeMock.window.activeTextEditor = originalEditor;
                vscodeMock.commands.executeCommand = originalExecuteCommand;
            }
        });
    });

describe('explicit LS-DYNA formatting command', () => {
        it('formats long *INCLUDE_PATH entries through the code lens command', async () => {
            const longPath = 'D:\\temp\\LSDYNA\\lsdyna_mat\\model\\sim_model\\temp\\LSDYNA\\lsdyna_mat\\model\\sim_model\\temp\\LSDYNA\\lsdyna_mat\\model\\sim_model';
            const document = fakeDoc(`*INCLUDE_PATH\n${longPath}\n`, 'D:\\project\\main.k');
            document.languageId = 'lsdyna';

            let editVal = '';
            const editor = {
                document,
                selection: { active: new vscodeMock.Position(1, 0) },
                selections: [new vscodeMock.Selection(
                    new vscodeMock.Position(0, 0),
                    new vscodeMock.Position(2, 0)
                )],
                setDecorations() {},
                edit: async (callback) => {
                    callback({
                        replace(_range, value) {
                            editVal = value;
                        },
                    });
                    return true;
                },
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            const originalRegisterCommand = vscodeMock.commands.registerCommand;
            const registeredCommands = new Map();
            vscodeMock.window.activeTextEditor = editor;
            vscodeMock.commands.registerCommand = (cmd, cb) => {
                registeredCommands.set(cmd, cb);
                return { dispose() {} };
            };

            try {
                const extension = require('../../../src/extension');
                await extension.activate({ subscriptions: [] });
                await registeredCommands.get('extension.lsdynaFormatSelection')(0);

                assert.equal(editVal, longPath.slice(0, 78) + ' +\n' + longPath.slice(78));
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
                vscodeMock.commands.registerCommand = originalRegisterCommand;
            }
        });

        it('keeps ordinary comments unchanged through the format-selection command', async () => {
            const document = fakeDoc(
                '*SECTION_SHELL\n' +
                '$ Units: mm, ms, kg\n' +
                '         1         2',
                '/project/main.k'
            );
            document.languageId = 'lsdyna';
            let replaceCount = 0;
            const commentSelection = new vscodeMock.Selection(
                new vscodeMock.Position(1, 0),
                new vscodeMock.Position(1, document.lineAt(1).text.length)
            );
            const editor = {
                document,
                selection: commentSelection,
                selections: [commentSelection],
                setDecorations() {},
                edit: async callback => {
                    callback({
                        replace() {
                            replaceCount += 1;
                        },
                    });
                    return true;
                },
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            const originalRegisterCommand = vscodeMock.commands.registerCommand;
            const registeredCommands = new Map();
            vscodeMock.window.activeTextEditor = editor;
            vscodeMock.commands.registerCommand = (cmd, cb) => {
                registeredCommands.set(cmd, cb);
                return { dispose() {} };
            };

            try {
                const extension = require('../../../src/extension');
                await extension.activate({ subscriptions: [] });
                await registeredCommands.get('extension.lsdynaFormatSelection')();

                assert.equal(replaceCount, 0);
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
                vscodeMock.commands.registerCommand = originalRegisterCommand;
            }
        });

        it('does not retarget after focus changes during the readonly check', async () => {
            const document = fakeDoc('*NODE\n1 2 3', '/project/focus-change.k');
            document.languageId = 'lsdyna';
            document.version = 1;
            document.isDirty = false;
            const caret = new vscodeMock.Selection(
                new vscodeMock.Position(1, 0),
                new vscodeMock.Position(1, 0),
            );
            let editCount = 0;
            const editor = {
                document,
                selection: caret,
                selections: [caret],
                setDecorations() {},
                edit: async () => {
                    editCount++;
                    return true;
                },
            };
            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            const originalRegisterCommand = vscodeMock.commands.registerCommand;
            const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
            const originalWorkspaceFs = vscodeMock.workspace.fs;
            const registeredCommands = new Map();
            let releaseStat;
            const statGate = new Promise(resolve => { releaseStat = resolve; });

            vscodeMock.window.activeTextEditor = editor;
            vscodeMock.commands.registerCommand = (cmd, callback) => {
                registeredCommands.set(cmd, callback);
                return { dispose() {} };
            };
            vscodeMock.workspace.getConfiguration = section => ({
                get: (key, defaultValue) =>
                    section === 'files' && key === 'readonlyFromPermissions'
                        ? true
                        : defaultValue,
            });
            vscodeMock.workspace.fs = {
                async stat() {
                    await statGate;
                    return { permissions: 0 };
                },
            };

            try {
                const extension = require('../../../src/extension');
                await extension.activate({ subscriptions: [] });
                const formatting = registeredCommands.get('extension.lsdynaFormatSelection')();
                vscodeMock.window.activeTextEditor = { document: fakeDoc('*NODE', '/project/other.k') };
                releaseStat();
                await formatting;
                assert.equal(editCount, 0);
            } finally {
                releaseStat();
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
                vscodeMock.commands.registerCommand = originalRegisterCommand;
                vscodeMock.workspace.getConfiguration = originalGetConfiguration;
                vscodeMock.workspace.fs = originalWorkspaceFs;
            }
        });
    });
};
