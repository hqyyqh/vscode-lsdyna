'use strict';
const assert = require('assert');
const path = require('path');
const {
    fakeDoc,
    vscodeMock
} = require("../support/helpers");
const extensionModule = require("../../src/extension");
const {
    fieldReferenceAtPosition,
    resolveFieldReferenceNavigation,
    resolveRegistryReferenceNetwork,
    getCardFieldsForLine
} = extensionModule._internals;
const {
    LsdynaDefinitionProvider,
    LsdynaReferenceProvider,
    cacheReferenceIndexFromSnapshot,
    clearReferenceIndexCacheForTesting,
    setFileIndexForTesting
} = extensionModule._internals;

describe('LsdynaDefinitionProvider field references', () => {
    beforeEach(() => require('../../out/extension')._internals.setReferenceQueryClientForTesting(null));
    const touchedFileIndexes = new Set();

    function materialReferenceDocument(filePath, value = '1001') {
        const doc = fakeDoc([
            '*MAT_PIECEWISE_LINEAR_PLASTICITY',
            '         1       7.8     210.0       0.3     400.0       0.0',
            [0, 0, value, 0, 0].map(item => String(item).padStart(10)).join(''),
        ].join('\n'), filePath);
        doc.languageId = 'lsdyna';
        return doc;
    }

    function adaptiveBoxDocument(filePath, value) {
        const doc = fakeDoc([
            '*DEFINE_BOX_ADAPTIVE',
            [1, 0, 0, 0, 0, 0, 0].map(item => String(item).padStart(10)).join(''),
            [0, 1, value, 0, 0, 0, 0].map(item => String(item).padStart(10)).join(''),
        ].join('\n'), filePath);
        doc.languageId = 'lsdyna';
        return doc;
    }

    function constrainedPartReferenceDocument(filePath, value = 42) {
        const doc = fakeDoc([
            '*CONSTRAINED_NODAL_RIGID_BODY',
            [value, 0, 0, 0, 0, 0, 0].map(item => String(item).padStart(10)).join(''),
        ].join('\n'), filePath);
        doc.languageId = 'lsdyna';
        return doc;
    }

    function loadBodyCurveReferenceDocument(filePath, value = 1000001) {
        const doc = fakeDoc([
            '*LOAD_BODY_Z',
            [value, 9806, 0, 0, 0, 0, 0].map(item => String(item).padStart(10)).join(''),
            '*DEFINE_CURVE',
            [value, 0, 1, 1, 0, 0, 0].map(item => String(item).padStart(10)).join(''),
        ].join('\n'), filePath);
        doc.languageId = 'lsdyna';
        return doc;
    }

    function loadBodyPartsSetPartDocument(filePath, value = 1000001) {
        const doc = fakeDoc([
            '*LOAD_BODY_PARTS',
            [value, 1, 0].map(item => String(item).padStart(10)).join(''),
            '*SET_PART',
            String(value).padStart(10),
        ].join('\n'), filePath);
        doc.languageId = 'lsdyna';
        return doc;
    }

    function partAdpoptReferenceDocument(filePath, value = -17) {
        const doc = fakeDoc([
            '*PART',
            'Registry signed reference fixture',
            [1, 0, 0, 0, 0, 0, value, 0].map(item => String(item).padStart(10)).join(''),
        ].join('\n'), filePath);
        doc.languageId = 'lsdyna';
        return doc;
    }

    function partDefinition(filePath, id = 42, line = 2) {
        const raw = String(id);
        return {
            kind: 'generic',
            id,
            idRaw: raw,
            keyword: '*PART',
            targetKeyword: 'PART',
            targetKind: 'part',
            ruleId: 'rule:da4aa6b06d895cb13ae9120b',
            evidenceIds: ['evidence:c05c75b0b88afcbdc9057f5d'],
            filePath,
            startLine: Math.max(0, line - 2),
            endLine: line,
            idLine: line,
            idStartChar: 10 - raw.length,
            idEndChar: 10,
        };
    }

    function emptyDefinitions() {
        return { curves: [], tables: [], genericDefinitions: [] };
    }

    function curveDefinition(filePath, id = 1001, line = 2) {
        const raw = String(id);
        return {
            kind: 'curve',
            id,
            idRaw: raw,
            keyword: '*DEFINE_CURVE',
            filePath,
            startLine: Math.max(0, line - 1),
            endLine: line + 2,
            idLine: line,
            idStartChar: 10 - raw.length,
            idEndChar: 10,
            points: [],
        };
    }

    function setPartDefinition(filePath, id = 1000001, line = 3) {
        const raw = String(id);
        return {
            kind: 'generic',
            id,
            idRaw: raw,
            keyword: '*SET_PART',
            targetKeyword: 'SET_PART',
            targetKind: 'part-set',
            ruleId: 'rule:94d1738d89bdf682dd5fc3bb',
            evidenceIds: ['evidence:a347e4e065b89b286fac2b17'],
            filePath,
            startLine: line - 1,
            endLine: line,
            idLine: line,
            idStartChar: 10 - raw.length,
            idEndChar: 10,
        };
    }

    function rememberFileIndex(filePath, fileIndex) {
        touchedFileIndexes.add(filePath);
        setFileIndexForTesting(filePath, fileIndex);
    }

    afterEach(() => {
        clearReferenceIndexCacheForTesting();
        for (const filePath of touchedFileIndexes) setFileIndexForTesting(filePath, null);
        touchedFileIndexes.clear();
    });

    it('uses the Registry-authorized relation as the primary native F12 scope', async () => {
        const rootFile = path.resolve('definition-navigation', 'registry-main.k');
        const partFile = path.resolve('definition-navigation', 'registry-parts.k');
        const doc = constrainedPartReferenceDocument(rootFile);
        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile, partFile],
            graph: {
                includeOccurrences: [{
                    occurrenceId: 'root:parts',
                    fromFile: rootFile,
                    filePath: partFile,
                    fileName: path.basename(partFile),
                    lineIndex: 2,
                    keyword: '*INCLUDE',
                }],
            },
            fileIndexes: new Map([
                [rootFile, { parameterEvents: [], referenceDefinitions: emptyDefinitions() }],
                [partFile, {
                    parameterEvents: [],
                    referenceDefinitions: {
                        curves: [], tables: [], genericDefinitions: [partDefinition(partFile)],
                    },
                }],
            ]),
        });

        const navigation = await resolveFieldReferenceNavigation(
            doc,
            new vscodeMock.Position(1, 2),
            null,
            { semanticScope: 'registry-approved' },
        );
        const definition = await new LsdynaDefinitionProvider().provideDefinition(
            doc,
            new vscodeMock.Position(1, 2),
        );

        assert.equal(navigation.authorityScope, 'definition-registry');
        assert.equal(navigation.source.referenceInfo.definitionRegistry.f12Authorized, true);
        assert.equal(
            navigation.source.referenceInfo.definitionRegistry.authoringRelationId,
            'authoring-relation:4634a76c9a6a04205a6ff1e7',
        );
        assert.equal(navigation.state, 'resolved');
        assert.equal(definition.uri.fsPath, partFile);
        assert.equal(definition.range.start.line, 2);
    });

    it('uses a verified native node target despite an ambiguous manual projection without inventing a definition', async () => {
        const filePath = path.resolve('definition-navigation', 'ambiguous-change-boundary.k');
        const doc = fakeDoc([
            '*CHANGE_BOUNDARY_CONDITION',
            [42, 0, 0, 0, 0, 0, 0, 0].map(value => String(value).padStart(10)).join(''),
        ].join('\n'), filePath);
        doc.languageId = 'lsdyna';

        const source = fieldReferenceAtPosition(
            doc,
            new vscodeMock.Position(1, 5),
            { semanticScope: 'registry-approved' },
        );
        assert.equal(source.authorityScope, "keyword-catalog");
        assert.equal(source.referenceValue.id, 42);
        assert.deepEqual(source.referenceValue.targetKinds, ['node']);
        assert.deepEqual(source.referenceValue.targetDefinitions, ['NODE']);
        const navigation = await resolveFieldReferenceNavigation(
            doc,
            new vscodeMock.Position(1, 5),
            null,
            { semanticScope: 'registry-approved' },
        );
        assert.equal(navigation.state, 'unindexed');
        assert.deepEqual(navigation.candidates, []);
        assert.equal(await new LsdynaDefinitionProvider().provideDefinition(
            doc,
            new vscodeMock.Position(1, 5),
        ), null);
    });

    it('navigates LOAD_BODY_Z/LCID to DEFINE_CURVE and back through family provenance', async () => {
        const filePath = path.resolve('definition-navigation', 'registry-load-body-curve.k');
        const doc = loadBodyCurveReferenceDocument(filePath);
        const source = fieldReferenceAtPosition(
            doc,
            new vscodeMock.Position(1, 5),
            { semanticScope: 'registry-approved' },
        );
        const referenceOccurrence = {
            filePath,
            keyword: '*LOAD_BODY_Z',
            cardIndex: 1,
            fieldName: 'LCID',
            lineIndex: 1,
            startCharacter: 3,
            endCharacter: 10,
            rawValue: '1000001',
            authoringRelationId: source.referenceInfo.definitionRegistry.authoringRelationId,
            coordinateId: source.referenceInfo.definitionRegistry.coordinateId,
            sourceRuleId: source.referenceInfo.ruleId,
            referenceValue: source.referenceValue,
            targetKinds: source.referenceValue.targetKinds,
            targetDefinitions: source.referenceValue.targetDefinitions,
        };
        cacheReferenceIndexFromSnapshot({
            rootFile: filePath,
            files: [filePath],
            graph: { includeOccurrences: [] },
            fileIndexes: new Map([[filePath, {
                parameterEvents: [],
                referenceDefinitions: {
                    curves: [curveDefinition(filePath, 1000001, 3)],
                    tables: [],
                    genericDefinitions: [],
                },
                registryReferences: {
                    complete: true,
                    reasons: [],
                    referenceOccurrences: [referenceOccurrence],
                    valueDomainOccurrences: [],
                },
            }]]),
        });

        const navigation = await resolveFieldReferenceNavigation(
            doc,
            new vscodeMock.Position(1, 5),
            null,
            { semanticScope: 'registry-approved' },
        );
        const definition = await new LsdynaDefinitionProvider().provideDefinition(
            doc,
            new vscodeMock.Position(1, 5),
        );
        const references = await new LsdynaReferenceProvider().provideReferences(
            doc,
            new vscodeMock.Position(3, 5),
            { includeDeclaration: true },
        );

        assert.equal(navigation.authorityScope, "keyword-catalog");
        assert.equal(navigation.source.referenceValue.id, 1000001);
        assert.equal(navigation.source.referenceInfo.source, "keyword-catalog");
        assert.deepEqual(navigation.source.referenceValue.targetKinds, ['curve']);
        assert.ok(navigation.source.referenceValue.targetDefinitions.includes('DEFINE_CURVE'));
        assert.ok(navigation.source.referenceValue.targetDefinitions.every(name => /^DEFINE_CURVE(?:_|$)/.test(name)));
        assert.equal(definition.range.start.line, 3);
        assert.deepEqual(references.map(location => location.range.start.line).sort((a, b) => a - b), [1, 3]);
    });

    it('finds LOAD_BODY_Z references from DEFINE_CURVE in an unscanned single document', async () => {
        const filePath = path.resolve('definition-navigation', 'registry-load-body-local.k');
        const doc = loadBodyCurveReferenceDocument(filePath);
        const originalDocuments = vscodeMock.workspace.textDocuments;
        vscodeMock.workspace.textDocuments = [doc];
        try {
            const network = await resolveRegistryReferenceNetwork(
                doc,
                new vscodeMock.Position(3, 5),
                { includeDeclaration: false },
            );
            const references = await new LsdynaReferenceProvider().provideReferences(
                doc,
                new vscodeMock.Position(3, 5),
                { includeDeclaration: false },
            );

            assert.equal(network.state, 'complete', JSON.stringify(network.reasons));
            assert.equal(network.referenceIndexState.projectScoped, false);
            assert.equal(network.referenceIndexState.singleDocumentScoped, true);
            assert.deepEqual(network.locations.map(location => location.line), [1]);
            assert.deepEqual(references.map(location => location.range.start.line), [1]);
        } finally {
            vscodeMock.workspace.textDocuments = originalDocuments;
        }
    });

    it('uses current-document references without scanning when an unscanned document has Include cards', async () => {
        const filePath = path.resolve('definition-navigation', 'registry-load-body-local-include.k');
        const doc = fakeDoc([
            loadBodyCurveReferenceDocument(filePath).getText(),
            '*INCLUDE',
            'other-curves.k',
        ].join('\n'), filePath);
        doc.languageId = 'lsdyna';
        doc.isDirty = false;
        let loads = 0;
        const network = await resolveRegistryReferenceNetwork(
            doc,
            new vscodeMock.Position(3, 5),
            { includeDeclaration: false },
            null,
            { loadProjectSnapshot: async () => { loads += 1; } },
        );

        assert.equal(loads, 0);
        assert.equal(network.state, 'complete', JSON.stringify(network.reasons));
        assert.equal(network.referenceIndexState.projectScoped, false);
        assert.equal(network.referenceIndexState.singleDocumentScoped, true);
        assert.deepEqual(network.locations.map(location => location.line), [1]);
    });

    it('uses every reference in an already-scanned Include closure', async () => {
        const filePath = path.resolve('definition-navigation', 'registry-load-body-root.k');
        const includePath = path.resolve('definition-navigation', 'other-loads.k');
        const doc = fakeDoc([
            loadBodyCurveReferenceDocument(filePath).getText(),
            '*INCLUDE',
            'other-curves.k',
        ].join('\n'), filePath);
        doc.languageId = 'lsdyna';
        doc.isDirty = false;
        const source = fieldReferenceAtPosition(
            doc,
            new vscodeMock.Position(1, 5),
            { semanticScope: 'registry-approved' },
        );
        const occurrence = {
            filePath,
            keyword: '*LOAD_BODY_Z',
            cardIndex: 1,
            fieldName: 'LCID',
            lineIndex: 1,
            startCharacter: 3,
            endCharacter: 10,
            rawValue: '1000001',
            authoringRelationId: source.referenceInfo.definitionRegistry.authoringRelationId,
            coordinateId: source.referenceInfo.definitionRegistry.coordinateId,
            sourceRuleId: source.referenceInfo.ruleId,
            referenceValue: source.referenceValue,
            targetKinds: source.referenceValue.targetKinds,
            targetDefinitions: source.referenceValue.targetDefinitions,
        };
        cacheReferenceIndexFromSnapshot({
            rootFile: filePath,
            files: [filePath, includePath],
            graph: {
                includeOccurrences: [{
                    occurrenceId: 'root:other-loads',
                    fromFile: filePath,
                    filePath: includePath,
                    fileName: path.basename(includePath),
                    lineIndex: 6,
                    keyword: '*INCLUDE',
                }],
                includeOccurrencesComplete: true,
            },
            fileIndexes: new Map([
                [filePath, {
                    parameterEvents: [],
                    referenceDefinitions: {
                        curves: [curveDefinition(filePath, 1000001, 3)],
                        tables: [],
                        genericDefinitions: [],
                    },
                    registryReferences: {
                        complete: true,
                        reasons: [],
                        referenceOccurrences: [occurrence],
                        valueDomainOccurrences: [],
                    },
                }],
                [includePath, {
                    parameterEvents: [],
                    referenceDefinitions: emptyDefinitions(),
                    registryReferences: {
                        complete: true,
                        reasons: [],
                        referenceOccurrences: [{ ...occurrence, filePath: includePath, lineIndex: 8 }],
                        valueDomainOccurrences: [],
                    },
                }],
            ]),
        });
        const network = await resolveRegistryReferenceNetwork(
            doc,
            new vscodeMock.Position(3, 5),
            { includeDeclaration: false },
        );

        assert.equal(network.state, 'complete', JSON.stringify(network.reasons));
        assert.equal(network.referenceIndexState.projectScoped, true);
        assert.deepEqual(
            network.locations.map(location => [location.filePath, location.line]),
            [[includePath, 8], [filePath, 1]],
        );
    });

    it('navigates LOAD_BODY_PARTS/PSID to corrected SET_PART/SID and back', async () => {
        const filePath = path.resolve('definition-navigation', 'registry-load-body-parts-set-part.k');
        const doc = loadBodyPartsSetPartDocument(filePath);
        const source = fieldReferenceAtPosition(
            doc,
            new vscodeMock.Position(1, 5),
            { semanticScope: 'registry-approved' },
        );
        assert.ok(source);
        const referenceOccurrence = {
            filePath,
            keyword: '*LOAD_BODY_PARTS',
            cardIndex: 1,
            fieldName: 'PSID',
            lineIndex: 1,
            startCharacter: 3,
            endCharacter: 10,
            rawValue: '1000001',
            authoringRelationId: source.referenceInfo.definitionRegistry.authoringRelationId,
            coordinateId: source.referenceInfo.definitionRegistry.coordinateId,
            sourceRuleId: source.referenceInfo.ruleId,
            referenceValue: source.referenceValue,
            targetKinds: source.referenceValue.targetKinds,
            targetDefinitions: source.referenceValue.targetDefinitions,
        };
        cacheReferenceIndexFromSnapshot({
            rootFile: filePath,
            files: [filePath],
            graph: { includeOccurrences: [] },
            fileIndexes: new Map([[filePath, {
                parameterEvents: [],
                referenceDefinitions: {
                    curves: [], tables: [],
                    genericDefinitions: [setPartDefinition(filePath)],
                },
                registryReferences: {
                    complete: true,
                    reasons: [],
                    referenceOccurrences: [referenceOccurrence],
                    valueDomainOccurrences: [],
                },
            }]]),
        });

        const navigation = await resolveFieldReferenceNavigation(
            doc,
            new vscodeMock.Position(1, 5),
            null,
            { semanticScope: 'registry-approved' },
        );
        const definition = await new LsdynaDefinitionProvider().provideDefinition(
            doc,
            new vscodeMock.Position(1, 5),
        );
        const references = await new LsdynaReferenceProvider().provideReferences(
            doc,
            new vscodeMock.Position(3, 5),
            { includeDeclaration: true },
        );

        assert.equal(navigation.authorityScope, "keyword-catalog");
        assert.equal(navigation.source.referenceValue.id, 1000001);
        assert.deepEqual(navigation.source.referenceValue.targetKinds, ['part-set']);
        assert.ok(navigation.source.referenceValue.targetDefinitions.includes('SET_PART'));
        assert.ok(navigation.source.referenceValue.targetDefinitions.includes('SET_PART_LIST'));
        assert.ok(navigation.source.referenceValue.targetDefinitions.every(name => /^SET_PART(?:_|$)/.test(name)));
        assert.equal(definition.range.start.line, 3);
        assert.deepEqual(references.map(location => location.range.start.line).sort((a, b) => a - b),
            [1, 3]);
    });

    it('uses the native target for a covered field while preserving incomplete-index state', async () => {
        const filePath = path.resolve('definition-navigation', 'manual-runtime-scope.k');
        const doc = materialReferenceDocument(filePath);
        rememberFileIndex(filePath, {
            referenceDefinitions: {
                curves: [curveDefinition(filePath, 1001, 9)],
                tables: [],
                genericDefinitions: [],
            },
        });

        const source = fieldReferenceAtPosition(
            doc,
            new vscodeMock.Position(2, 24),
            { semanticScope: 'registry-approved' },
        );
        assert.equal(source.authorityScope, "keyword-catalog");
        assert.equal(source.referenceValue.id, 1001);
        const navigation = await resolveFieldReferenceNavigation(
            doc,
            new vscodeMock.Position(2, 24),
        );
        assert.equal(navigation.authorityScope, "keyword-catalog");
        assert.equal(navigation.state, 'unindexed');
        assert.equal(navigation.candidates.length, 1);
    });

    it('preserves the native signed predicate and abs transform for F12', async () => {
        const filePath = path.resolve('definition-navigation', 'registry-signed-part.k');
        const doc = partAdpoptReferenceDocument(filePath);
        rememberFileIndex(filePath, {
            referenceDefinitions: {
                curves: [curveDefinition(filePath, 17, 9)],
                tables: [],
                genericDefinitions: [],
            },
        });

        const navigation = await resolveFieldReferenceNavigation(
            doc,
            new vscodeMock.Position(2, 65),
            null,
            { semanticScope: 'registry-approved' },
        );
        assert.equal(navigation.authorityScope, "keyword-catalog");
        assert.equal(navigation.source.referenceValue.id, 17);
        assert.equal(navigation.source.referenceValue.idTransform, 'abs');
        assert.equal(navigation.source.referenceValue.isSignedSwitch, true);
        assert.deepEqual(navigation.source.referenceValue.targetKinds, ['curve']);
        assert.equal(navigation.candidates[0].line, 9);

        const nonReference = partAdpoptReferenceDocument(filePath, 2);
        assert.equal(fieldReferenceAtPosition(
            nonReference,
            new vscodeMock.Position(2, 65),
            { semanticScope: 'registry-approved' },
        ), null);
    });

    it('rejects blank, $/$# comments, and COMMENT opaque bodies before Registry lookup', async () => {
        const filePath = path.resolve('definition-navigation', 'registry-comment-boundaries.k');
        const comments = fakeDoc([
            '*CONSTRAINED_NODAL_RIGID_BODY',
            '',
            '$        42',
            '   $     42',
            '$#      PID       CID      NSID     PNODE      IPRT    DRFLAG    RRFLAG',
            '*COMMENT *CONSTRAINED_NODAL_RIGID_BODY',
            [42, 0, 0, 0, 0, 0, 0].map(item => String(item).padStart(10)).join(''),
            '*END',
        ].join('\n'), filePath);
        comments.languageId = 'lsdyna';

        for (const line of [1, 2, 3, 4, 6]) {
            const position = new vscodeMock.Position(line, Math.min(2, comments.lineAt(line).text.length));
            assert.equal(fieldReferenceAtPosition(
                comments,
                position,
                { semanticScope: 'registry-approved' },
            ), null);
            assert.equal(await resolveFieldReferenceNavigation(
                comments,
                position,
                null,
                { semanticScope: 'registry-approved' },
            ), null);
            assert.deepEqual(await new LsdynaReferenceProvider().provideReferences(
                comments,
                position,
                { includeDeclaration: true },
            ), []);
        }
        assert.equal(await new LsdynaDefinitionProvider().provideDefinition(
            comments,
            new vscodeMock.Position(6, 2),
        ), null);
    });

    it('keeps a current-file candidate navigable while reporting project coverage as unindexed', async () => {
        const filePath = path.resolve('definition-navigation', 'local.k');
        const doc = materialReferenceDocument(filePath);
        rememberFileIndex(filePath, {
            filePath,
            referenceDefinitions: {
                curves: [curveDefinition(filePath, 1001, 9)],
                tables: [],
                genericDefinitions: [],
            },
        });

        const navigation = await resolveFieldReferenceNavigation(
            doc,
            new vscodeMock.Position(2, 24),
        );
        const definition = await new LsdynaDefinitionProvider().provideDefinition(
            doc,
            new vscodeMock.Position(2, 24),
        );

        assert.equal(navigation.state, 'unindexed');
        assert.equal(navigation.candidateCertainty, 'known-candidate');
        assert.equal(navigation.candidates.length, 1);
        assert.equal(definition.uri.fsPath, filePath);
        assert.equal(definition.range.start.line, 9);
        assert.equal(definition.range.start.character, 6);
        assert.equal(definition.range.end.character, 10);
    });

    it('resolves an exact field reference across the selected Include closure', async () => {
        const rootFile = path.resolve('definition-navigation', 'main.k');
        const childFile = path.resolve('definition-navigation', 'curves.k');
        const doc = materialReferenceDocument(rootFile);
        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile, childFile],
            graph: {
                includeOccurrences: [{
                    occurrenceId: 'root:curves',
                    fromFile: rootFile,
                    filePath: childFile,
                    fileName: 'curves.k',
                    lineIndex: 4,
                    keyword: '*INCLUDE',
                }],
            },
            fileIndexes: new Map([
                [rootFile, { parameterEvents: [], referenceDefinitions: emptyDefinitions() }],
                [childFile, {
                    parameterEvents: [],
                    referenceDefinitions: {
                        curves: [curveDefinition(childFile, 1001, 12)],
                        tables: [],
                        genericDefinitions: [],
                    },
                }],
            ]),
        });

        const navigation = await resolveFieldReferenceNavigation(
            doc,
            new vscodeMock.Position(2, 24),
        );
        const definition = await new LsdynaDefinitionProvider().provideDefinition(
            doc,
            new vscodeMock.Position(2, 24),
        );

        assert.equal(navigation.state, 'resolved');
        assert.equal(navigation.referenceIndexState.projectScoped, true);
        assert.equal(definition.uri.fsPath, childFile);
        assert.equal(definition.range.start.line, 12);
    });

    it('opens the ranked provisional primary while hover retains physical alternatives', async () => {
        const rootFile = path.resolve('definition-navigation', 'peek-main.k');
        const firstFile = path.resolve('definition-navigation', 'first-curves.k');
        const secondFile = path.resolve('definition-navigation', 'second-curves.k');
        const doc = materialReferenceDocument(rootFile);
        const sharedDefinition = curveDefinition(firstFile, 1001, 5);
        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile, firstFile, secondFile],
            graph: {
                includeOccurrences: [
                    {
                        occurrenceId: 'root:first-a',
                        fromFile: rootFile,
                        filePath: firstFile,
                        fileName: path.basename(firstFile),
                        lineIndex: 1,
                        keyword: '*INCLUDE',
                    },
                    {
                        occurrenceId: 'root:first-b',
                        fromFile: rootFile,
                        filePath: firstFile,
                        fileName: path.basename(firstFile),
                        lineIndex: 2,
                        keyword: '*INCLUDE',
                    },
                    {
                        occurrenceId: 'root:second',
                        fromFile: rootFile,
                        filePath: secondFile,
                        fileName: path.basename(secondFile),
                        lineIndex: 3,
                        keyword: '*INCLUDE',
                    },
                ],
            },
            fileIndexes: new Map([
                [rootFile, { parameterEvents: [], referenceDefinitions: emptyDefinitions() }],
                [firstFile, {
                    parameterEvents: [],
                    referenceDefinitions: {
                        curves: [sharedDefinition], tables: [], genericDefinitions: [],
                    },
                }],
                [secondFile, {
                    parameterEvents: [],
                    referenceDefinitions: {
                        curves: [curveDefinition(secondFile, 1001, 8)],
                        tables: [],
                        genericDefinitions: [],
                    },
                }],
            ]),
        });

        const navigation = await resolveFieldReferenceNavigation(
            doc,
            new vscodeMock.Position(2, 24),
        );
        const definitions = await new LsdynaDefinitionProvider().provideDefinition(
            doc,
            new vscodeMock.Position(2, 24),
        );

        assert.equal(navigation.state, 'ambiguous');
        assert.equal(navigation.analysis.definitions.length, 3);
        assert.equal(navigation.candidates.length, 2);
        assert.equal(navigation.provisional, true);
        assert.equal(navigation.provisionalPrimary.filePath, firstFile);
        assert.equal(navigation.provisionalAlternatives.length, 1);
        assert.equal(definitions.uri.fsPath, firstFile);
    });

    it('reports missing only for a complete closure and otherwise remains unindexed', async () => {
        const rootFile = path.resolve('definition-navigation', 'missing-main.k');
        const doc = materialReferenceDocument(rootFile, '9999');
        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile],
            graph: { includeOccurrences: [] },
            fileIndexes: new Map([[
                rootFile,
                { parameterEvents: [], referenceDefinitions: emptyDefinitions() },
            ]]),
        });

        const complete = await resolveFieldReferenceNavigation(
            doc,
            new vscodeMock.Position(2, 24),
        );
        assert.equal(complete.state, 'missing');
        assert.equal(complete.candidates.length, 0);

        clearReferenceIndexCacheForTesting();
        const localOnly = await resolveFieldReferenceNavigation(
            doc,
            new vscodeMock.Position(2, 24),
        );
        assert.equal(localOnly.state, 'unindexed');
        assert.ok(localOnly.reasons.includes('project-scan-unavailable'));

        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile],
            graph: {
                includeOccurrences: [{
                    occurrenceId: 'root:missing-curves',
                    fromFile: rootFile,
                    filePath: path.resolve('definition-navigation', 'outside-index.k'),
                    fileName: 'outside-index.k',
                    lineIndex: 3,
                    keyword: '*INCLUDE',
                    missing: true,
                }],
            },
            fileIndexes: new Map([[
                rootFile,
                { parameterEvents: [], referenceDefinitions: emptyDefinitions() },
            ]]),
        });
        const outsideClosure = await resolveFieldReferenceNavigation(
            doc,
            new vscodeMock.Position(2, 24),
        );
        assert.equal(outsideClosure.state, 'out-of-closure');
        assert.ok(outsideClosure.reasons.includes('missing-include'));
    });

    it('does not borrow either project when a shared file has ambiguous main-deck context', async () => {
        const rootA = path.resolve('definition-navigation', 'root-a.k');
        const rootB = path.resolve('definition-navigation', 'root-b.k');
        const sharedFile = path.resolve('definition-navigation', 'shared-material.k');
        const curveA = path.resolve('definition-navigation', 'curve-a.k');
        const curveB = path.resolve('definition-navigation', 'curve-b.k');
        const doc = materialReferenceDocument(sharedFile);

        for (const [rootFile, curveFile] of [[rootA, curveA], [rootB, curveB]]) {
            cacheReferenceIndexFromSnapshot({
                rootFile,
                files: [rootFile, sharedFile, curveFile],
                graph: {
                    includeOccurrences: [
                        {
                            occurrenceId: `${rootFile}:shared`,
                            fromFile: rootFile,
                            filePath: sharedFile,
                            fileName: path.basename(sharedFile),
                            lineIndex: 1,
                            keyword: '*INCLUDE',
                        },
                        {
                            occurrenceId: `${rootFile}:curve`,
                            fromFile: rootFile,
                            filePath: curveFile,
                            fileName: path.basename(curveFile),
                            lineIndex: 2,
                            keyword: '*INCLUDE',
                        },
                    ],
                },
                fileIndexes: new Map([
                    [rootFile, { parameterEvents: [], referenceDefinitions: emptyDefinitions() }],
                    [sharedFile, { parameterEvents: [], referenceDefinitions: emptyDefinitions() }],
                    [curveFile, {
                        parameterEvents: [],
                        referenceDefinitions: {
                            curves: [curveDefinition(curveFile)],
                            tables: [],
                            genericDefinitions: [],
                        },
                    }],
                ]),
            });
        }

        const navigation = await resolveFieldReferenceNavigation(
            doc,
            new vscodeMock.Position(2, 24),
        );
        const definition = await new LsdynaDefinitionProvider().provideDefinition(
            doc,
            new vscodeMock.Position(2, 24),
        );

        assert.equal(navigation.state, 'ambiguous');
        assert.ok(navigation.reasons.includes('project-root-ambiguous'));
        assert.equal(navigation.candidates.length, 0);
        assert.equal(definition, null);
    });

    it('uses the verified sign branch and never falls through to a wrong namespace', async () => {
        const rootFile = path.resolve('definition-navigation', 'adaptive-main.k');
        const curveFile = path.resolve('definition-navigation', 'adaptive-curves.k');
        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile, curveFile],
            graph: {
                includeOccurrences: [{
                    occurrenceId: 'root:curves',
                    fromFile: rootFile,
                    filePath: curveFile,
                    fileName: path.basename(curveFile),
                    lineIndex: 1,
                    keyword: '*INCLUDE',
                }],
            },
            fileIndexes: new Map([
                [rootFile, { parameterEvents: [], referenceDefinitions: emptyDefinitions() }],
                [curveFile, {
                    parameterEvents: [],
                    referenceDefinitions: {
                        curves: [curveDefinition(curveFile, 17, 6)],
                        tables: [],
                        genericDefinitions: [],
                    },
                }],
            ]),
        });

        const positive = await resolveFieldReferenceNavigation(
            adaptiveBoxDocument(rootFile, 17),
            new vscodeMock.Position(2, 24),
        );
        const negative = await resolveFieldReferenceNavigation(
            adaptiveBoxDocument(rootFile, -17),
            new vscodeMock.Position(2, 24),
        );

        assert.equal(positive.state, 'resolved');
        assert.equal(positive.candidates[0].filePath, curveFile);
        assert.deepEqual(positive.source.referenceValue.targetKinds, ['curve']);
        assert.equal(negative.state, 'unindexed');
        assert.deepEqual(negative.source.referenceValue.targetKinds, ['node']);
        assert.equal(negative.candidates.length, 0);
        assert.ok(negative.reasons.includes('target-kind-on-demand'));
    });

    it('streams an official NODE block on explicit F12 and reuses only the bounded query result', async () => {
        const rootFile = path.resolve('definition-navigation', 'node-main.k');
        const nodeFile = path.resolve('definition-navigation', 'nodes.k');
        const sourceDocument = adaptiveBoxDocument(rootFile, -17);
        const nodeDocument = fakeDoc([
            '*NODE',
            '      17             0.0             0.0             0.0',
        ].join('\n'), nodeFile);
        nodeDocument.languageId = 'lsdyna';
        let nodeReads = 0;
        const originalNodeLineAt = nodeDocument.lineAt;
        nodeDocument.lineAt = line => {
            nodeReads += 1;
            return originalNodeLineAt(line);
        };
        const originalTextDocuments = vscodeMock.workspace.textDocuments;
        vscodeMock.workspace.textDocuments = [nodeDocument];
        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile, nodeFile],
            graph: {
                includeOccurrences: [{
                    occurrenceId: 'root:nodes',
                    fromFile: rootFile,
                    filePath: nodeFile,
                    fileName: path.basename(nodeFile),
                    lineIndex: 1,
                    keyword: '*INCLUDE',
                }],
            },
            fileIndexes: new Map([
                [rootFile, {
                    keywordBlocks: [],
                    parameterEvents: [],
                    referenceDefinitions: emptyDefinitions(),
                }],
                [nodeFile, {
                    keywordBlocks: [{
                        filePath: nodeFile,
                        keyword: '*NODE',
                        rawKeyword: '*NODE',
                        startLine: 0,
                        endLine: 1,
                    }],
                    parameterEvents: [],
                    referenceDefinitions: emptyDefinitions(),
                }],
            ]),
        });

        try {
            const navigation = await resolveFieldReferenceNavigation(
                sourceDocument,
                new vscodeMock.Position(2, 24),
            );
            assert.equal(navigation.state, 'resolved');
            assert.equal(navigation.candidates.length, 1);
            assert.equal(navigation.candidates[0].filePath, nodeFile);
            assert.equal(navigation.candidates[0].line, 1);
            assert.equal(navigation.candidates[0].startCharacter, 6);
            assert.ok(nodeReads > 0);

            nodeReads = 0;
            const definition = await new LsdynaDefinitionProvider().provideDefinition(
                sourceDocument,
                new vscodeMock.Position(2, 24),
            );
            assert.equal(definition.uri.fsPath, nodeFile);
            assert.equal(definition.range.start.line, 1);
            assert.equal(nodeReads, 0, 'warm F12 should reuse the target-only query result');
        } finally {
            vscodeMock.workspace.textDocuments = originalTextDocuments;
        }
    });

    it('cancels an active live NODE scan without caching a partial lookup', async () => {
        const rootFile = path.resolve('definition-navigation', 'cancel-live-main.k');
        const nodeFile = path.resolve('definition-navigation', 'cancel-live-nodes.k');
        const sourceDocument = adaptiveBoxDocument(rootFile, -17);
        const nodeLineCount = 8_193;
        const token = { isCancellationRequested: false };
        let cancelOnRead = true;
        let nodeReads = 0;
        const nodeDocument = {
            languageId: 'lsdyna',
            version: 1,
            isDirty: false,
            lineCount: nodeLineCount,
            uri: { fsPath: nodeFile },
            lineAt(line) {
                nodeReads += 1;
                if (cancelOnRead && line >= 1_024) token.isCancellationRequested = true;
                const text = line === 0
                    ? '*NODE'
                    : line === nodeLineCount - 1
                        ? '      17             0.0             0.0             0.0'
                        : '       1             0.0             0.0             0.0';
                return { text, range: new vscodeMock.Range(line, 0, line, text.length) };
            },
        };
        const originalTextDocuments = vscodeMock.workspace.textDocuments;
        vscodeMock.workspace.textDocuments = [nodeDocument];
        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile, nodeFile],
            graph: {
                includeOccurrences: [{
                    occurrenceId: 'root:cancel-live-nodes',
                    fromFile: rootFile,
                    filePath: nodeFile,
                    fileName: path.basename(nodeFile),
                    lineIndex: 1,
                    keyword: '*INCLUDE',
                }],
            },
            fileIndexes: new Map([
                [rootFile, {
                    keywordBlocks: [], parameterEvents: [], referenceDefinitions: emptyDefinitions(),
                }],
                [nodeFile, {
                    keywordBlocks: [{
                        filePath: nodeFile,
                        keyword: '*NODE',
                        startLine: 0,
                        endLine: nodeLineCount - 1,
                    }],
                    parameterEvents: [],
                    referenceDefinitions: emptyDefinitions(),
                }],
            ]),
        });

        try {
            const cancelled = await resolveFieldReferenceNavigation(
                sourceDocument,
                new vscodeMock.Position(2, 24),
                token,
            );
            assert.equal(cancelled, null);
            assert.ok(nodeReads < 1_500, `expected prompt live cancellation, got ${nodeReads} reads`);

            cancelOnRead = false;
            token.isCancellationRequested = false;
            nodeReads = 0;
            const resumed = await resolveFieldReferenceNavigation(
                sourceDocument,
                new vscodeMock.Position(2, 24),
            );
            assert.equal(resumed.state, 'resolved');
            assert.equal(resumed.candidates[0].line, nodeLineCount - 1);
            assert.ok(
                nodeReads >= nodeLineCount,
                'a cancelled partial lookup must not be reused as a cache result',
            );
        } finally {
            vscodeMock.workspace.textDocuments = originalTextDocuments;
        }
    });

    it('does not borrow stale snapshot blocks or cache scans for a dirty NODE document', async () => {
        const rootFile = path.resolve('definition-navigation', 'dirty-node-main.k');
        const nodeFile = path.resolve('definition-navigation', 'dirty-nodes.k');
        const sourceDocument = adaptiveBoxDocument(rootFile, -17);
        const nodeLines = [
            '$ inserted before the old snapshot block',
            '      17             9.0             9.0             9.0',
            '*NODE',
            '      17             0.0             0.0             0.0',
        ];
        let nodeReads = 0;
        const nodeDocument = {
            languageId: 'lsdyna',
            version: 2,
            isDirty: true,
            lineCount: nodeLines.length,
            uri: { fsPath: nodeFile },
            lineAt(line) {
                nodeReads += 1;
                const text = nodeLines[line];
                return { text, range: new vscodeMock.Range(line, 0, line, text.length) };
            },
        };
        const originalTextDocuments = vscodeMock.workspace.textDocuments;
        vscodeMock.workspace.textDocuments = [nodeDocument];
        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile, nodeFile],
            graph: {
                includeOccurrences: [{
                    occurrenceId: 'root:dirty-nodes',
                    fromFile: rootFile,
                    filePath: nodeFile,
                    fileName: path.basename(nodeFile),
                    lineIndex: 1,
                    keyword: '*INCLUDE',
                }],
            },
            fileIndexes: new Map([
                [rootFile, {
                    keywordBlocks: [], parameterEvents: [], referenceDefinitions: emptyDefinitions(),
                }],
                [nodeFile, {
                    keywordBlocks: [{
                        filePath: nodeFile,
                        keyword: '*NODE',
                        startLine: 0,
                        endLine: 1,
                    }],
                    parameterEvents: [],
                    referenceDefinitions: emptyDefinitions(),
                }],
            ]),
        });

        try {
            const stale = await resolveFieldReferenceNavigation(
                sourceDocument,
                new vscodeMock.Position(2, 24),
            );
            assert.equal(stale.state, 'unindexed');
            assert.equal(stale.candidates.length, 0);
            assert.ok(stale.reasons.includes('on-demand-live-structure-unavailable'));
            assert.ok(nodeReads <= nodeLines.length * 2,
                'fresh dirty-document inspection must remain bounded and must not return the stale candidate');

            rememberFileIndex(nodeFile, {
                filePath: nodeFile,
                documentVersion: 2,
                keywordBlocks: [{
                    filePath: nodeFile,
                    keyword: '*NODE',
                    rawKeyword: '*NODE',
                    startLine: 2,
                    endLine: 3,
                }],
            });
            const firstLive = await resolveFieldReferenceNavigation(
                sourceDocument,
                new vscodeMock.Position(2, 24),
            );
            assert.equal(firstLive.state, 'resolved');
            assert.equal(firstLive.candidates[0].line, 3);
            const firstReads = nodeReads;
            assert.ok(firstReads > 0);

            const secondLive = await resolveFieldReferenceNavigation(
                sourceDocument,
                new vscodeMock.Position(2, 24),
            );
            assert.equal(secondLive.state, 'resolved');
            assert.ok(nodeReads > firstReads, 'dirty live lookups must not enter the result cache');
        } finally {
            vscodeMock.workspace.textDocuments = originalTextDocuments;
        }
    });

    it('keeps signed node namespace offsets and unresolved Include transforms distinct', async () => {
        const rootFile = path.resolve('definition-navigation', 'node-offset-main.k');
        const nodeFile = path.resolve('definition-navigation', 'offset-nodes.k');
        const sourceDocument = adaptiveBoxDocument(rootFile, -117);
        const nodeDocument = fakeDoc('*NODE\n      17', nodeFile);
        nodeDocument.languageId = 'lsdyna';
        const originalTextDocuments = vscodeMock.workspace.textDocuments;
        vscodeMock.workspace.textDocuments = [nodeDocument];
        const snapshot = {
            rootFile,
            files: [rootFile, nodeFile],
            graph: {
                includeOccurrences: [{
                    occurrenceId: 'root:offset-nodes',
                    fromFile: rootFile,
                    filePath: nodeFile,
                    fileName: path.basename(nodeFile),
                    lineIndex: 1,
                    keyword: '*INCLUDE_TRANSFORM',
                    transform: {
                        offsets: {
                            idfoff: { kind: 'numeric', raw: '100', value: 100 },
                        },
                    },
                }],
            },
            fileIndexes: new Map([
                [rootFile, {
                    keywordBlocks: [], parameterEvents: [], referenceDefinitions: emptyDefinitions(),
                }],
                [nodeFile, {
                    keywordBlocks: [{
                        filePath: nodeFile,
                        keyword: '*NODE',
                        startLine: 0,
                        endLine: 1,
                    }],
                    parameterEvents: [],
                    referenceDefinitions: emptyDefinitions(),
                }],
            ]),
        };

        try {
            for (const [key, offset, expected] of [
                ['idfoff', { kind: 'numeric', raw: '100', value: 100 }, 'missing'],
                ['idnoff', { kind: 'numeric', raw: '100', value: 100 }, 'dynamic'],
                ['idnoff', { kind: 'parameter', raw: '&OFFSET', name: 'OFFSET' }, 'dynamic'],
            ]) {
                cacheReferenceIndexFromSnapshot({
                    ...snapshot,
                    graph: { includeOccurrences: [{ ...snapshot.graph.includeOccurrences[0],
                        transform: { offsets: { [key]: offset } } }] },
                });
                const navigation = await resolveFieldReferenceNavigation(
                    sourceDocument,
                    new vscodeMock.Position(2, 24),
                );
                assert.equal(navigation.state, expected, JSON.stringify({ key, offset, navigation }));
                if (expected === 'missing') {
                    assert.equal(navigation.candidates.length, 0);
                } else if (offset.kind === 'numeric') {
                    assert.equal(navigation.candidateCertainty, 'known-candidate');
                    assert.equal(navigation.candidates.length, 1);
                    assert.ok(navigation.reasons.includes('signed-switch-transform-unverified'));
                } else {
                    assert.equal(navigation.candidates.length, 0);
                    assert.ok(navigation.reasons.includes('transform-offset-unresolved'));
                }
            }
        } finally {
            vscodeMock.workspace.textDocuments = originalTextDocuments;
        }
    });

    it('fails open for comma, long-format, and expression field sources', () => {
        const filePath = path.resolve('definition-navigation', 'unsafe.k');
        const comma = fakeDoc([
            '*MAT_PIECEWISE_LINEAR_PLASTICITY',
            '1,7.8,210.0,0.3,400.0,0.0',
            '0.0,0.0,1001,0,0.0',
        ].join('\n'), filePath);
        const long = fakeDoc([
            '*MAT_PIECEWISE_LINEAR_PLASTICITY+',
            '                   1',
            '                                       1001',
        ].join('\n'), filePath);
        const expression = materialReferenceDocument(filePath, '&CID+1');

        assert.equal(fieldReferenceAtPosition(comma, new vscodeMock.Position(2, 12)), null);
        assert.equal(fieldReferenceAtPosition(long, new vscodeMock.Position(2, 24)), null);
        assert.equal(fieldReferenceAtPosition(expression, new vscodeMock.Position(2, 28)), null);
    });

    it('keeps reference semantics invariant under mismatched comment labels', () => {
        const filePath = path.resolve('definition-navigation', 'comment-version.k');
        const labels = ['MID', 'RO', 'E', 'PR', 'SIGY', 'OLDREF', 'OLDDS'];
        const header = '$#' + labels.map((label, index) => label.padStart(index === 0 ? 8 : 10)).join('');
        const data = ['1', '7.8', '210', '0.3', '400', '1001', '1002']
            .map(value => value.padStart(10)).join('');
        const current = fakeDoc(['*MAT_DAMAGE_1', data].join('\n'), filePath);
        const possibleLegacy = fakeDoc(['*MAT_DAMAGE_1', header, data].join('\n'), filePath);
        current.languageId = 'lsdyna';
        possibleLegacy.languageId = 'lsdyna';

        assert.ok(fieldReferenceAtPosition(current, new vscodeMock.Position(1, 55)));
        const annotated = fieldReferenceAtPosition(possibleLegacy, new vscodeMock.Position(2, 55));
        const original = fieldReferenceAtPosition(current, new vscodeMock.Position(1, 55));
        assert.deepStrictEqual(annotated.referenceInfo, original.referenceInfo);
        assert.deepStrictEqual(annotated.referenceValue, original.referenceValue);
    });

    it('honors LONG=K/S and a keyword-level standard override for field geometry', () => {
        const filePath = path.resolve('definition-navigation', 'input-format-modes.k');
        const cardOne = [1, 0, 0, 0, 0, 0, 0].map(item => String(item).padStart(10)).join('');
        const cardTwo = [0, 1, -17, 0, 0, 0, 0].map(item => String(item).padStart(10)).join('');
        const makeDocument = (header, keyword) => {
            const doc = fakeDoc([header, keyword, cardOne, cardTwo].join('\n'), filePath);
            doc.languageId = 'lsdyna';
            return doc;
        };
        const longDeck = makeDocument('*KEYWORD LONG=K', '*DEFINE_BOX_ADAPTIVE');
        const standardOverride = makeDocument('*KEYWORD LONG=K', '*DEFINE_BOX_ADAPTIVE-');
        const standardDeck = makeDocument('*KEYWORD LONG=S', '*DEFINE_BOX_ADAPTIVE');
        const i10Deck = makeDocument('*KEYWORD I10=Y', '*DEFINE_BOX_ADAPTIVE');
        const position = new vscodeMock.Position(3, 24);

        assert.equal(fieldReferenceAtPosition(longDeck, position), null);
        assert.equal(fieldReferenceAtPosition(i10Deck, position), null);
        assert.deepEqual(
            fieldReferenceAtPosition(standardOverride, position).referenceValue.targetKinds,
            ['node'],
        );
        assert.deepEqual(
            fieldReferenceAtPosition(standardDeck, position).referenceValue.targetKinds,
            ['node'],
        );
        assert.ok(getCardFieldsForLine(standardOverride, 3));
        assert.ok(getCardFieldsForLine(standardDeck, 3));
    });

    it('honors cancellation before any field-navigation scan', async () => {
        const filePath = path.resolve('definition-navigation', 'cancelled.k');
        const doc = materialReferenceDocument(filePath);
        let reads = 0;
        const originalLineAt = doc.lineAt;
        doc.lineAt = line => {
            reads += 1;
            return originalLineAt(line);
        };
        const result = await new LsdynaDefinitionProvider().provideDefinition(
            doc,
            new vscodeMock.Position(2, 24),
            { isCancellationRequested: true },
        );

        assert.equal(result, null);
        assert.equal(reads, 0);
    });

    it('keeps warm F12 lookup near a million-line tail bounded by the structural index', async () => {
        const functionalOnly = process.env.LSDYNA_CI_FUNCTIONAL_ONLY === '1';
        const rootFile = path.resolve('definition-navigation', 'million-line-main.k');
        const lineCount = 1_000_000;
        const keywordLine = lineCount - 3;
        const cardOne = '         1       7.8     210.0       0.3     400.0       0.0';
        const cardTwo = [0, 0, 1001, 0, 0].map(item => String(item).padStart(10)).join('');
        let reads = 0;
        const document = {
            languageId: 'lsdyna',
            version: 1,
            lineCount,
            uri: { fsPath: rootFile },
            lineAt(line) {
                reads += 1;
                let text = '';
                if (line === 0) text = '*KEYWORD';
                else if (line === keywordLine) text = '*MAT_PIECEWISE_LINEAR_PLASTICITY';
                else if (line === keywordLine + 1) text = cardOne;
                else if (line === keywordLine + 2) text = cardTwo;
                return { text, range: new vscodeMock.Range(line, 0, line, text.length) };
            },
        };
        rememberFileIndex(rootFile, {
            filePath: rootFile,
            documentVersion: 1,
            keywordBlocks: [{
                filePath: rootFile,
                keyword: '*MAT_PIECEWISE_LINEAR_PLASTICITY',
                startLine: keywordLine,
                endLine: lineCount - 1,
            }],
        });
        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile],
            graph: { includeOccurrences: [] },
            fileIndexes: new Map([[
                rootFile,
                {
                    parameterEvents: [],
                    referenceDefinitions: {
                        curves: [curveDefinition(rootFile, 1001, 100)],
                        tables: [],
                        genericDefinitions: [],
                    },
                },
            ]]),
        });

        const provider = new LsdynaDefinitionProvider();
        const position = new vscodeMock.Position(lineCount - 1, 24);
        for (let index = 0; index < (functionalOnly ? 1 : 10); index++) {
            await provider.provideDefinition(document, position);
        }

        reads = 0;
        const samples = [];
        for (let index = 0; index < (functionalOnly ? 3 : 200); index++) {
            const started = performance.now();
            const definition = await provider.provideDefinition(document, position);
            samples.push(performance.now() - started);
            assert.ok(definition);
            assert.equal(definition.range.start.line, 100);
        }
        samples.sort((left, right) => left - right);
        const p95 = samples[Math.floor(samples.length * 0.95)];
        if (!functionalOnly && process.env.LSDYNA_BENCHMARK_LOG === '1') {
            const p50 = samples[Math.floor(samples.length * 0.50)];
            const p99 = samples[Math.floor(samples.length * 0.99)];
            console.log(
                `    warm F12: P50 ${p50.toFixed(3)} ms, ` +
                `P95 ${p95.toFixed(3)} ms, P99 ${p99.toFixed(3)} ms, ` +
                `${(reads / samples.length).toFixed(1)} lineAt/call`,
            );
        }

        assert.ok(reads < samples.length * 40, `expected bounded line reads, got ${reads}`);
        // Release budget: retain the independent line-read bound above, and measure
        // wall time against the agreed 100 ms interaction limit on the host machine.
        if (!functionalOnly) assert.ok(p95 <= 100, `expected warm F12 P95 <=100 ms, got ${p95.toFixed(3)} ms`);
    });

    it('streams a million-row NODE block once, yields, and keeps warm queries O(1)', async function () {
        const functionalOnly = process.env.LSDYNA_CI_FUNCTIONAL_ONLY === '1';
        this.timeout(20000); // Million-row correctness fixture; explicit warm-query and yielding assertions remain below.
        const rootFile = path.resolve('definition-navigation', 'million-node-main.k');
        const nodeFile = path.resolve('definition-navigation', 'million-nodes.k');
        const sourceDocument = adaptiveBoxDocument(rootFile, -17);
        const nodeLineCount = 1_000_001;
        let nodeReads = 0;
        const nodeDocument = {
            languageId: 'lsdyna',
            version: 1,
            isDirty: false,
            lineCount: nodeLineCount,
            uri: { fsPath: nodeFile },
            lineAt(line) {
                nodeReads += 1;
                const text = line === 0
                    ? '*NODE'
                    : line === nodeLineCount - 1
                        ? '      17             0.0             0.0             0.0'
                        : '       1             0.0             0.0             0.0';
                return { text, range: new vscodeMock.Range(line, 0, line, text.length) };
            },
        };
        const originalTextDocuments = vscodeMock.workspace.textDocuments;
        vscodeMock.workspace.textDocuments = [nodeDocument];
        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile, nodeFile],
            graph: {
                includeOccurrences: [{
                    occurrenceId: 'root:million-nodes',
                    fromFile: rootFile,
                    filePath: nodeFile,
                    fileName: path.basename(nodeFile),
                    lineIndex: 1,
                    keyword: '*INCLUDE',
                }],
            },
            fileIndexes: new Map([
                [rootFile, {
                    keywordBlocks: [], parameterEvents: [], referenceDefinitions: emptyDefinitions(),
                }],
                [nodeFile, {
                    keywordBlocks: [{
                        filePath: nodeFile,
                        keyword: '*NODE',
                        startLine: 0,
                        endLine: nodeLineCount - 1,
                    }],
                    parameterEvents: [],
                    referenceDefinitions: emptyDefinitions(),
                }],
            ]),
        });

        let yieldProbe;
        try {
            let eventLoopYielded = false;
            yieldProbe = new Promise(resolve => setImmediate(() => {
                eventLoopYielded = true;
                resolve();
            }));
            const coldStarted = performance.now();
            const navigation = await resolveFieldReferenceNavigation(
                sourceDocument,
                new vscodeMock.Position(2, 24),
            );
            const coldDuration = performance.now() - coldStarted;
            assert.equal(navigation.state, 'resolved');
            assert.equal(navigation.candidates[0].line, nodeLineCount - 1);
            assert.equal(eventLoopYielded, true, 'Cold NODE scan must yield before it completes');
            assert.ok(nodeReads >= nodeLineCount, `expected one streaming pass, got ${nodeReads} reads`);

            nodeReads = 0;
            const samples = [];
            for (let index = 0; index < (functionalOnly ? 3 : 100); index++) {
                const started = performance.now();
                const warm = await resolveFieldReferenceNavigation(
                    sourceDocument,
                    new vscodeMock.Position(2, 24),
                );
                samples.push(performance.now() - started);
                assert.equal(warm.state, 'resolved');
            }
            samples.sort((left, right) => left - right);
            const p95 = samples[Math.floor(samples.length * 0.95)];
            if (!functionalOnly && process.env.LSDYNA_BENCHMARK_LOG === '1') {
                console.log(
                    `    million NODE F12: cold ${coldDuration.toFixed(1)} ms, ` +
                    `warm P95 ${p95.toFixed(3)} ms`,
                );
            }
            assert.equal(nodeReads, 0, 'warm target-only cache must not rescan NODE rows');
            if (!functionalOnly) assert.ok(p95 <= 100, `expected warm node F12 P95 <=100 ms, got ${p95.toFixed(3)} ms`);
        } finally {
            vscodeMock.workspace.textDocuments = originalTextDocuments;
            await yieldProbe;
        }
    });

    it('does not implicitly scan an unindexed million-line document on F12', async () => {
        const filePath = path.resolve('definition-navigation', 'unindexed-million-line.k');
        const lineCount = 1_000_000;
        const keywordLine = lineCount - 3;
        const cardOne = '         1       7.8     210.0       0.3     400.0       0.0';
        const cardTwo = [0, 0, 1001, 0, 0].map(item => String(item).padStart(10)).join('');
        let reads = 0;
        const document = {
            languageId: 'lsdyna',
            version: 1,
            lineCount,
            uri: { fsPath: filePath },
            lineAt(line) {
                reads += 1;
                let text = '';
                if (line === 0) text = '*KEYWORD';
                else if (line === keywordLine) text = '*MAT_PIECEWISE_LINEAR_PLASTICITY';
                else if (line === keywordLine + 1) text = cardOne;
                else if (line === keywordLine + 2) text = cardTwo;
                return { text, range: new vscodeMock.Range(line, 0, line, text.length) };
            },
        };

        const navigation = await resolveFieldReferenceNavigation(
            document,
            new vscodeMock.Position(lineCount - 1, 24),
        );

        assert.equal(navigation.state, 'unindexed');
        assert.equal(navigation.candidates.length, 0);
        assert.ok(reads < 40, `expected no implicit whole-file scan, got ${reads} reads`);
    });

    it('builds a complete native reverse-reference result from a Registry source', async () => {
        const rootFile = path.resolve('definition-navigation', 'references-main.k');
        const partFile = path.resolve('definition-navigation', 'references-parts.k');
        const sourceDocument = constrainedPartReferenceDocument(rootFile);
        const targetDocument = fakeDoc([
            '*PART',
            'Registry reverse-reference target',
            [42, 0, 0, 0, 0, 0, 0, 0].map(value => String(value).padStart(10)).join(''),
        ].join('\n'), partFile);
        targetDocument.languageId = 'lsdyna';
        const source = fieldReferenceAtPosition(
            sourceDocument,
            new vscodeMock.Position(1, 2),
            { semanticScope: 'registry-approved' },
        );
        const referenceOccurrence = {
            filePath: rootFile,
            keyword: '*CONSTRAINED_NODAL_RIGID_BODY',
            cardIndex: 1,
            fieldName: 'PID',
            lineIndex: 1,
            startCharacter: 8,
            endCharacter: 10,
            rawValue: '42',
            authoringRelationId: source.referenceInfo.definitionRegistry.authoringRelationId,
            coordinateId: source.referenceInfo.definitionRegistry.coordinateId,
            sourceRuleId: source.referenceInfo.ruleId,
            referenceValue: source.referenceValue,
            targetKinds: source.referenceValue.targetKinds,
            targetDefinitions: source.referenceValue.targetDefinitions,
        };
        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile, partFile],
            graph: {
                includeOccurrences: [{
                    occurrenceId: 'root:parts', fromFile: rootFile, filePath: partFile,
                    fileName: path.basename(partFile), lineIndex: 2, keyword: '*INCLUDE',
                }],
            },
            fileIndexes: new Map([
                [rootFile, {
                    parameterEvents: [], referenceDefinitions: emptyDefinitions(),
                    registryReferences: {
                        complete: true, reasons: [], referenceOccurrences: [referenceOccurrence],
                        valueDomainOccurrences: [],
                    },
                }],
                [partFile, {
                    parameterEvents: [],
                    referenceDefinitions: {
                        curves: [], tables: [], genericDefinitions: [partDefinition(partFile)],
                    },
                    registryReferences: {
                        complete: true, reasons: [], referenceOccurrences: [], valueDomainOccurrences: [],
                    },
                }],
            ]),
        });

        const fromReference = await resolveRegistryReferenceNetwork(
            sourceDocument,
            new vscodeMock.Position(1, 2),
            { includeDeclaration: true },
            null,
            { allowWhenPermissionDisabled: true },
        );
        const fromDefinition = await resolveRegistryReferenceNetwork(
            targetDocument,
            new vscodeMock.Position(2, 9),
            { includeDeclaration: false },
            null,
            { allowWhenPermissionDisabled: true },
        );

        assert.equal(fromReference.state, 'complete');
        assert.deepEqual(
            fromReference.locations.map(location => [location.filePath, location.line, location.declaration === true]),
            [[rootFile, 1, false], [partFile, 2, true]],
        );
        assert.equal(fromDefinition.state, 'complete');
        assert.deepEqual(fromDefinition.locations.map(location => [location.filePath, location.line]), [[rootFile, 1]]);
        const nativeLocations = await new LsdynaReferenceProvider().provideReferences(
            sourceDocument,
            new vscodeMock.Position(1, 2),
            { includeDeclaration: true },
        );
        assert.deepEqual(
            nativeLocations.map(location => [location.uri.fsPath, location.range.start.line]),
            [[rootFile, 1], [partFile, 2]],
        );
        const nativeFromDefinition = await new LsdynaReferenceProvider().provideReferences(
            targetDocument,
            new vscodeMock.Position(2, 9),
            { includeDeclaration: false },
        );
        assert.deepEqual(
            nativeFromDefinition.map(location => [location.uri.fsPath, location.range.start.line]),
            [[rootFile, 1]],
        );
    });

    it('provides approved F12 and Shift+F12 for a proved family definition', async () => {
        const rootFile = path.resolve('definition-navigation', 'family-material.k');
        const partRow = [1, 0, 1000001, 0, 0, 0, 0, 0]
            .map(value => String(value).padStart(10)).join('');
        const materialRow = [1000001, 0, 0, 0, 0, 0, 0, 0]
            .map(value => String(value).padStart(10)).join('');
        const document = fakeDoc([
            '*PART',
            'family reference',
            partRow,
            '*MAT_024',
            materialRow,
        ].join('\n'), rootFile);
        document.languageId = 'lsdyna';
        const source = fieldReferenceAtPosition(
            document,
            new vscodeMock.Position(2, 25),
            { semanticScope: 'registry-approved' },
        );
        assert.equal(source?.referenceInfo?.source, "keyword-catalog");
        assert.deepEqual(source.referenceValue.targetKinds, ['material', 'ispg']);
        const referenceOccurrence = {
            filePath: rootFile,
            keyword: '*PART',
            cardIndex: 1,
            fieldName: 'MID',
            lineIndex: 2,
            startCharacter: 23,
            endCharacter: 30,
            rawValue: '1000001',
            authoringRelationId: source.referenceInfo.definitionRegistry.authoringRelationId,
            coordinateId: source.referenceInfo.definitionRegistry.coordinateId,
            sourceRuleId: source.referenceInfo.ruleId,
            referenceValue: source.referenceValue,
            targetKinds: source.referenceValue.targetKinds,
            targetDefinitions: source.referenceValue.targetDefinitions,
        };
        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile],
            graph: { includeOccurrences: [] },
            fileIndexes: new Map([[rootFile, {
                keywordBlocks: [
                    { filePath: rootFile, keyword: '*PART', rawKeyword: '*PART', startLine: 0, endLine: 2 },
                    { filePath: rootFile, keyword: '*MAT_024', rawKeyword: '*MAT_024', startLine: 3, endLine: 4 },
                ],
                parameterEvents: [],
                referenceDefinitions: {
                    ...emptyDefinitions(),
                    genericDefinitions: [{
                        kind: 'generic', id: 1000001, idRaw: '1000001',
                        keyword: '*MAT_024', targetKeyword: 'MAT_024', targetKind: 'material',
                        filePath: rootFile, startLine: 3, endLine: 4,
                        idLine: 4, idStartChar: 3, idEndChar: 10,
                    }],
                },
                registryReferences: {
                    complete: true,
                    reasons: [],
                    referenceOccurrences: [referenceOccurrence],
                    valueDomainOccurrences: [],
                },
            }]]),
        });
        const originalDocuments = vscodeMock.workspace.textDocuments;
        vscodeMock.workspace.textDocuments = [document];
        try {
            const forward = await resolveFieldReferenceNavigation(
                document,
                new vscodeMock.Position(2, 25),
                null,
                { semanticScope: 'registry-approved', allowFamilyCandidate: true },
            );
            assert.equal(forward.state, 'resolved', JSON.stringify(forward.reasons));
            assert.deepEqual(
                forward.candidates.map(candidate => [candidate.line, candidate.startCharacter]),
                [[4, 3]],
            );

            const reverse = await resolveRegistryReferenceNetwork(
                document,
                new vscodeMock.Position(4, 5),
                { includeDeclaration: true },
                null,
                { allowWhenPermissionDisabled: true },
            );
            assert.equal(reverse.state, 'complete', JSON.stringify(reverse.reasons));
            assert.deepEqual(
                reverse.locations.map(location => [location.line, location.declaration === true]),
                [[2, false], [4, true]],
            );

            const nativeDefinition = await new LsdynaDefinitionProvider().provideDefinition(
                document,
                new vscodeMock.Position(2, 25),
            );
            assert.deepEqual(
                [nativeDefinition.uri.fsPath, nativeDefinition.range.start.line,
                    nativeDefinition.range.start.character],
                [rootFile, 4, 3],
            );
        } finally {
            vscodeMock.workspace.textDocuments = originalDocuments;
        }
    });

    it('overlays dirty reference data but fails closed for incomplete or dirty-Include snapshots', async () => {
        const rootFile = path.resolve('definition-navigation', 'references-dirty.k');
        const sourceDocument = constrainedPartReferenceDocument(rootFile);
        const source = fieldReferenceAtPosition(
            sourceDocument,
            new vscodeMock.Position(1, 2),
            { semanticScope: 'registry-approved' },
        );
        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile],
            graph: { includeOccurrences: [] },
            fileIndexes: new Map([[rootFile, {
                parameterEvents: [], referenceDefinitions: emptyDefinitions(),
                registryReferences: {
                    complete: false,
                    reasons: ['registry-reference-preview-byte-limit'],
                    referenceOccurrences: [], valueDomainOccurrences: [],
                },
            }]]),
        });

        const incomplete = await resolveRegistryReferenceNetwork(
            sourceDocument,
            new vscodeMock.Position(1, 2),
            {},
            null,
            { allowWhenPermissionDisabled: true },
        );
        assert.equal(incomplete.state, 'incomplete');
        assert.ok(incomplete.reasons.some(reason => reason.includes('registry-reference-preview-byte-limit')));

        clearReferenceIndexCacheForTesting();
        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile],
            graph: { includeOccurrences: [] },
            fileIndexes: new Map([[rootFile, {
                parameterEvents: [], referenceDefinitions: emptyDefinitions(),
                registryReferences: {
                    complete: true, reasons: [],
                    referenceOccurrences: [{
                        filePath: rootFile, lineIndex: 1, startCharacter: 8, endCharacter: 10,
                        referenceValue: { ...source.referenceValue, id: 99 },
                        targetKinds: source.referenceValue.targetKinds,
                        targetDefinitions: source.referenceValue.targetDefinitions,
                    }],
                    valueDomainOccurrences: [],
                },
            }]]),
        });
        const originalDocuments = vscodeMock.workspace.textDocuments;
        sourceDocument.isDirty = true;
        vscodeMock.workspace.textDocuments = [sourceDocument];
        try {
            sourceDocument.isDirty = false;
            const cached = await resolveRegistryReferenceNetwork(
                sourceDocument, new vscodeMock.Position(1, 2), {}, null, { allowWhenPermissionDisabled: true },
            );
            assert.equal(cached.state, 'complete', JSON.stringify(cached.reasons));
            assert.deepEqual(cached.locations, []);
            sourceDocument.isDirty = true;
            const dirty = await resolveRegistryReferenceNetwork(
                sourceDocument,
                new vscodeMock.Position(1, 2),
                {},
                null,
                { allowWhenPermissionDisabled: true },
            );
            assert.equal(dirty.state, 'complete', JSON.stringify(dirty.reasons));
            assert.equal(dirty.referenceIndexState.liveReferenceOverlay, true);
            assert.deepEqual(dirty.locations, [{
                filePath: rootFile, line: 1, startCharacter: 8, endCharacter: 10, id: 42,
                authoringRelationId: source.referenceInfo.definitionRegistry.authoringRelationId,
                coordinateId: source.referenceInfo.definitionRegistry.coordinateId,
                sourceRuleId: source.referenceInfo.ruleId,
            }]);
        } finally {
            vscodeMock.workspace.textDocuments = originalDocuments;
        }

        clearReferenceIndexCacheForTesting();
        const dirtyInclude = fakeDoc([
            '*CONSTRAINED_NODAL_RIGID_BODY',
            [42, 0, 0, 0, 0, 0, 0].map(item => String(item).padStart(10)).join(''),
            '*INCLUDE',
            'parts.k',
        ].join('\n'), rootFile);
        dirtyInclude.languageId = 'lsdyna';
        dirtyInclude.isDirty = true;
        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile],
            graph: { includeOccurrences: [] },
            fileIndexes: new Map([[rootFile, {
                keywordBlocks: [], parameterEvents: [], referenceDefinitions: emptyDefinitions(),
                registryReferences: {
                    complete: true, reasons: [], referenceOccurrences: [], valueDomainOccurrences: [],
                },
            }]]),
        });
        const originalDocumentsForInclude = vscodeMock.workspace.textDocuments;
        vscodeMock.workspace.textDocuments = [dirtyInclude];
        try {
            const changedGraph = await resolveRegistryReferenceNetwork(
                dirtyInclude,
                new vscodeMock.Position(1, 2),
                {},
                null,
                { allowWhenPermissionDisabled: true },
            );
            assert.equal(changedGraph.state, 'incomplete');
            assert.ok(changedGraph.reasons.some(reason => reason.includes('dirty-include-graph-unverified')));
            assert.deepEqual(changedGraph.locations, []);
        } finally {
            vscodeMock.workspace.textDocuments = originalDocumentsForInclude;
        }
    });

    it('returns signed Registry field references natively and excludes enum branches', async () => {
        const rootFile = path.resolve('definition-navigation', 'references-signed.k');
        const sourceDocument = partAdpoptReferenceDocument(rootFile, -17);
        const source = fieldReferenceAtPosition(
            sourceDocument,
            new vscodeMock.Position(2, 65),
            { semanticScope: 'registry-approved' },
        );
        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile],
            graph: { includeOccurrences: [] },
            fileIndexes: new Map([[rootFile, {
                parameterEvents: [],
                referenceDefinitions: {
                    curves: [curveDefinition(rootFile, 17, 9)], tables: [], genericDefinitions: [],
                },
                registryReferences: {
                    complete: true,
                    reasons: [],
                    referenceOccurrences: [{
                        filePath: rootFile,
                        keyword: '*PART',
                        cardIndex: 2,
                        fieldName: 'ADPOPT',
                        lineIndex: 2,
                        startCharacter: 67,
                        endCharacter: 70,
                        rawValue: '-17',
                        authoringRelationId: source.referenceInfo.definitionRegistry.authoringRelationId,
                        coordinateId: source.referenceInfo.definitionRegistry.coordinateId,
                        sourceRuleId: source.referenceInfo.ruleId,
                        referenceValue: source.referenceValue,
                        targetKinds: source.referenceValue.targetKinds,
                        targetDefinitions: source.referenceValue.targetDefinitions,
                    }],
                    valueDomainOccurrences: [],
                },
            }]]),
        });

        const provider = new LsdynaReferenceProvider();
        const references = await provider.provideReferences(
            sourceDocument,
            new vscodeMock.Position(2, 65),
            { includeDeclaration: false },
        );
        const withDeclaration = await provider.provideReferences(
            sourceDocument,
            new vscodeMock.Position(2, 65),
            { includeDeclaration: true },
        );
        assert.deepEqual(references.map(location => location.range.start.line), [2]);
        assert.deepEqual(withDeclaration.map(location => location.range.start.line), [2, 9]);

        const enumDocument = partAdpoptReferenceDocument(rootFile, 2);
        assert.deepEqual(await provider.provideReferences(
            enumDocument,
            new vscodeMock.Position(2, 65),
            { includeDeclaration: true },
        ), []);
    });
});
