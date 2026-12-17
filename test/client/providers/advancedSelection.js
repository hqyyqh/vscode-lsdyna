'use strict';

const {
    assert,
    fakeDoc,
    vscodeMock,
    handleSelectionChange,
    handleActiveEditorChangeForFormatting
} = require('./advancedFixtures');

module.exports = function registerSelection() {
    describe('Selection context key setting', () => {
        it('sets shouldAlignTab context based on current line card applicability', async () => {
            const contextMap = Object.create(null);
            const originalExecuteCommand = vscodeMock.commands.executeCommand;
            vscodeMock.commands.executeCommand = async (cmd, ...args) => {
                if (cmd === 'setContext') {
                    contextMap[args[0]] = args[1];
                }
                return originalExecuteCommand ? originalExecuteCommand(cmd, ...args) : undefined;
            };

            try {
                const document = fakeDoc('*NODE\n12323\n1 2 3 4\n$ Comment\n', '/project/main.k');
                document.languageId = 'lsdyna';

                // Simulate editor select line 1 (data line)
                const editor = {
                    document,
                    selection: {
                        active: new vscodeMock.Position(1, 2),
                        start: new vscodeMock.Position(1, 2),
                        end: new vscodeMock.Position(1, 2),
                        isEmpty: true,
                    },
                };

                // Invoke internals handler trigger
                const { handleSelectionChange } = require('../../../src/extension')._internals;

                handleSelectionChange(editor);
                assert.equal(contextMap['lsdyna.shouldAlignTab'], true);
                // Caret inside a card field also enables cell-edit protect context
                assert.equal(contextMap['lsdyna.cellEditActive'], true);

                // A recognized but collapsed card still routes Tab through the
                // four-way resolver, while destructive cell protection stays off.
                editor.selection = {
                    active: new vscodeMock.Position(2, 2),
                    start: new vscodeMock.Position(2, 2),
                    end: new vscodeMock.Position(2, 2),
                    isEmpty: true,
                };
                handleSelectionChange(editor);
                assert.equal(contextMap['lsdyna.shouldAlignTab'], true);
                assert.equal(contextMap['lsdyna.cellEditActive'], false);

                // Simulate editor select line 3 (comment line)
                editor.selection = {
                    active: new vscodeMock.Position(3, 2),
                    start: new vscodeMock.Position(3, 2),
                    end: new vscodeMock.Position(3, 2),
                    isEmpty: true,
                };
                handleSelectionChange(editor);
                assert.equal(contextMap['lsdyna.shouldAlignTab'], false);
                assert.equal(contextMap['lsdyna.cellEditActive'], false);
            } finally {
                vscodeMock.commands.executeCommand = originalExecuteCommand;
            }
        });

        it('preserves ordinary mouse drag selections that happen to match a field value', () => {
            const dataLine = '       1.0       1.0                           1.0       1.0       1.0       1.0';
            const document = fakeDoc(
                '*AIRBAG_ADIABATIC_GAS_MODEL\n' +
                '         0\n' +
                dataLine + '\n',
                '/project/main.k'
            );
            const makePosition = (line, character) => {
                const position = new vscodeMock.Position(line, character);
                position.isEqual = other => other && position.line === other.line && position.character === other.character;
                return position;
            };
            const valueStart = dataLine.lastIndexOf('1.0');
            document.languageId = 'lsdyna';
            document.getWordRangeAtPosition = () => ({
                start: makePosition(2, valueStart),
                end: makePosition(2, dataLine.length),
                isEqual: range => range && range.start.character === valueStart && range.end.character === dataLine.length,
            });

            const dragSelection = {
                start: makePosition(2, valueStart),
                end: makePosition(2, dataLine.length),
                anchor: makePosition(2, dataLine.length),
                active: makePosition(2, valueStart),
                isEmpty: false,
            };
            let selectionValue = dragSelection;
            const editor = {
                document,
                get selection() { return selectionValue; },
                set selection(value) { selectionValue = value; },
            };

            handleSelectionChange({ textEditor: editor, kind: 2, selections: [dragSelection] });

            assert.strictEqual(selectionValue, dragSelection);
        });

        it('does not auto-format when autoFormat is unset', () => {
            const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
            const originalApplyEdit = vscodeMock.workspace.applyEdit;
            let applyEditCount = 0;

            vscodeMock.workspace.getConfiguration = () => ({
                get: () => undefined,
            });
            vscodeMock.workspace.applyEdit = () => {
                applyEditCount += 1;
                return Promise.resolve(true);
            };

            try {
                const resetDoc = fakeDoc('$ reset\n', '/project/reset.txt');
                resetDoc.languageId = 'plaintext';
                handleSelectionChange({
                    document: resetDoc,
                    selection: { active: new vscodeMock.Position(0, 0) }
                });

                const document = fakeDoc('*NODE\n1 2 3\n$ Comment\n', '/project/main.k');
                document.languageId = 'lsdyna';
                const editor = {
                    document,
                    selection: { active: new vscodeMock.Position(1, 0) }
                };

                handleSelectionChange(editor);
                editor.selection.active = new vscodeMock.Position(2, 0);
                handleSelectionChange(editor);

                assert.equal(applyEditCount, 0);
            } finally {
                vscodeMock.workspace.getConfiguration = originalGetConfiguration;
                vscodeMock.workspace.applyEdit = originalApplyEdit;
            }
        });

        it('does not format the previous editor when autoFormat is disabled', async () => {
            const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
            const originalApplyEdit = vscodeMock.workspace.applyEdit;
            let applyEditCount = 0;

            vscodeMock.workspace.getConfiguration = () => ({
                get: (key, defaultValue) => key === 'autoFormat' ? 'disabled' : defaultValue,
            });
            vscodeMock.workspace.applyEdit = async () => {
                applyEditCount += 1;
                return true;
            };

            try {
                const resetDoc = fakeDoc('$ reset\n', '/project/reset.txt');
                resetDoc.languageId = 'plaintext';
                handleSelectionChange({
                    document: resetDoc,
                    selection: { active: new vscodeMock.Position(0, 0) }
                });

                const previousDoc = fakeDoc('*NODE\n1 2 3\n', '/project/previous.k');
                previousDoc.languageId = 'lsdyna';
                handleSelectionChange({
                    document: previousDoc,
                    selection: { active: new vscodeMock.Position(1, 0) }
                });

                const nextDoc = fakeDoc('*NODE\n\n', '/project/next.k');
                nextDoc.languageId = 'lsdyna';
                await handleActiveEditorChangeForFormatting({
                    document: nextDoc,
                    selection: { active: new vscodeMock.Position(1, 0) }
                });

                assert.equal(applyEditCount, 0);
            } finally {
                vscodeMock.workspace.getConfiguration = originalGetConfiguration;
                vscodeMock.workspace.applyEdit = originalApplyEdit;
            }
        });

        it('formats the previous editor on switch only when autoFormat is onBlur', async () => {
            const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
            const originalApplyEdit = vscodeMock.workspace.applyEdit;
            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            let appliedEdits = [];

            vscodeMock.workspace.getConfiguration = () => ({
                get: (key, defaultValue) => key === 'autoFormat' ? 'onBlur' : defaultValue,
            });
            vscodeMock.workspace.applyEdit = async edit => {
                appliedEdits = edit.edits;
                return true;
            };

            try {
                const resetDoc = fakeDoc('$ reset\n', '/project/reset.txt');
                resetDoc.languageId = 'plaintext';
                handleSelectionChange({
                    document: resetDoc,
                    selection: { active: new vscodeMock.Position(0, 0) }
                });

                const previousDoc = fakeDoc('*NODE\n1 2 3\n', '/project/previous.k');
                previousDoc.languageId = 'lsdyna';
                handleSelectionChange({
                    document: previousDoc,
                    selection: { active: new vscodeMock.Position(1, 0) }
                });

                const nextDoc = fakeDoc('*NODE\n\n', '/project/next.k');
                nextDoc.languageId = 'lsdyna';
                const nextEditor = {
                    document: nextDoc,
                    selection: { active: new vscodeMock.Position(1, 0) }
                };
                vscodeMock.window.activeTextEditor = nextEditor;
                await handleActiveEditorChangeForFormatting(nextEditor);

                assert.equal(appliedEdits.length, 1);
                assert.equal(appliedEdits[0].uri, previousDoc.uri);
                assert.notEqual(appliedEdits[0].text, '1 2 3');
            } finally {
                vscodeMock.workspace.getConfiguration = originalGetConfiguration;
                vscodeMock.workspace.applyEdit = originalApplyEdit;
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('does not dirty the previous document when the last editor closes', async () => {
            const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
            const originalApplyEdit = vscodeMock.workspace.applyEdit;
            let applyEditCount = 0;

            vscodeMock.workspace.getConfiguration = () => ({
                get: (key, defaultValue) => key === 'autoFormat' ? 'onBlur' : defaultValue,
            });
            vscodeMock.workspace.applyEdit = async () => {
                applyEditCount += 1;
                return true;
            };

            try {
                const previousDoc = fakeDoc('*NODE\n1 2 3\n', '/project/closing.k');
                previousDoc.languageId = 'lsdyna';
                handleSelectionChange({
                    document: previousDoc,
                    selection: { active: new vscodeMock.Position(1, 0) }
                });

                await handleActiveEditorChangeForFormatting(undefined);

                assert.equal(applyEditCount, 0);
            } finally {
                vscodeMock.workspace.getConfiguration = originalGetConfiguration;
                vscodeMock.workspace.applyEdit = originalApplyEdit;
            }
        });

        it('does not retarget onBlur formatting from an inactive editor selection event', async () => {
            const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
            const originalApplyEdit = vscodeMock.workspace.applyEdit;
            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            const appliedUris = [];

            vscodeMock.workspace.getConfiguration = () => ({
                get: (key, defaultValue) => key === 'autoFormat' ? 'onBlur' : defaultValue,
            });
            vscodeMock.workspace.applyEdit = async edit => {
                appliedUris.push(...edit.edits.map(item => item.uri));
                return true;
            };

            const makeEditor = (filePath, line) => {
                const document = fakeDoc(`*NODE\n${line}\n`, filePath);
                document.languageId = 'lsdyna';
                return {
                    document,
                    selection: { active: new vscodeMock.Position(1, 0) },
                };
            };
            const activeEditor = makeEditor('/project/active-condition.k', '1 2 3');
            const inactiveEditor = makeEditor('/project/inactive-condition.k', '4 5 6');
            const nextEditor = makeEditor('/project/next-condition.k', '7 8 9');
            const resetEditor = {
                document: Object.assign(fakeDoc('$ reset\n', '/project/reset.txt'), {
                    languageId: 'plaintext',
                }),
                selection: { active: new vscodeMock.Position(0, 0) },
            };

            try {
                vscodeMock.window.activeTextEditor = resetEditor;
                handleSelectionChange(resetEditor);
                vscodeMock.window.activeTextEditor = activeEditor;
                handleSelectionChange(activeEditor);

                // The VS Code event carries the editor whose selection changed;
                // it is not guaranteed to be the active editor in a split view.
                handleSelectionChange({
                    textEditor: inactiveEditor,
                    selections: [inactiveEditor.selection],
                    kind: 3,
                });

                vscodeMock.window.activeTextEditor = nextEditor;
                await handleActiveEditorChangeForFormatting(nextEditor);

                assert.deepEqual(appliedUris, [activeEditor.document.uri]);
            } finally {
                vscodeMock.window.activeTextEditor = resetEditor;
                handleSelectionChange(resetEditor);
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
                vscodeMock.workspace.getConfiguration = originalGetConfiguration;
                vscodeMock.workspace.applyEdit = originalApplyEdit;
            }
        });

        it('preserves the previous onBlur target when the new editor selection event arrives first', async () => {
            const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
            const originalApplyEdit = vscodeMock.workspace.applyEdit;
            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            const appliedUris = [];

            vscodeMock.workspace.getConfiguration = () => ({
                get: (key, defaultValue) => key === 'autoFormat' ? 'onBlur' : defaultValue,
            });
            vscodeMock.workspace.applyEdit = async edit => {
                appliedUris.push(...edit.edits.map(item => item.uri));
                return true;
            };

            const makeEditor = (filePath, line) => {
                const document = fakeDoc(`*NODE\n${line}\n`, filePath);
                document.languageId = 'lsdyna';
                return {
                    document,
                    selection: { active: new vscodeMock.Position(1, 0) },
                };
            };
            const previousEditor = makeEditor('/project/event-order-previous.k', '1 2 3');
            const nextEditor = makeEditor('/project/event-order-next.k', '7 8 9');
            const resetEditor = {
                document: Object.assign(fakeDoc('$ reset\n', '/project/reset.txt'), {
                    languageId: 'plaintext',
                }),
                selection: { active: new vscodeMock.Position(0, 0) },
            };

            try {
                vscodeMock.window.activeTextEditor = resetEditor;
                handleSelectionChange(resetEditor);
                vscodeMock.window.activeTextEditor = previousEditor;
                handleSelectionChange(previousEditor);

                // VS Code may publish the new editor's selection before its
                // onDidChangeActiveTextEditor listener has consumed the transition.
                vscodeMock.window.activeTextEditor = nextEditor;
                handleSelectionChange({
                    textEditor: nextEditor,
                    selections: [nextEditor.selection],
                    kind: 3,
                });
                await handleActiveEditorChangeForFormatting(nextEditor);

                assert.deepEqual(appliedUris, [previousEditor.document.uri]);
            } finally {
                vscodeMock.window.activeTextEditor = resetEditor;
                handleSelectionChange(resetEditor);
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
                vscodeMock.workspace.getConfiguration = originalGetConfiguration;
                vscodeMock.workspace.applyEdit = originalApplyEdit;
            }
        });
    });
};
