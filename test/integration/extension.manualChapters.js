'use strict';
const { createRuntimeManualPack } = require('./extensionFixtures');
const assert = require('assert');
const fs = require('fs');
const {
    vscodeMock
} = require("../support/helpers");
const i18n = require("../../src/core/i18n");
const extensionModule = require("../../src/extension");
const {
    getManualChapterPresentation,
    buildManualChapterPickItems,
    appendManualLinks,
    pickManualLocation
} = extensionModule._internals;

describe('structured manual chapter actions', () => {
    let originalGetConfiguration;
    let originalGetManualLocations;
    let originalGetManualFilesCount;
    const manualIndexer = require("../../src/core/manualIndexer");

    beforeEach(() => {
        originalGetConfiguration = vscodeMock.workspace.getConfiguration;
        originalGetManualLocations = manualIndexer.getManualLocations;
        originalGetManualFilesCount = manualIndexer.getManualFilesCount;
    });

    afterEach(() => {
        vscodeMock.workspace.getConfiguration = originalGetConfiguration;
        manualIndexer.getManualLocations = originalGetManualLocations;
        manualIndexer.getManualFilesCount = originalGetManualFilesCount;
    });

    it('uses authoritative pack pages and exposes only real chapter collisions', () => {
        const manualId = 'keyword-vol-ii-material-models';
        const location = (sectionId, pdfPage) => ({
            manualId,
            sectionId,
            anchorId: sectionId,
            pdfPage,
        });
        const section = (sectionId, titleEn, titleZh, pdfPage) => ({
            manualId,
            sectionId,
            level: 2,
            titleEn,
            titleZh,
            anchors: [sectionId],
            pathEn: `documents/en/vol-ii/${sectionId}.md`,
            pathZh: `documents/zh/vol-ii/${sectionId}.md`,
            pdfPage,
        });
        const root = createRuntimeManualPack({
            sections: [
                section('control-termination', '*CONTROL_TERMINATION', '终止控制', 1881),
                section('contact', '*CONTACT', '接触总览', 1117),
                section('mat-024', 'MAT_024/MAT_PIECEWISE_LINEAR_PLASTICITY', '材料 024', 356),
                section('mat-160', 'MAT_160/MAT_ALE_INCOMPRESSIBLE', '不可压缩 ALE 材料 160', 1198),
                section('mat-ale-05', 'MAT_ALE_05/MAT_ALE_INCOMPRESSIBLE', '不可压缩 ALE 材料 05', 2147),
            ],
            keywords: {
                '*CONTROL_TERMINATION': location('control-termination', 1881),
                '*CONTACT': location('contact', 1117),
                '*MAT_024': location('mat-024', 356),
                '*MAT_ALE_INCOMPRESSIBLE': {
                    ...location('mat-160', 1198),
                    alternateLocations: [location('mat-ale-05', 2147)],
                },
            },
        });
        const readFiles = [];
        const originalReadFileSync = fs.readFileSync;

        vscodeMock.workspace.getConfiguration = () => ({
            get: key => key === 'manualsDir' ? root : undefined,
        });
        manualIndexer.getManualLocations = () => {
            throw new Error('structured hover must not consult live PDF bookmarks');
        };
        manualIndexer.getManualFilesCount = () => {
            throw new Error('structured hover must not count live PDF files');
        };
        fs.readFileSync = function (...args) {
            readFiles.push(String(args[0]));
            return originalReadFileSync.apply(this, args);
        };

        try {
            const render = keyword => {
                const md = new vscodeMock.MarkdownString();
                appendManualLinks(md, keyword);
                return md.value;
            };

            const termination = render('*CONTROL_TERMINATION');
            assert.ok(termination.includes('PDF · Vol II · P1881'));
            assert.ok(!termination.includes('P3998'));

            const contact = render('*CONTACT');
            assert.ok(contact.includes('PDF · Vol II · P1117'));
            assert.ok(!contact.includes(i18n.get('pdfChooseChapter')));

            const mat024 = render('*MAT_024');
            assert.ok(mat024.includes('PDF · Vol II · P356'));

            const commonAlias = render('*MAT_ALE_INCOMPRESSIBLE');
            assert.ok(commonAlias.includes(i18n.get('manualReaderChooseChapter')));
            assert.ok(commonAlias.includes(i18n.get('pdfChooseChapter')));
            assert.ok(commonAlias.includes('command:extension.manual.pickPackChapter?'));
            assert.ok(!commonAlias.includes('P1198'));
            assert.ok(!commonAlias.includes('P2147'));

            const mat160 = render('*MAT_160');
            assert.ok(mat160.includes('PDF · Vol II · P1198'));
            assert.ok(!mat160.includes(i18n.get('pdfChooseChapter')));

            const matAle05 = render('*MAT_ALE_05');
            assert.ok(matAle05.includes('PDF · Vol II · P2147'));
            assert.ok(!matAle05.includes(i18n.get('pdfChooseChapter')));

            for (const value of [termination, contact, mat024, commonAlias, mat160, matAle05]) {
                assert.ok(!value.includes('PDF ×'));
            }
            assert.ok(!readFiles.some(file => /sentence-map|search-(?:en|zh)/i.test(file)));
        } finally {
            fs.readFileSync = originalReadFileSync;
        }
    });

    it('does not scan PDF bookmarks when a runtime pack lacks the keyword', () => {
        const root = createRuntimeManualPack();

        vscodeMock.workspace.getConfiguration = () => ({
            get: key => key === 'manualsDir' ? root : undefined,
        });
        manualIndexer.getManualLocations = () => {
            throw new Error('a runtime pack must not fall back to sibling PDF bookmarks');
        };
        manualIndexer.getManualFilesCount = () => {
            throw new Error('a runtime pack must not enumerate sibling PDF files');
        };

        {
            const md = new vscodeMock.MarkdownString();
            appendManualLinks(md, '*NOT_IN_RUNTIME_INDEX');

            assert.ok(!md.value.includes('command:extension.openManual'));
            assert.ok(!md.value.includes('command:extension.manual.pickPdfLocation'));
        }
    });

    it('shows complete official chapter, manual, page, and Chinese detail in the picker', () => {
        const manualId = 'keyword-vol-ii-material-models';
        const root = createRuntimeManualPack({
            sections: [
                {
                    manualId,
                    sectionId: 'mat-160',
                    level: 2,
                    titleEn: 'MAT_160/MAT_ALE_INCOMPRESSIBLE',
                    titleZh: '不可压缩 ALE 材料 160',
                    anchors: ['mat-160'],
                    pathEn: 'documents/en/vol-ii/mat-160.md',
                    pathZh: 'documents/zh/vol-ii/mat-160.md',
                    pdfPage: 1198,
                },
                {
                    manualId,
                    sectionId: 'mat-ale-05',
                    level: 2,
                    titleEn: 'MAT_ALE_05/MAT_ALE_INCOMPRESSIBLE',
                    titleZh: '不可压缩 ALE 材料 05',
                    anchors: ['mat-ale-05'],
                    pathEn: 'documents/en/vol-ii/mat-ale-05.md',
                    pathZh: 'documents/zh/vol-ii/mat-ale-05.md',
                    pdfPage: 2147,
                },
            ],
            keywords: {
                '*MAT_ALE_INCOMPRESSIBLE': {
                    manualId,
                    sectionId: 'mat-160',
                    anchorId: 'mat-160',
                    pdfPage: 1198,
                    alternateLocations: [{
                        manualId,
                        sectionId: 'mat-ale-05',
                        anchorId: 'mat-ale-05',
                        pdfPage: 2147,
                    }],
                },
            },
        });

        {
            const { ManualIndexRepository } = require("../../src/manual/ManualIndexRepository");
            const repository = new ManualIndexRepository(root);
            const locations = repository.resolveKeywordLocations('*MAT_ALE_INCOMPRESSIBLE');
            const items = buildManualChapterPickItems(repository, locations);
            const first = getManualChapterPresentation(repository, locations[0]);

            assert.deepStrictEqual(items.map(item => [
                item.label,
                item.description,
                item.detail,
            ]), [
                [
                    '$(book) MAT_160/MAT_ALE_INCOMPRESSIBLE',
                    'LS-DYNA dev Keyword Manual Vol II - Material Models · P1198',
                    '不可压缩 ALE 材料 160',
                ],
                [
                    '$(book) MAT_ALE_05/MAT_ALE_INCOMPRESSIBLE',
                    'LS-DYNA dev Keyword Manual Vol II - Material Models · P2147',
                    '不可压缩 ALE 材料 05',
                ],
            ]);
            assert.strictEqual(first.manualLabel, 'Vol II');
            assert.strictEqual(first.pdfPage, 1198);
        }
    });
});

