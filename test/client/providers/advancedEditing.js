'use strict';

const {
    assert,
    fieldData,
    fakeDoc,
    vscodeMock,
    handleEnterIndentationRemoval,
    planAlignedLine,
    alignLineText,
    analyzeTabLineInterpretation
} = require('./advancedFixtures');

module.exports = function registerEditing() {
    describe('handleEnterIndentationRemoval', () => {
        it('preserves copied indentation by default', async () => {
            const document = fakeDoc('line 1\n    ', '/project/main.k');
            document.languageId = 'lsdyna';
            let editCalled = false;
            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            vscodeMock.window.activeTextEditor = {
                document,
                edit: async () => { editCalled = true; },
            };

            try {
                await handleEnterIndentationRemoval({
                    document,
                    contentChanges: [{
                        range: new vscodeMock.Range(0, 6, 0, 6),
                        rangeLength: 0,
                        text: '\n    ',
                    }],
                });
                assert.equal(editCalled, false);
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            }
        });

        it('should delete auto-copied spaces on enter key press', async () => {
            const document = fakeDoc('        line 1\n        ', '/project/main.k');
            document.languageId = 'lsdyna';

            let deleteCalled = false;
            let deletedRange = null;

            const activeEditor = {
                document,
                edit: async (callback) => {
                    const editBuilder = {
                        delete: (range) => {
                            deleteCalled = true;
                            deletedRange = range;
                        }
                    };
                    callback(editBuilder);
                }
            };

            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
            vscodeMock.window.activeTextEditor = activeEditor;
            vscodeMock.workspace.getConfiguration = () => ({
                get: (key, defaultValue) => key === 'clearAutoIndentOnEnter' ? true : defaultValue,
            });

            const event = {
                document,
                contentChanges: [{
                    range: new vscodeMock.Range(0, 14, 0, 14),
                    rangeLength: 0,
                    text: '\n        '
                }]
            };

            try {
                await handleEnterIndentationRemoval(event);

                assert.ok(deleteCalled);
                assert.strictEqual(deletedRange.start.line, 1);
                assert.strictEqual(deletedRange.start.character, 0);
                assert.strictEqual(deletedRange.end.line, 1);
                assert.strictEqual(deletedRange.end.character, 8);
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
                vscodeMock.workspace.getConfiguration = originalGetConfiguration;
            }
        });

        it('clears auto-copied indentation for every cursor or none', async () => {
            const document = fakeDoc('line 1\n    \nline 2\n\t', '/project/main.k');
            document.languageId = 'lsdyna';
            const deletedRanges = [];
            const activeEditor = {
                document,
                edit: async callback => {
                    callback({ delete: range => deletedRanges.push(range) });
                    return true;
                },
            };
            const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
            const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
            vscodeMock.window.activeTextEditor = activeEditor;
            vscodeMock.workspace.getConfiguration = () => ({
                get: (key, defaultValue) => key === 'clearAutoIndentOnEnter' ? true : defaultValue,
            });

            try {
                await handleEnterIndentationRemoval({
                    document,
                    contentChanges: [
                        {
                            range: new vscodeMock.Range(0, 6, 0, 6),
                            rangeLength: 0,
                            text: '\n    ',
                        },
                        {
                            range: new vscodeMock.Range(1, 6, 1, 6),
                            rangeLength: 0,
                            text: '\n\t',
                        },
                    ],
                });

                assert.deepEqual(
                    deletedRanges.map(range => [
                        range.start.line,
                        range.start.character,
                        range.end.line,
                        range.end.character,
                    ]),
                    [
                        [1, 0, 1, 4],
                        [3, 0, 3, 1],
                    ],
                );
            } finally {
                vscodeMock.window.activeTextEditor = originalActiveTextEditor;
                vscodeMock.workspace.getConfiguration = originalGetConfiguration;
            }
        });
    });

    describe('alignLineText', () => {
        it('preserves a physical empty line instead of creating a space wall', () => {
            const cardFields = [
                { n: 'NID', p: 0, w: 8 },
                { n: 'X', p: 8, w: 16 }
            ];
            const aligned = alignLineText('', cardFields);
            assert.equal(aligned, '');
        });

        it('preserves the physical columns and avoids shifting values leftward', () => {
            const cardFields = [
                { n: 'NID', p: 0, w: 10 },
                { n: 'X', p: 10, w: 10 }
            ];
            const rawText = '          123'; // 10 spaces followed by '123'
            const aligned = alignLineText(rawText, cardFields);
            assert.equal(aligned, '                 123'); // 10 spaces + 7 spaces + '123'
        });

        it('falls back to whitespace-splitting for unaligned lists', () => {
            const cardFields = [
                { n: 'NID', p: 0, w: 10 },
                { n: 'X', p: 10, w: 10 }
            ];
            const rawText = '12323 10'; // Space separated but not in column 10
            const aligned = alignLineText(rawText, cardFields);
            assert.equal(aligned, '     12323        10');
        });

        it('preserves the entire line when a token exceeds its field width', () => {
            const cardFields = [
                { n: 'SECID', p: 0, w: 10 },
                { n: 'MID', p: 10, w: 10 }
            ];
            const rawText = '12345678901 2';
            const result = planAlignedLine(rawText, cardFields);

            assert.equal(result.status, 'unsafe');
            assert.equal(result.reason, 'field-overflow');
            assert.equal(result.text, rawText);
            assert.equal(alignLineText(rawText, cardFields), rawText);
        });

        it('does not truncate an over-width PRMR value', () => {
            const cardFields = [
                { n: 'PRMR1', p: 0, w: 8 },
                { n: 'VALUE', p: 8, w: 8 }
            ];
            const rawText = 'Rparameter_name 2';
            const result = planAlignedLine(rawText, cardFields);

            assert.equal(result.status, 'unsafe');
            assert.equal(result.text, rawText);
        });

        it('keeps safe PRMR normalization behavior when the value fits', () => {
            const cardFields = [
                { n: 'PRMR1', p: 0, w: 8 },
                { n: 'VALUE', p: 8, w: 8 }
            ];
            const result = planAlignedLine('Rfoo 2', cardFields);

            assert.equal(result.status, 'aligned');
            assert.equal(result.text.slice(0, 8), 'R foo   ');
            assert.equal(result.text.slice(8, 16), '       2');
        });

        it('still aligns a safe $# field-header line', () => {
            const cardFields = [
                { n: 'SECID', p: 0, w: 10 },
                { n: 'MID', p: 10, w: 10 }
            ];
            const result = planAlignedLine('$# secid mid', cardFields, true);

            assert.equal(result.status, 'aligned');
            assert.equal(result.text, '$#   secid       mid');
        });

        it('keeps compact LS-DYNA exponents as single values', () => {
            const cardFields = [
                { n: 'NID', p: 0, w: 8 },
                { n: 'X', p: 8, w: 16 },
                { n: 'Y', p: 24, w: 16 },
                { n: 'Z', p: 40, w: 16 },
                { n: 'TC', p: 56, w: 8, d: 0 },
                { n: 'RC', p: 64, w: 8, d: 0 },
            ];
            const result = planAlignedLine('1 1.0-3 2.0+4 0', cardFields);

            assert.equal(result.status, 'aligned');
            assert.equal(result.text.slice(8, 24).trim(), '1.0-3');
            assert.equal(result.text.slice(24, 40).trim(), '2.0+4');
            assert.equal(result.text.slice(40, 56).trim(), '0');
        });

        it('rejects extra values instead of merging them into the last field', () => {
            const cardFields = Array.from({ length: 8 }, (_, index) => ({
                n: `F${index + 1}`,
                p: index * 10,
                w: 10,
                t: 'real',
            }));
            for (const rawText of ['1 2 3 4 5 6 7 8 9', '1,2,3,4,5,6,7,8,9']) {
                const result = planAlignedLine(rawText, cardFields);
                assert.equal(result.status, 'unsafe');
                assert.equal(result.reason, 'field-count');
                assert.equal(result.text, rawText);
            }
        });

        it('classifies comma and missing-required-field rows as user-choice cases', () => {
            const cardFields = [
                { n: 'A', p: 0, w: 10 },
                { n: 'B', p: 10, w: 10 },
                { n: 'C', p: 20, w: 10 },
            ];
            assert.equal(analyzeTabLineInterpretation('1,2,3', cardFields).status, 'ambiguous');
            assert.equal(analyzeTabLineInterpretation('1 2', cardFields).status, 'ambiguous');
            assert.equal(analyzeTabLineInterpretation('1 2 3', cardFields).status, 'repairable');
            assert.equal(analyzeTabLineInterpretation('1 2 3 4', cardFields).status, 'unsafe');
        });

        it('keeps every generated card with overlapping geometry byte-identical', async () => {
            const unsafeCards = [];
            const collect = (source, cards) => {
                for (const [index, card] of (cards || []).entries()) {
                    let previousEnd = -1;
                    const unsafe = card.some((field, fieldIndex) => {
                        const invalid = !Number.isSafeInteger(field.p) || field.p < 0 ||
                            !Number.isSafeInteger(field.w) || field.w <= 0 ||
                            (fieldIndex > 0 && field.p < previousEnd);
                        previousEnd = field.p + field.w;
                        return invalid;
                    });
                    if (unsafe) unsafeCards.push({ source: `${source}[${index}]`, card });
                }
            };

            for (const [keyword, entry] of Object.entries(fieldData)) {
                collect(`${keyword}.c`, entry.c);
                for (const [optionIndex, option] of (entry.o || []).entries()) {
                    collect(`${keyword}.o[${optionIndex}].c`, option.c);
                }
            }

            assert.ok(unsafeCards.length > 0, 'fixture must contain conditional/overlapping cards');
            const original = '         1                   2         3         4';
            for (const { source, card } of unsafeCards) {
                const tab = analyzeTabLineInterpretation(original, card);
                const format = planAlignedLine(original, card);
                assert.equal(tab.status, 'unsafe', `${source}: Tab must fail closed`);
                assert.equal(tab.reason, 'unsafe-card-geometry', `${source}: wrong Tab reason`);
                assert.equal(format.status, 'unsafe', `${source}: formatter must fail closed`);
                assert.equal(format.reason, 'unsafe-card-geometry', `${source}: wrong format reason`);
                assert.equal(format.text, original, `${source}: formatter changed source bytes`);
            }
        });
    });
};
