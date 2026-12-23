'use strict';
const { FIXTURE_DIR } = require('./extensionFixtures');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
    fakeDoc
} = require("../support/helpers");
const extensionModule = require("../../src/extension");
const {
    findIncludeFileLines,
    getFilenameFromDocument,
    getSearchPath,
    findNextKeywordInDocument,
    findPreviousKeywordInDocument,
    startLineOfCurrentKeyword,
    endLineOfCurrentKeyword,
    getFilenameFromKeyword,
    searchFileFromPaths,
    findNextKeyword,
    findPreviousKeyword,
    cacheReferenceIndexFromSnapshot,
    clearReferenceIndexCacheForTesting,
    setMainDeckContextForDocument,
    cacheEffectiveSearchPathsFromSnapshot,
    clearEffectiveSearchPathCacheForTesting
} = extensionModule._internals;

// ---------------------------------------------------------------------------
// findIncludeFileLines
// ---------------------------------------------------------------------------

describe('findIncludeFileLines', () => {
    it('finds a basic *INCLUDE', () => {
        const doc = fakeDoc('*INCLUDE\ngeometry.k\n');
        const lines = findIncludeFileLines(doc);
        assert.equal(lines.length, 1);
        assert.equal(lines[0].fileName, 'geometry.k');
    });

    it('finds multiple filenames under a single *INCLUDE block', () => {
        const doc = fakeDoc('*INCLUDE\na.key\nb.key\nc.key\n');
        const lines = findIncludeFileLines(doc);
        assert.deepEqual(lines.map(line => line.fileName), ['a.key', 'b.key', 'c.key']);
    });

    it('skips *INCLUDE_PATH entries', () => {
        const doc = fakeDoc('*INCLUDE_PATH\n/some/dir\n*INCLUDE\ngeometry.k\n');
        const lines = findIncludeFileLines(doc);
        assert.equal(lines.length, 1);
        assert.equal(lines[0].fileName, 'geometry.k');
    });

    it('skips *INCLUDE_PATH_RELATIVE entries', () => {
        const doc = fakeDoc('*INCLUDE_PATH_RELATIVE\nsubmodels\n*INCLUDE\ngeometry.k\n');
        const lines = findIncludeFileLines(doc);
        assert.equal(lines.length, 1);
    });

    it('handles multiple *INCLUDE blocks', () => {
        const doc = fakeDoc('*INCLUDE\na.k\n*INCLUDE\nb.k\n');
        const lines = findIncludeFileLines(doc);
        assert.equal(lines.length, 2);
        assert.equal(lines[0].fileName, 'a.k');
        assert.equal(lines[1].fileName, 'b.k');
    });

    it('skips commented include filename lines', () => {
        const doc = fakeDoc('*INCLUDE\n$commented.k\nreal.k\n');
        const lines = findIncludeFileLines(doc);
        assert.equal(lines.length, 1);
        assert.equal(lines[0].fileName, 'real.k');
    });

    it('skips comment lines inside include continuations', () => {
        const doc = fakeDoc('*INCLUDE\npart_a +\n$ skip me\npart_b.key\n');
        const lines = findIncludeFileLines(doc);
        assert.equal(lines.length, 1);
        assert.equal(lines[0].fileName, 'part_apart_b.key');
        assert.equal(lines[0].endLineIndex, 3);
    });

    it('finds correct line index and startChar', () => {
        const doc = fakeDoc('*KEYWORD\n*INCLUDE\n  geometry.k\n');
        const lines = findIncludeFileLines(doc);
        assert.equal(lines[0].lineIndex, 2);
        assert.equal(lines[0].startChar, 2);
    });

    it('parses includes from the real fixture file', () => {
        const fs = require('fs');
        const text = fs.readFileSync(path.join(FIXTURE_DIR, 'mainboltaexpl.k'), 'utf8');
        const doc = fakeDoc(text, path.join(FIXTURE_DIR, 'mainboltaexpl.k'));
        const lines = findIncludeFileLines(doc);
        const names = lines.map(l => l.fileName);
        assert.ok(names.includes('includes.k'));
        assert.ok(names.includes('material_props.k'));
        assert.ok(names.includes('missing_geometry.k'));
    });
});

// ---------------------------------------------------------------------------
// getSearchPath
// ---------------------------------------------------------------------------

