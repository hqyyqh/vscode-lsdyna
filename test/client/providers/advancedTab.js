'use strict';

const {
    assert,
    fakeDoc,
    vscodeMock,
    handleTabAlignment,
    ensureCardCellEditGuard,
    applyInlineEditChoice,
    clearInlineEditChoiceSession,
    LsdynaEditChoiceCompletionProvider,
    handleSelectionChange
} = require('./advancedFixtures');

module.exports = function registerTab() {
    describe('handleTabAlignment', () => {
        it('continues from the verified caret when a pending paste repair moves it', async () => {
            const document = fakeDoc('*NODE\n12345678' + '0'.padStart(16).repeat(3) + '0'.padStart(8).repeat(2));
            document.languageId = 'lsdyna';
            document.version = 1;
            const editor = { document, selection: new vscodeMock.Selection(
                new vscodeMock.Position(1, 12), new vscodeMock.Position(1, 12)),
                edit: async () => { throw Error('An aligned row must not be rewritten'); } };
            const previous = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;
            const release = require('../../../src/extension')._internals.beginCardCellPostEditBarrier(document);
            const guard = ensureCardCellEditGuard();
            try {
                const pending = handleTabAlignment(editor, 1);
                document.version++;
                editor.selection = new vscodeMock.Selection(new vscodeMock.Position(1, 24), new vscodeMock.Position(1, 24));
                guard.markAp(document, 1, 1, 24);
                release();
                await pending;
                assert.deepEqual([editor.selection.start.character, editor.selection.end.character], [25, 40]);
            } finally {
                release();
                guard.clearNav();
                vscodeMock.window.activeTextEditor = previous;
            }
        });

        for (const direction of [1, -1]) {
            for (const state of ['new', 'edited', 'moved', 'stale']) {
                it(`selects the current field or continues a valid edit (${direction}, ${state})`, async () => {
                    const document = fakeDoc('*NODE\n12345678' + '0'.padStart(16).repeat(3) + '0'.padStart(8).repeat(2));
                    document.languageId = 'lsdyna';
                    document.version = 1;
                    const guard = ensureCardCellEditGuard();
                    // A typed NID ends exactly where X starts. Only a valid edit
                    // mark owns that boundary; a newly placed caret belongs to X.
                    if (state !== 'new') guard.markAp(document, 1, 0, 8);
                    if (state === 'stale') document.version++;
                    const caret = new vscodeMock.Position(1, state === 'moved' ? 30 : 8);
                    const editor = { document, selection: new vscodeMock.Selection(caret, caret),
                        edit: async () => { throw Error('An aligned row must not be rewritten'); } };
                    const previous = vscodeMock.window.activeTextEditor;
                    vscodeMock.window.activeTextEditor = editor;
                    try {
                        await handleTabAlignment(editor, direction);
                        const range = state === 'edited' && direction === -1 ? [65, 72]
                            : state === 'moved' ? [25, 40] : [9, 24];
                        assert.deepEqual([editor.selection.start.character, editor.selection.end.character], range);
                    } finally {
                        guard.clearNav();
                        vscodeMock.window.activeTextEditor = previous;
                    }
                });
            }
        }

        for (const scenario of ['readonly', 'closed-during-permission', 'replaced-during-permission']) {
            it(`does not align or move the cursor when ${scenario}`, async () => {
                const document = fakeDoc('*NODE\n12323\n', '/project/main.k');
                document.languageId = 'lsdyna';
                document.uri.scheme = 'testfs';
                const selection = new vscodeMock.Selection(new vscodeMock.Position(1, 0), new vscodeMock.Position(1, 0));
                let edits = 0;
                let permissionChecks = 0;
                const editor = { document, selection, selections: [selection], edit: async () => { edits++; return true; } };
                const originalFs = vscodeMock.workspace.fs;
                const originalPermissions = vscodeMock.FilePermission;
                vscodeMock.FilePermission = { Readonly: 1 };
                vscodeMock.workspace.fs = { stat: async () => {
                    permissionChecks++;
                    if (scenario === 'closed-during-permission') document.isClosed = true;
                    if (scenario === 'replaced-during-permission') editor.document = { ...document };
                    return { permissions: scenario === 'readonly' ? 1 : 0 };
                } };
                try {
                    await handleTabAlignment(editor, 1);
                    assert.equal(permissionChecks, 1);
                    assert.equal(edits, 0);
                    assert.strictEqual(editor.selection, selection);
                    assert.equal(document.lineAt(1).text, '12323');
                } finally {
                    vscodeMock.workspace.fs = originalFs;
                    vscodeMock.FilePermission = originalPermissions;
                }
            });
        }

        it('fails closed without partially rewriting a multi-cursor edit', async () => {
            const document = fakeDoc('*NODE\n1\n2\n', '/project/main.k');
            document.languageId = 'lsdyna';
            let editCalled = false;
            let selectionSet = false;
            let selectionVal = new vscodeMock.Selection(
                new vscodeMock.Position(1, 0),
                new vscodeMock.Position(1, 0),
            );
            const originalSelections = [
                selectionVal,
                new vscodeMock.Selection(
                    new vscodeMock.Position(2, 0),
                    new vscodeMock.Position(2, 0),
                ),
            ];
            const editor = {
                document,
                selections: originalSelections,
                edit: async () => {
                    editCalled = true;
                    return true;
                },
                get selection() { return selectionVal; },
                set selection(value) {
                    selectionSet = true;
                    selectionVal = value;
                },
            };

            await handleTabAlignment(editor, 1);

            assert.equal(editCalled, false);
            assert.equal(selectionSet, false);
            assert.strictEqual(editor.selections, originalSelections);
        });

        it('delegates an arbitrary multi-line selection to native indentation', async () => {
            const document = fakeDoc('*NODE\n       1               0               0               0\n       2               0               0               0\n', '/project/main.k');
            document.languageId = 'lsdyna';
            const selection = new vscodeMock.Selection(
                new vscodeMock.Position(1, 3),
                new vscodeMock.Position(2, 12),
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
            const originalExecuteCommand = vscodeMock.commands.executeCommand;
            vscodeMock.commands.executeCommand = async command => {
                commands.push(command);
            };
            ensureCardCellEditGuard().clearNav();
            try {
                await handleTabAlignment(editor, 1);
                assert.equal(editCalled, false);
                assert.deepEqual(commands, ['tab']);
                assert.strictEqual(editor.selection, selection);
            } finally {
                vscodeMock.commands.executeCommand = originalExecuteCommand;
            }
        });

        it('does not reinterpret an arbitrary partial field selection as guarded Tab navigation', async () => {
            const document = fakeDoc('*NODE\n       1               0               0               0\n', '/project/main.k');
            document.languageId = 'lsdyna';
            const selection = new vscodeMock.Selection(
                new vscodeMock.Position(1, 2),
                new vscodeMock.Position(1, 6),
            );
            const commands = [];
            const editor = { document, selections: [selection], selection };
            const originalExecuteCommand = vscodeMock.commands.executeCommand;
            vscodeMock.commands.executeCommand = async command => commands.push(command);
            ensureCardCellEditGuard().clearNav();
            try {
                await handleTabAlignment(editor, 1);
                assert.deepEqual(commands, ['tab']);
                assert.strictEqual(editor.selection, selection);
            } finally {
                vscodeMock.commands.executeCommand = originalExecuteCommand;
            }
        });

        it('lets the user keep a comma-delimited card byte-identical', async () => {
                const document = fakeDoc('*NODE\n1,2,3,4\n', '/project/main.k');
                document.languageId = 'lsdyna';
                let editCalled = false;
                let selectionSet = false;
                const delegatedCommands = [];
                let selectionVal = new vscodeMock.Selection(
                    new vscodeMock.Position(1, 0),
                    new vscodeMock.Position(1, 0),
                );
                const editor = {
                    document,
                    edit: async () => {
                        editCalled = true;
                        return true;
                    },
                    get selection() { return selectionVal; },
                    set selection(value) {
                        selectionSet = true;
                        selectionVal = value;
                    },
                };
                const originalExecuteCommand = vscodeMock.commands.executeCommand;
                const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
                vscodeMock.window.activeTextEditor = editor;
                vscodeMock.commands.executeCommand = async command => {
                    delegatedCommands.push(command);
                };

                try {
                    await handleTabAlignment(editor, 1);
                    assert.equal(editCalled, false);
                    assert.equal(selectionSet, false);
                    assert.ok(delegatedCommands.includes('editor.action.triggerSuggest'));

                    const provider = new LsdynaEditChoiceCompletionProvider();
                    const items = await provider.provideCompletionItems(
                        document,
                        selectionVal.active,
                    ).items;
                    assert.strictEqual(items.length, 2);
                    assert.ok(items.every(item => item.label.description.startsWith('→')));
                    const keep = items.find(item => item.command.arguments[1] === 'keep-original');
                    assert.ok(keep.preselect, 'the byte-identical choice should be neutral default');
                    await applyInlineEditChoice(...keep.command.arguments);
                    assert.ok(!delegatedCommands.includes('tab'));
                } finally {
                    clearInlineEditChoiceSession();
                    vscodeMock.commands.executeCommand = originalExecuteCommand;
                    vscodeMock.window.activeTextEditor = originalActiveTextEditor;
                }
        });

        it('applies the value-order interpretation selected by the user', async () => {
            const document = fakeDoc(
                '*MAT_PIECEWISE_LINEAR_PLASTICITY\n1 7.85000-9\n',
                '/project/main.k',
            );
            document.languageId = 'lsdyna';
            let editedText = null;
            let selectionVal = new vscodeMock.Selection(
                new vscodeMock.Position(1, 0),
                new vscodeMock.Position(1, 0),
            );
            const editor = {
                document,
                edit: async callback => {
                    callback({ replace: (_range, text) => { editedText = text; } });
                    return true;
                },
                get selection() { return selectionVal; },
                set selection(value) { selectionVal = value; },
            };
            const originalExecuteCommand = vscodeMock.commands.executeCommand;
            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;
            vscodeMock.commands.executeCommand = async () => undefined;

            try {
                await handleTabAlignment(editor, 1);
                assert.strictEqual(editedText, null);
                const provider = new LsdynaEditChoiceCompletionProvider();
                const items = await provider.provideCompletionItems(document, selectionVal.active).items;
                const valueOrder = items.find(item => item.command.arguments[1] === 'value-order');
                assert.ok(valueOrder.label.description.includes('['));
                await applyInlineEditChoice(...valueOrder.command.arguments);
                assert.ok(editedText);
                assert.equal(editedText.slice(0, 10).trim(), '1');
                assert.equal(editedText.slice(10, 20).trim(), '7.85000-9');
                assert.equal(selectionVal.active.character, 0);
                assert.equal(selectionVal.anchor.character, 10);
            } finally {
                clearInlineEditChoiceSession();
                vscodeMock.commands.executeCommand = originalExecuteCommand;
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('aligns the line and selects the current field before advancing', async () => {
            const document = fakeDoc('*NODE\n12323\n', '/project/main.k');
            document.languageId = 'lsdyna';
            let editCalled = false;
            let editVal = '';
            let selectionVal = new vscodeMock.Selection(new vscodeMock.Position(1, 5), new vscodeMock.Position(1, 5));

            const editor = {
                document,
                edit: async (callback) => {
                    editCalled = true;
                    const builder = {
                        replace: (r, v) => { editVal = v; }
                    };
                    callback(builder);
                    return true;
                },
                get selection() { return selectionVal; },
                set selection(v) { selectionVal = v; }
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;

            try {
                await handleTabAlignment(editor);
                assert.ok(editCalled);
                // Width of NID is 8 in mock *NODE
                assert.equal(editVal.slice(0, 8), '   12323');
                assert.equal(selectionVal.active.character, 0);
                assert.equal(selectionVal.anchor.character, 8);
                await handleTabAlignment(editor);
                // Continued navigation keeps the separator before X.
                assert.equal(selectionVal.active.character, 9);
                assert.equal(selectionVal.active.line, 1);
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('uses the invoking caret when an older selection event arrives while Tab is pending', async () => {
            const document = fakeDoc('*NODE\n12323\n', '/project/main.k');
            document.languageId = 'lsdyna';
            let selectionVal = new vscodeMock.Selection(
                new vscodeMock.Position(1, 0),
                new vscodeMock.Position(1, 0),
            );
            const editor = {
                document,
                selections: [selectionVal],
                edit: async callback => {
                    callback({ replace: () => {} });
                    return true;
                },
                get selection() { return selectionVal; },
                set selection(value) {
                    selectionVal = value;
                    this.selections = [value];
                },
            };
            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;

            try {
                const tabPromise = handleTabAlignment(editor, 1);
                selectionVal = new vscodeMock.Selection(
                    new vscodeMock.Position(1, 16),
                    new vscodeMock.Position(1, 16),
                );
                editor.selections = [selectionVal];
                handleSelectionChange({ textEditor: editor });
                await tabPromise;

                assert.equal(selectionVal.active.line, 1);
                assert.equal(selectionVal.active.character, 0);
                assert.equal(selectionVal.anchor.character, 8);
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('repairs a uniquely mapped whitespace-collapsed row and navigates', async () => {
            const document = fakeDoc('*NODE\n1 2 3 4\n', '/project/main.k');
            document.languageId = 'lsdyna';
            let editCalled = false;
            let delegatedCommand = null;
            let selectionVal = new vscodeMock.Selection(new vscodeMock.Position(1, 0), new vscodeMock.Position(1, 0));
            const editor = {
                document,
                edit: async callback => {
                    editCalled = true;
                    callback({ replace: () => {} });
                    return true;
                },
                get selection() { return selectionVal; },
                set selection(v) { selectionVal = v; },
            };
            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            const originalExecuteCommand = vscodeMock.commands.executeCommand;
            vscodeMock.window.activeTextEditor = editor;
            vscodeMock.commands.executeCommand = async command => {
                delegatedCommand = command;
            };
            try {
                await handleTabAlignment(editor, 1);
                assert.equal(editCalled, true);
                assert.equal(delegatedCommand, 'setContext');
                assert.equal(selectionVal.active.character, 0);
                assert.equal(selectionVal.anchor.character, 8);
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
                vscodeMock.commands.executeCommand = originalExecuteCommand;
            }
        });

        it('keeps an unsafe over-width line unchanged without native indentation', async () => {
            const document = fakeDoc('*NODE\n123456789 2 3 4\n', '/project/main.k');
            document.languageId = 'lsdyna';
            let editCalled = false;
            const delegatedCommands = [];
            let selectionVal = new vscodeMock.Selection(
                new vscodeMock.Position(1, 0),
                new vscodeMock.Position(1, 0)
            );
            const editor = {
                document,
                edit: async () => {
                    editCalled = true;
                    return true;
                },
                get selection() { return selectionVal; },
                set selection(v) { selectionVal = v; },
            };

            const originalExecuteCommand = vscodeMock.commands.executeCommand;
            vscodeMock.commands.executeCommand = async command => {
                delegatedCommands.push(command);
            };
            try {
                await handleTabAlignment(editor, 1);

                assert.equal(editCalled, false);
                assert.equal(selectionVal.active.character, 0);
                assert.ok(!delegatedCommands.includes('tab'));
                assert.ok(!delegatedCommands.includes('outdent'));
            } finally {
                vscodeMock.commands.executeCommand = originalExecuteCommand;
            }
        });

        it('leaves the leading blank outside the selection after an empty field', async () => {
            const document = fakeDoc('*NODE\n        \n', '/project/main.k');
            document.languageId = 'lsdyna';
            let editCalled = false;
            let editVal = '';
            let selectionVal = new vscodeMock.Selection(new vscodeMock.Position(1, 2), new vscodeMock.Position(1, 2));

            const editor = {
                document,
                edit: async (callback) => {
                    editCalled = true;
                    const builder = {
                        replace: (r, v) => { editVal = v; }
                    };
                    callback(builder);
                    return true;
                },
                get selection() { return selectionVal; },
                set selection(v) { selectionVal = v; }
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;

            try {
                await handleTabAlignment(editor);
                assert.ok(editCalled);
                assert.equal(selectionVal.active.character, 0);
                assert.equal(selectionVal.anchor.character, 8);
                await handleTabAlignment(editor);
                assert.equal(selectionVal.active.character, 9);
                assert.equal(selectionVal.active.line, 1);
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('does not truncate subsequent content when tabbing on a line that already has subsequent values', async () => {
            const document = fakeDoc('*NODE\n12323               0               0\n', '/project/main.k');
            document.languageId = 'lsdyna';
            let editCalled = false;
            let editVal = '';
            let selectionVal = new vscodeMock.Selection(new vscodeMock.Position(1, 5), new vscodeMock.Position(1, 5));

            const editor = {
                document,
                edit: async (callback) => {
                    editCalled = true;
                    const builder = {
                        replace: (r, v) => { editVal = v; }
                    };
                    callback(builder);
                    return true;
                },
                get selection() { return selectionVal; },
                set selection(v) { selectionVal = v; }
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;

            try {
                await handleTabAlignment(editor);
                assert.ok(editCalled);
                // The subsequent fields (X, Y) should not be deleted, so editVal should contain '0'
                assert.ok(editVal.includes('0'));
                assert.equal(selectionVal.active.character, 0);
                assert.equal(selectionVal.anchor.character, 8);
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('loops cursor back to the first field of the current line on the last field', async () => {
            const document = fakeDoc('*NODE\n' + '12323'.padStart(8) + '0'.padStart(16).repeat(3) + '0'.padStart(8).repeat(2) + '\n       0       0       0\n', '/project/main.k');
            document.languageId = 'lsdyna';
            let editCalled = false;
            // Cursor placed in the last field (col 65, i.e., field index 5)
            let selectionVal = new vscodeMock.Selection(new vscodeMock.Position(1, 65), new vscodeMock.Position(1, 65));

            const editor = {
                document,
                edit: async (callback) => {
                    editCalled = true;
                    return true;
                },
                get selection() { return selectionVal; },
                set selection(v) { selectionVal = v; }
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;

            try {
                await handleTabAlignment(editor);
                assert.equal(selectionVal.active.character, 65);
                await handleTabAlignment(editor);
                // Continued navigation wraps to line 1, character 0 (first field start)
                assert.equal(selectionVal.active.line, 1);
                assert.equal(selectionVal.active.character, 0);
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('loops cursor back to the first field of the current line when cursor is at the end of the last field', async () => {
            const document = fakeDoc('*NODE\n' + '12323'.padStart(8) + '0'.padStart(16).repeat(3) + '0'.padStart(8).repeat(2) + '\n       0       0       0\n', '/project/main.k');
            document.languageId = 'lsdyna';
            let editCalled = false;
            // The NODE card ends at column 72; a caret beyond it still selects the last field.
            let selectionVal = new vscodeMock.Selection(new vscodeMock.Position(1, 80), new vscodeMock.Position(1, 80));

            const editor = {
                document,
                edit: async (callback) => {
                    editCalled = true;
                    return true;
                },
                get selection() { return selectionVal; },
                set selection(v) { selectionVal = v; }
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;

            try {
                await handleTabAlignment(editor);
                assert.equal(selectionVal.active.character, 65);
                await handleTabAlignment(editor);
                // Continued navigation wraps to line 1, character 0
                assert.equal(selectionVal.active.line, 1);
                assert.equal(selectionVal.active.character, 0);
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('does not insert a newline and loops cursor back to the first field of the current line when tabbing at the last field and the next line is a keyword', async () => {
            const document = fakeDoc('*NODE\n' + '12323'.padStart(8) + '0'.padStart(16).repeat(3) + '0'.padStart(8).repeat(2) + '\n*ELEMENT\n', '/project/main.k');
            document.languageId = 'lsdyna';
            let editCalled = false;
            let editVal = '';
            let selectionVal = new vscodeMock.Selection(new vscodeMock.Position(1, 80), new vscodeMock.Position(1, 80));

            const editor = {
                document,
                edit: async (callback) => {
                    editCalled = true;
                    const builder = {
                        replace: (r, v) => {},
                        insert: (pos, text) => {
                            if (text === '\n') {
                                editVal += '\n';
                            }
                        }
                    };
                    callback(builder);
                    return true;
                },
                get selection() { return selectionVal; },
                set selection(v) { selectionVal = v; }
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;

            try {
                await handleTabAlignment(editor);
                assert.equal(editCalled, false);
                assert.equal(editVal, ''); // should not insert a newline
                assert.equal(selectionVal.active.character, 65);
                await handleTabAlignment(editor);
                // Continued navigation wraps to line 1, character 0
                assert.equal(selectionVal.active.line, 1);
                assert.equal(selectionVal.active.character, 0);
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('advances from a field whose start touches the previous empty field boundary', async () => {
            const dataLine = '       1.0       1.0                           1.0       1.0       1.0       1.0';
            const document = fakeDoc(
                '*CONTACT_AUTOMATIC_SINGLE_SURFACE\n' +
                '$#   surfa     surfb  surfatyp  surfbtyp   saboxid   sbboxid      sapr      sbpr\n' +
                '                             0         0                             0         0\n' +
                '$#      fs        fd        dc        vc       vdc    penchk        bt        dt\n' +
                '       0.0       0.0       0.0       0.0       0.0                 0.0   1.0E+20\n' +
                '$#    sfsa      sfsb      sast      sbst     sfsat     sfsbt       fsf       vsf\n' +
                dataLine + '\n',
                '/project/main.k'
            );
            document.languageId = 'lsdyna';

            let selectionVal = new vscodeMock.Selection(
                new vscodeMock.Position(6, 30),
                new vscodeMock.Position(6, 40)
            );
            const editor = {
                document,
                edit: async (callback) => {
                    callback({ replace() {} });
                    return true;
                },
                get selection() { return selectionVal; },
                set selection(v) { selectionVal = v; }
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;

            try {
                await handleTabAlignment(editor);
                assert.equal(selectionVal.active.line, 6);
                assert.equal(selectionVal.active.character, 40);
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('Tab from full previous exclusive end advances to next field (does not skip)', async () => {
            // *NODE: NID w=8, X w=16. Full NID exclusive end = col 8 = X start.
            // A newly placed caret at this boundary selects X without skipping it.
            const document = fakeDoc('*NODE\n12345678' + '0'.padStart(16).repeat(3) + '0'.padStart(8).repeat(2) + '\n', '/project/main.k');
            document.languageId = 'lsdyna';
            let selectionVal = new vscodeMock.Selection(
                new vscodeMock.Position(1, 8),
                new vscodeMock.Position(1, 8)
            );
            const editor = {
                document,
                edit: async (callback) => {
                    callback({ replace() {} });
                    return true;
                },
                get selection() { return selectionVal; },
                set selection(v) { selectionVal = v; },
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;
            try {
                await handleTabAlignment(editor, 1);
                // Selection is built as Selection(selEnd, selStart); active is the nav left edge.
                assert.equal(selectionVal.active.line, 1);
                assert.equal(selectionVal.active.character, 9);
                assert.equal(selectionVal.anchor.character, 24);
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('Tab from empty previous field start still advances (no loop)', async () => {
            // Empty NID; first Tab selects X, second Tab advances to Y.
            const document = fakeDoc('*NODE\n                                 0\n', '/project/main.k');
            document.languageId = 'lsdyna';
            let selectionVal = new vscodeMock.Selection(
                new vscodeMock.Position(1, 8),
                new vscodeMock.Position(1, 8)
            );
            const editor = {
                document,
                edit: async (callback) => {
                    callback({ replace() {} });
                    return true;
                },
                get selection() { return selectionVal; },
                set selection(v) { selectionVal = v; },
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;
            try {
                await handleTabAlignment(editor, 1);
                assert.equal(selectionVal.active.line, 1);
                assert.equal(selectionVal.active.character, 9);
                assert.equal(selectionVal.anchor.character, 24);
                await handleTabAlignment(editor, 1);
                assert.equal(selectionVal.active.character, 25);
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('Shift+Tab at next-field start after full previous goes to previous field', async () => {
            const document = fakeDoc('*NODE\n12345678' + '0'.padStart(16).repeat(3) + '0'.padStart(8).repeat(2) + '\n', '/project/main.k');
            document.languageId = 'lsdyna';
            // Caret at col 8: first select X, then move back to NID [0,8).
            let selectionVal = new vscodeMock.Selection(
                new vscodeMock.Position(1, 8),
                new vscodeMock.Position(1, 8)
            );
            const editor = {
                document,
                edit: async (callback) => {
                    callback({ replace() {} });
                    return true;
                },
                get selection() { return selectionVal; },
                set selection(v) { selectionVal = v; },
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;
            try {
                await handleTabAlignment(editor, -1);
                assert.equal(selectionVal.active.line, 1);
                assert.equal(selectionVal.active.character, 9);
                assert.equal(selectionVal.anchor.character, 24);
                await handleTabAlignment(editor, -1);
                // Continued reverse navigation selects NID.
                assert.equal(selectionVal.active.character, 0);
                assert.equal(selectionVal.anchor.character, 8);
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('hands Shift+Tab back to native outdent outside a fixed-column card', async () => {
            const document = fakeDoc('plain text', '/project/main.k');
            document.languageId = 'lsdyna';
            const selection = new vscodeMock.Selection(
                new vscodeMock.Position(0, 4),
                new vscodeMock.Position(0, 4),
            );
            const editor = { document, selection, selections: [selection] };
            const commands = [];
            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            const originalExecuteCommand = vscodeMock.commands.executeCommand;
            vscodeMock.window.activeTextEditor = editor;
            vscodeMock.commands.executeCommand = command => {
                commands.push(command);
                return Promise.resolve();
            };

            try {
                await handleTabAlignment(editor, -1);
                assert.ok(commands.includes('outdent'));
                assert.ok(!commands.includes('tab'));
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
                vscodeMock.commands.executeCommand = originalExecuteCommand;
            }
        });
    });
};