describe('pickManualLocation', () => {
    let originalGetManualLocations;
    let originalShowQuickPick;
    let originalShowInformationMessage;
    let originalExecuteCommand;
    const manualIndexer = require("../../src/core/manualIndexer");

    beforeEach(() => {
        originalGetManualLocations = manualIndexer.getManualLocations;
        originalShowQuickPick = vscodeMock.window.showQuickPick;
        originalShowInformationMessage = vscodeMock.window.showInformationMessage;
        originalExecuteCommand = vscodeMock.commands.executeCommand;
    });

    afterEach(() => {
        manualIndexer.getManualLocations = originalGetManualLocations;
        vscodeMock.window.showQuickPick = originalShowQuickPick;
        vscodeMock.window.showInformationMessage = originalShowInformationMessage;
        vscodeMock.commands.executeCommand = originalExecuteCommand;
    });

    it('shows full PDF names and opens the selected location', async () => {
        const locations = [
            { file: 'd:/manuals/LS-DYNA Keyword Manual Vol I.pdf', page: 2601 },
            { file: 'd:/manuals/LS-DYNA Keyword Manual Vol II.pdf', page: 184 },
        ];
        let picker;
        let executed;
        manualIndexer.getManualLocations = () => locations;
        vscodeMock.window.showQuickPick = (items, options) => {
            picker = { items, options };
            return Promise.resolve(items[1]);
        };
        vscodeMock.commands.executeCommand = (...args) => {
            executed = args;
            return Promise.resolve();
        };

        await pickManualLocation('*DEFINE_TRANSFORMATION');

        assert.deepEqual(picker.items.map(item => [item.label, item.description]), [
            ['$(file-pdf) LS-DYNA Keyword Manual Vol I', i18n.get('page', 2601)],
            ['$(file-pdf) LS-DYNA Keyword Manual Vol II', i18n.get('page', 184)],
        ]);
        assert.equal(picker.options.placeHolder, i18n.get('selectPdfManualLocation'));
        assert.deepEqual(executed, ['extension.openManual', locations[1].file, locations[1].page]);
    });

    it('opens a sole refreshed location without showing a picker', async () => {
        const location = { file: 'd:/manuals/Vol I.pdf', page: 20 };
        let pickerShown = false;
        let executed;
        manualIndexer.getManualLocations = () => [location];
        vscodeMock.window.showQuickPick = () => {
            pickerShown = true;
            return Promise.resolve(undefined);
        };
        vscodeMock.commands.executeCommand = (...args) => {
            executed = args;
            return Promise.resolve();
        };

        await pickManualLocation('*CONTROL_TERMINATION');

        assert.equal(pickerShown, false);
        assert.deepEqual(executed, ['extension.openManual', location.file, location.page]);
    });

    it('reports when refreshed locations are no longer available', async () => {
        let message;
        manualIndexer.getManualLocations = () => [];
        vscodeMock.window.showInformationMessage = value => { message = value; };

        await pickManualLocation('*DEFINE_TRANSFORMATION');

        assert.equal(message, i18n.get('pdfManualLocationNotFound', '*DEFINE_TRANSFORMATION'));
    });

    it('does nothing when the picker is cancelled', async () => {
        let executed = false;
        manualIndexer.getManualLocations = () => [
            { file: 'd:/manuals/Vol I.pdf', page: 20 },
            { file: 'd:/manuals/Vol II.pdf', page: 30 },
        ];
        vscodeMock.window.showQuickPick = () => Promise.resolve(undefined);
        vscodeMock.commands.executeCommand = () => { executed = true; };

        await pickManualLocation('*CONTROL_TERMINATION');

        assert.equal(executed, false);
    });

    it('keeps full PDF paths on demand and distinguishes collisions beside page numbers', async () => {
        let items;
        manualIndexer.getManualLocations = () => [
            { file: 'd:/manuals-a/Vol I.pdf', page: 20 },
            { file: 'd:/manuals-b/Vol I.pdf', page: 30 },
            { file: 'd:/manuals/Vol II.pdf', page: 40 },
        ];
        vscodeMock.window.showQuickPick = values => {
            items = values;
            return Promise.resolve(undefined);
        };

        await pickManualLocation('*CONTROL_TERMINATION');

        assert.ok(items.every(item => !item.detail && item.buttons.length === 1));
        assert.deepEqual(items.map(item => item.description), [
            i18n.get('page', 20) + ' · manuals-a', i18n.get('page', 30) + ' · manuals-b', i18n.get('page', 40),
        ]);
        assert.equal(items[0].filePath, 'd:/manuals-a/Vol I.pdf');
    });
});