describe('getSearchPath', () => {
    it('always includes the document directory as first path', () => {
        const doc = fakeDoc('*KEYWORD\n', '/project/main.k');
        const paths = getSearchPath(doc);
        assert.equal(paths[0], '/project');
    });

    it('appends *INCLUDE_PATH directories', () => {
        const doc = fakeDoc('*INCLUDE_PATH\n/shared/libs\n', '/project/main.k');
        const paths = getSearchPath(doc);
        assert.ok(paths.includes('/shared/libs'));
    });

    it('resolves *INCLUDE_PATH_RELATIVE against document directory', () => {
        const doc = fakeDoc('*INCLUDE_PATH_RELATIVE\nsubmodels\n', '/project/main.k');
        const paths = getSearchPath(doc);
        assert.ok(paths.some(p => p.endsWith('submodels')));
    });

    it('handles both path types together', () => {
        const doc = fakeDoc(
            '*INCLUDE_PATH\n/abs/path\n*INCLUDE_PATH_RELATIVE\nreldir\n',
            '/project/main.k'
        );
        const paths = getSearchPath(doc);
        assert.equal(paths.length, 3);
    });

    it('resolves *INCLUDE_PATH_RELATIVE correctly in real fixture', () => {
        const fs = require('fs');
        const fixturePath = path.join(FIXTURE_DIR, 'mainboltaexpl.k');
        const text = fs.readFileSync(fixturePath, 'utf8');
        const doc = fakeDoc(text, fixturePath);
        const paths = getSearchPath(doc);
        const submodels = path.join(FIXTURE_DIR, 'submodels');
        assert.ok(paths.includes(submodels), 'should include submodels/');
    });

    it('reuses one include parse for repeated lookups on the same document version', () => {
        const doc = fakeDoc('*INCLUDE_PATH\n/shared\n*INCLUDE\na.key\n', '/project/main.k');
        doc.version = 1;

        let lineAtCalls = 0;
        const originalLineAt = doc.lineAt;
        doc.lineAt = (index) => {
            lineAtCalls++;
            return originalLineAt(index);
        };

        getSearchPath(doc);
        findIncludeFileLines(doc);
        getSearchPath(doc);

        assert.equal(lineAtCalls, doc.lineCount);
    });

    it('invalidates cached include parse results when the document version changes', () => {
        const doc = fakeDoc('*INCLUDE\na.key\n', '/project/main.k');
        doc.version = 1;

        let lineAtCalls = 0;
        const originalLineAt = doc.lineAt;
        doc.lineAt = (index) => {
            lineAtCalls++;
            return originalLineAt(index);
        };

        getSearchPath(doc);
        doc.version = 2;
        findIncludeFileLines(doc);

        assert.equal(lineAtCalls, doc.lineCount * 2);
    });

    it('uses ancestor PATH from project snapshot when body has no local PATH', () => {
        clearEffectiveSearchPathCacheForTesting();
        const bodyPath = path.resolve('/job/body.k');
        const matsDir = path.resolve('/job/mats');
        const bodyDir = path.dirname(bodyPath);

        cacheEffectiveSearchPathsFromSnapshot({
            rootFile: path.resolve('/job/main.k'),
            effectiveSearchPathsByFile: new Map([
                [bodyPath, [bodyDir, matsDir]],
            ]),
        });

        try {
            const doc = fakeDoc('*INCLUDE\nsteel.k\n', bodyPath);
            const paths = getSearchPath(doc);
            assert.ok(
                paths.some(p => path.normalize(p) === path.normalize(matsDir)),
                `expected mats in search paths after snapshot cache, got ${JSON.stringify(paths)}`
            );
        } finally {
            clearEffectiveSearchPathCacheForTesting();
        }
    });

    it('uses the selected main deck for conflicting ancestor PATH context', () => {
        clearReferenceIndexCacheForTesting();
        clearEffectiveSearchPathCacheForTesting();
        const sharedFile = path.resolve('/shared/body.k');
        const rootA = path.resolve('/jobA/main.k');
        const rootB = path.resolve('/jobB/main.k');
        const matsA = path.resolve('/jobA/mats');
        const matsB = path.resolve('/jobB/mats');
        const emptyIndex = { parameterEvents: [], referenceDefinitions: { curves: [], tables: [] } };

        function cacheRoot(rootFile, matsDir) {
            const snapshot = {
                rootFile,
                files: [rootFile, sharedFile],
                graph: {
                    includeOccurrences: [{
                        occurrenceId: `${rootFile}:shared`,
                        fromFile: rootFile,
                        filePath: sharedFile,
                        fileName: path.basename(sharedFile),
                        keywordLine: 1,
                        lineIndex: 2,
                        keyword: '*INCLUDE',
                    }],
                },
                fileIndexes: new Map([
                    [rootFile, emptyIndex],
                    [sharedFile, emptyIndex],
                ]),
                effectiveSearchPathsByFile: new Map([[
                    sharedFile,
                    [path.dirname(sharedFile), matsDir],
                ]]),
            };
            cacheReferenceIndexFromSnapshot(snapshot);
            cacheEffectiveSearchPathsFromSnapshot(snapshot);
        }

        try {
            cacheRoot(rootA, matsA);
            cacheRoot(rootB, matsB);
            const doc = fakeDoc('*INCLUDE\nsteel.k\n', sharedFile);
            const ambiguousPaths = getSearchPath(doc);
            assert.ok(!ambiguousPaths.includes(matsA));
            assert.ok(!ambiguousPaths.includes(matsB));

            assert.equal(setMainDeckContextForDocument(sharedFile, rootA), true);
            const pathsA = getSearchPath(doc);
            assert.ok(pathsA.includes(matsA));
            assert.ok(!pathsA.includes(matsB));

            assert.equal(setMainDeckContextForDocument(sharedFile, rootB), true);
            const pathsB = getSearchPath(doc);
            assert.ok(pathsB.includes(matsB));
            assert.ok(!pathsB.includes(matsA));
        } finally {
            clearReferenceIndexCacheForTesting();
            clearEffectiveSearchPathCacheForTesting();
        }
    });

    it('falls back to file-local paths when no snapshot is cached', () => {
        clearEffectiveSearchPathCacheForTesting();
        const bodyPath = path.resolve('/job/body.k');
        const doc = fakeDoc('*INCLUDE\nsteel.k\n', bodyPath);
        const paths = getSearchPath(doc);
        assert.equal(paths.length, 1);
        assert.equal(path.normalize(paths[0]), path.normalize(path.dirname(bodyPath)));
    });
});

