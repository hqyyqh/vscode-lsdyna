'use strict';

const {
    assert,
    path,
    fakeDoc,
    vscodeMock,
    formatLineIfNeeded,
    setFormatLineErrorObserverForTesting,
    getPathEntryRange,
    splitIncludePathEntry,
    formatPathEntryIfNeeded,
    collectIncludePathLengthDiagnostics
} = require('./advancedFixtures');

module.exports = function registerPaths() {
    describe('getPathEntryRange', () => {
        it('identifies the correct range for single and multi-line paths under *INCLUDE_PATH', () => {
            const document = fakeDoc(
                '*INCLUDE_PATH\n' +
                '/short/path\n' +
                '/long/path/part1/ +\n' +
                'part2/part3/ +\n' +
                'part4\n' +
                '/another/path\n',
                '/project/main.k'
            );

            // /short/path is at index 1
            const r1 = getPathEntryRange(document, 1, 0);
            assert.deepEqual(r1, { start: 1, end: 1 });

            // /long/path/... starts at 2, ends at 4
            const r2 = getPathEntryRange(document, 2, 0);
            assert.deepEqual(r2, { start: 2, end: 4 });

            const r3 = getPathEntryRange(document, 3, 0);
            assert.deepEqual(r3, { start: 2, end: 4 });

            const r4 = getPathEntryRange(document, 4, 0);
            assert.deepEqual(r4, { start: 2, end: 4 });

            // /another/path is at index 5
            const r5 = getPathEntryRange(document, 5, 0);
            assert.deepEqual(r5, { start: 5, end: 5 });
        });
    });

    describe('formatPathEntryIfNeeded', () => {
        it('enforces the 80/156/236 LS-DYNA path boundaries', () => {
            const cases = [
                [80, 'unchanged', 1],
                [81, 'formatted', 2],
                [156, 'formatted', 2],
                [157, 'formatted', 3],
                [236, 'formatted', 3],
            ];

            for (const [length, status, lineCount] of cases) {
                const result = splitIncludePathEntry('x'.repeat(length));
                assert.equal(result.status, status, `length ${length}`);
                assert.equal(result.lines.length, lineCount, `length ${length}`);
                assert.ok(result.lines.every(line => line.length <= 80), `length ${length}`);
            }

            assert.deepEqual(splitIncludePathEntry('x'.repeat(237)), {
                status: 'tooLong',
                maxLength: 236,
                actualLength: 237,
            });
        });

        it('does not edit a 237-character path and emits an explicit diagnostic', async () => {
            const longPath = 'x'.repeat(237);
            const document = fakeDoc(
                `*INCLUDE_PATH\r\n${longPath}\r\n*INCLUDE\r\n${longPath}\r\n`,
                '/project/main.k'
            );
            let editCalled = false;
            const editor = {
                document,
                edit: async () => {
                    editCalled = true;
                    return true;
                },
            };
            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;

            try {
                const result = await formatPathEntryIfNeeded(document, 1, 0);
                const diagnostics = collectIncludePathLengthDiagnostics(document);

                assert.equal(result.status, 'tooLong');
                assert.equal(editCalled, false);
                assert.equal(diagnostics.length, 2);
                assert.ok(diagnostics.every(diagnostic => diagnostic.code === 'include-path-too-long'));
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('wraps paths longer than 80 characters into segments of 78 characters with " +"', async () => {
            const longPath = 'a'.repeat(78) + 'b'.repeat(10); // length 88
            const document = fakeDoc(`*INCLUDE_PATH\n${longPath}\n`, '/project/main.k');

            let editCalled = false;
            let editRange, editVal;

            const editor = {
                document,
                edit: async (callback) => {
                    editCalled = true;
                    const builder = {
                        replace: (r, v) => {
                            editRange = r;
                            editVal = v;
                        }
                    };
                    callback(builder);
                    return true;
                }
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;

            try {
                await formatPathEntryIfNeeded(document, 1, 0);
                assert.ok(editCalled);
                assert.deepEqual(editRange.start, new vscodeMock.Position(1, 0));
                assert.deepEqual(editRange.end, new vscodeMock.Position(1, 88));

                // Segments should be:
                // Line 1: 78 chars of 'a' + ' +' (length 80)
                // Line 2: 10 chars of 'b'
                const expectedText = 'a'.repeat(78) + ' +\n' + 'b'.repeat(10);
                assert.equal(editVal, expectedText);
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('wraps the maximum LS-DYNA include pathname length into three physical lines', async () => {
            const longPath = 'a'.repeat(78) + 'b'.repeat(78) + 'c'.repeat(80); // length 236
            const document = fakeDoc(`*INCLUDE_PATH\n${longPath}\n`, '/project/main.k');

            let editCalled = false;
            let editVal;

            const editor = {
                document,
                edit: async (callback) => {
                    editCalled = true;
                    const builder = {
                        replace: (r, v) => {
                            editVal = v;
                        }
                    };
                    callback(builder);
                    return true;
                }
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;

            try {
                await formatPathEntryIfNeeded(document, 1, 0);
                assert.ok(editCalled);
                assert.equal(
                    editVal,
                    'a'.repeat(78) + ' +\n' +
                    'b'.repeat(78) + ' +\n' +
                    'c'.repeat(80)
                );
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('merges multi-line paths that are shortened to <= 80 characters', async () => {
            const document = fakeDoc('*INCLUDE_PATH\n/short/path/part1 +\npart2\n', '/project/main.k');

            let editCalled = false;
            let editRange, editVal;

            const editor = {
                document,
                edit: async (callback) => {
                    editCalled = true;
                    const builder = {
                        replace: (r, v) => {
                            editRange = r;
                            editVal = v;
                        }
                    };
                    callback(builder);
                    return true;
                }
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;

            try {
                await formatPathEntryIfNeeded(document, 1, 0);
                assert.ok(editCalled);
                assert.deepEqual(editRange.start, new vscodeMock.Position(1, 0));
                // /short/path/part1 + ends on line 1, part2 is on line 2 (5 chars)
                assert.deepEqual(editRange.end, new vscodeMock.Position(2, 5));
                assert.equal(editVal, '/short/path/part1part2');
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });
    });

    describe('formatLineIfNeeded integration', () => {
        it('automatically triggers path wrapping for *INCLUDE_PATH when formatLineIfNeeded is called', async () => {
            const longPath = 'a'.repeat(85);
            const document = fakeDoc(`*INCLUDE_PATH\n${longPath}\n`, '/project/main.k');

            let editCalled = false;
            let editVal;

            const editor = {
                document,
                edit: async (callback) => {
                    editCalled = true;
                    const builder = {
                        replace: (r, v) => {
                            editVal = v;
                        }
                    };
                    callback(builder);
                    return true;
                }
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;

            try {
                await formatLineIfNeeded(document, 1);
                assert.ok(editCalled);
                assert.equal(editVal, 'a'.repeat(78) + ' +\n' + 'a'.repeat(7));
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('automatically wraps single 80-column *INCLUDE filename cards', async () => {
            const longPath = 'a'.repeat(78) + 'b'.repeat(12);
            const document = fakeDoc(`*INCLUDE\n${longPath}\n`, '/project/main.k');

            let editCalled = false;
            let editVal;

            const editor = {
                document,
                edit: async (callback) => {
                    editCalled = true;
                    const builder = {
                        replace: (r, v) => {
                            editVal = v;
                        }
                    };
                    callback(builder);
                    return true;
                }
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;

            try {
                await formatLineIfNeeded(document, 1);
                assert.ok(editCalled);
                assert.equal(editVal, 'a'.repeat(78) + ' +\n' + 'b'.repeat(12));
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('leaves ordinary comments unchanged', async () => {
            const document = fakeDoc(
                '*SECTION_SHELL\n' +
                '$ Units: mm, ms, kg\n' +
                '         1         2',
                '/project/main.k'
            );
            document.languageId = 'lsdyna';
            let editCalled = false;
            const editor = {
                document,
                edit: async () => {
                    editCalled = true;
                    return true;
                }
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;
            try {
                await formatLineIfNeeded(document, 1);
                assert.equal(editCalled, false);
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('leaves an unsafe over-width data line unchanged', async () => {
            const document = fakeDoc(
                '*SECTION_SHELL\n' +
                '12345678901 2',
                '/project/main.k'
            );
            document.languageId = 'lsdyna';
            let editCalled = false;
            const editor = {
                document,
                edit: async () => {
                    editCalled = true;
                    return true;
                }
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;
            try {
                await formatLineIfNeeded(document, 1);
                assert.equal(editCalled, false);
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('does not call a TextEditor that became invisible during an async check', async () => {
            const document = fakeDoc('*NODE\n1 2 3\n', '/project/closing.k');
            document.languageId = 'lsdyna';
            let editCalled = false;
            const errors = [];
            const editor = {
                document,
                viewColumn: undefined,
                edit: async () => {
                    editCalled = true;
                    throw new Error('Illegal argument: TextEditor');
                },
            };
            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = editor;
            setFormatLineErrorObserverForTesting(error => errors.push(error));

            try {
                await formatLineIfNeeded(document, 1);
                assert.equal(editCalled, false);
                assert.deepEqual(errors, []);
            } finally {
                setFormatLineErrorObserverForTesting(null);
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('keeps automatic line formatting single-flight across async readonly checks', async () => {
            const firstDocument = fakeDoc('*NODE\n1 2 3\n', '/project/first.k');
            const secondDocument = fakeDoc('*NODE\n4 5 6\n', '/project/second.k');
            firstDocument.languageId = 'lsdyna';
            secondDocument.languageId = 'lsdyna';
            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            const originalApplyEdit = vscodeMock.workspace.applyEdit;
            const appliedUris = [];
            let releaseApply;
            const applyGate = new Promise(resolve => {
                releaseApply = resolve;
            });

            vscodeMock.window.activeTextEditor = {
                document: fakeDoc('*NODE\n\n', '/project/current.k'),
            };
            vscodeMock.workspace.applyEdit = async edit => {
                appliedUris.push(...edit.edits.map(item => item.uri));
                await applyGate;
                return true;
            };

            try {
                const first = formatLineIfNeeded(firstDocument, 1);
                const second = formatLineIfNeeded(secondDocument, 1);
                await new Promise(resolve => setImmediate(resolve));

                assert.equal(appliedUris.length, 1);
                releaseApply();
                await Promise.all([first, second]);
            } finally {
                releaseApply();
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
                vscodeMock.workspace.applyEdit = originalApplyEdit;
            }
        });

        it('abandons automatic formatting when the document closes during the readonly check', async () => {
            const document = fakeDoc('*NODE\n1 2 3\n', '/project/closing.k');
            document.languageId = 'lsdyna';
            document.isClosed = false;
            const originalLineAt = document.lineAt.bind(document);
            document.lineAt = line => {
                if (document.isClosed) throw new Error('closed document accessed');
                return originalLineAt(line);
            };
            const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
            const originalWorkspaceFs = vscodeMock.workspace.fs;
            const originalApplyEdit = vscodeMock.workspace.applyEdit;
            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            let releaseStat;
            const statGate = new Promise(resolve => {
                releaseStat = resolve;
            });
            let applyEditCount = 0;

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
            vscodeMock.workspace.applyEdit = async () => {
                applyEditCount += 1;
                return true;
            };
            vscodeMock.window.activeTextEditor = undefined;

            try {
                const formatting = formatLineIfNeeded(document, 1);
                document.isClosed = true;
                releaseStat();
                await formatting;
                assert.equal(applyEditCount, 0);
            } finally {
                releaseStat();
                vscodeMock.workspace.getConfiguration = originalGetConfiguration;
                vscodeMock.workspace.fs = originalWorkspaceFs;
                vscodeMock.workspace.applyEdit = originalApplyEdit;
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });
    });
};