// ---------------------------------------------------------------------------
// searchFileFromPaths
// ---------------------------------------------------------------------------

describe('searchFileFromPaths', () => {
    it('resolves a file that exists', () => {
        const result = searchFileFromPaths('mainboltaexpl.k', [FIXTURE_DIR]);
        assert.equal(result, path.join(FIXTURE_DIR, 'mainboltaexpl.k'));
    });

    it('checks paths in order and returns first match', () => {
        const result = searchFileFromPaths('material_props.k', [
            FIXTURE_DIR,
            path.join(FIXTURE_DIR, 'submodels'),
        ]);
        assert.equal(result, path.join(FIXTURE_DIR, 'submodels', 'material_props.k'));
    });

    it('throws when file is not found in any path', () => {
        assert.throws(
            () => searchFileFromPaths('missing_geometry.k', [FIXTURE_DIR]),
            /not found/
        );
    });

    it('resolves material_props.k via INCLUDE_PATH_RELATIVE in real fixture', () => {
        const fs = require('fs');
        const fixturePath = path.join(FIXTURE_DIR, 'mainboltaexpl.k');
        const text = fs.readFileSync(fixturePath, 'utf8');
        const doc = fakeDoc(text, fixturePath);
        const paths = getSearchPath(doc);
        const result = searchFileFromPaths('material_props.k', paths);
        assert.ok(result.endsWith('material_props.k'));
    });

    it('resolves prescribed_motion.k via ../  from submodels/loading/', () => {
        const loadingDir = path.join(FIXTURE_DIR, 'submodels', 'loading');
        const result = searchFileFromPaths('../material_props.k', [loadingDir]);
        assert.ok(result.endsWith('material_props.k'));
    });
});

// ---------------------------------------------------------------------------
// Keyword navigation
// ---------------------------------------------------------------------------

describe('findNextKeyword', () => {
    it('ignores indented keyword lookalikes in COMMENT, including filename lookup', () => {
        const lines = ['*COMMENT', ' *INCLUDE', 'fake.k', ' *END', '*NODE', '1'];
        assert.equal(findNextKeyword(lines, 0), 4);
        assert.equal(findPreviousKeyword(lines, 4), 0);
        assert.equal(startLineOfCurrentKeyword(lines, 2), 0);
        assert.equal(endLineOfCurrentKeyword(lines, 0), 3);
        assert.throws(() => getFilenameFromKeyword(lines, 2));
    });
    it('finds indented mixed-case keyword lines', () => {
        assert.equal(findNextKeyword(['*A', 'data', ' \t*b'], 0), 2);
    });

    it('finds the next * line', () => {
        assert.equal(findNextKeyword(['*A', 'data', '*B', 'data'], 0), 2);
    });

    it('throws when no next keyword exists', () => {
        assert.throws(() => findNextKeyword(['*A', 'data'], 0));
    });

    it('skips over data lines', () => {
        assert.equal(findNextKeyword(['*A', 'x', 'y', 'z', '*B'], 0), 4);
    });
});

describe('findPreviousKeyword', () => {
    it('finds indented mixed-case keyword lines', () => {
        assert.equal(findPreviousKeyword([' \t*a', 'data', '*B'], 2), 0);
    });

    it('finds the previous * line', () => {
        assert.equal(findPreviousKeyword(['*A', 'data', '*B', 'data'], 3), 2);
    });

    it('throws when no previous keyword exists', () => {
        assert.throws(() => findPreviousKeyword(['data', 'data'], 1));
    });
});

describe('startLineOfCurrentKeyword', () => {
    it('finds an indented mixed-case enclosing keyword', () => {
        assert.equal(startLineOfCurrentKeyword([' \t*node', 'data'], 1), 0);
    });

    it('returns own line when on a keyword', () => {
        assert.equal(startLineOfCurrentKeyword(['*A', 'data'], 0), 0);
    });

    it('searches backwards to find enclosing keyword', () => {
        assert.equal(startLineOfCurrentKeyword(['*A', 'data', 'more'], 2), 0);
    });

    it('throws when not under any keyword', () => {
        assert.throws(() => startLineOfCurrentKeyword(['data', 'data'], 1));
    });
});

describe('endLineOfCurrentKeyword', () => {
    it('ends before an indented mixed-case keyword', () => {
        assert.equal(endLineOfCurrentKeyword(['*A', 'data', ' \t*node'], 0), 1);
    });

    it('ends one line before the next keyword', () => {
        assert.equal(endLineOfCurrentKeyword(['*A', 'data', '*B'], 0), 1);
    });

    it('returns last line when no next keyword', () => {
        assert.equal(endLineOfCurrentKeyword(['*A', 'data', 'more'], 0), 2);
    });
});

// ---------------------------------------------------------------------------
// getFilenameFromKeyword
// ---------------------------------------------------------------------------

describe('getFilenameFromKeyword', () => {
    it('extracts filenames from indented mixed-case include keywords', () => {
        assert.equal(getFilenameFromKeyword([' \t*Include', 'geometry.k'], 1), 'geometry.k');
    });

    it('extracts filename from *INCLUDE', () => {
        const lines = ['*INCLUDE', 'geometry.k'];
        assert.equal(getFilenameFromKeyword(lines, 1), 'geometry.k');
    });

    it('combines continued filenames inside *INCLUDE blocks', () => {
        const lines = ['*INCLUDE', 'part_a +', 'part_b.key'];
        assert.equal(getFilenameFromKeyword(lines, 1), 'part_apart_b.key');
    });

    it('returns the selected filename inside a multi-file *INCLUDE block', () => {
        const lines = ['*INCLUDE', 'a.key', 'b.key', 'c.key'];
        assert.equal(getFilenameFromKeyword(lines, 2), 'b.key');
    });

    it('throws on *INCLUDE_PATH (no filename card)', () => {
        const lines = ['*INCLUDE_PATH', '/some/path'];
        assert.throws(() => getFilenameFromKeyword(lines, 1));
    });

    it('throws when not on an include keyword', () => {
        const lines = ['*CONTROL_TERMINATION', '  5.0'];
        assert.throws(() => getFilenameFromKeyword(lines, 1));
    });

    it('skips comment lines before filename', () => {
        const lines = ['*INCLUDE', '$ a comment', 'real.k'];
        assert.equal(getFilenameFromKeyword(lines, 0), 'real.k');
    });
});

// ---------------------------------------------------------------------------
// document-based keyword helpers
// ---------------------------------------------------------------------------

describe('document-based keyword helpers', () => {
    it('extracts include filenames without reading the whole document text', () => {
        const doc = fakeDoc('*INCLUDE\na.key\nb.key\n');
        doc.getText = () => { throw new Error('getText should not be used'); };

        assert.equal(getFilenameFromDocument(doc, 2), 'b.key');
    });

    it('navigates between keyword lines without reading the whole document text', () => {
        const doc = fakeDoc('*A\ndata\n*B\nmore\n*C\n');
        doc.getText = () => { throw new Error('getText should not be used'); };

        assert.equal(findNextKeywordInDocument(doc, 0), 2);
        assert.equal(findPreviousKeywordInDocument(doc, 4), 2);
    });
});
