'use strict';

const assert = require('assert');
const {
    ROOT_CHAPTER_KEY,
    compactVolumeLabels,
    buildCenteredExcerpt,
    buildChapterGroups,
    chapterKeyFromPath,
    chapterLabel,
    extractCopyableKeyword,
    findChapterKeyForSection,
    formatSectionDisplayTitle,
    formatShortVolumeTitle,
    prettifyChapterKey,
    sectionIndentLevel,
} = require('../../src/manual/manualSidebarTree');

describe('manualSidebarTree', () => {
    it('extracts chapter keys from pack paths', () => {
        assert.equal(
            chapterKeyFromPath('documents/en/vol-i/chunks/12_contact/12_08_mandatory-card-2.md'),
            '12_contact',
        );
        assert.equal(
            chapterKeyFromPath('documents\\en\\vol-i\\chunks\\04_airbag\\x.md'),
            '04_airbag',
        );
        assert.equal(chapterKeyFromPath('documents/en/vol-i/chunks/node.md'), ROOT_CHAPTER_KEY);
        assert.equal(chapterKeyFromPath(''), ROOT_CHAPTER_KEY);
    });

    it('prettifies folder keys and labels chapters from matching overview sections', () => {
        assert.equal(prettifyChapterKey('12_contact'), '12 Contact');
        assert.equal(prettifyChapterKey('00_front_matter'), '00 Front Matter');
        assert.equal(prettifyChapterKey(ROOT_CHAPTER_KEY), 'Sections');
        assert.equal(
            chapterLabel('12_contact', [{ sectionId: 'a', titleEn: '*CONTACT', pathEn: 'x' }]),
            '*CONTACT',
        );
        assert.equal(
            chapterLabel('06_boundary', [{ sectionId: 'node', titleEn: 'Node <Definition>', pathEn: 'documents/en/vol-i/chunks/06_boundary/06_01_node.md' }]),
            '06 Boundary',
        );
        assert.equal(chapterLabel('12_contact', []), '12 Contact');
    });

    it('groups sections in repository order, detects overviews, and computes indents', () => {
        const sections = [
            {
                sectionId: 'contact-home',
                titleEn: '*CONTACT',
                pathEn: 'documents/en/vol-i/chunks/12_contact/12_00_contact.md',
                level: 2,
            },
            {
                sectionId: 'card-2',
                titleEn: 'Mandatory Card 2',
                pathEn: 'documents/en/vol-i/chunks/12_contact/12_08_mandatory-card-2.md',
                level: 3,
            },
            {
                sectionId: 'control-home',
                titleEn: '*CONTROL',
                pathEn: 'documents/en/vol-i/chunks/13_control/13_00_control.md',
                level: 2,
            },
        ];
        const groups = buildChapterGroups(sections);
        assert.deepStrictEqual(groups.map(g => g.key), ['12_contact', '13_control']);
        assert.equal(groups[0].label, '*CONTACT');
        assert.equal(groups[0].overviewSectionId, 'contact-home');
        assert.equal(groups[0].sections.length, 2);
        assert.equal(groups[1].label, '*CONTROL');
        assert.equal(groups[1].overviewSectionId, undefined);
        assert.equal(sectionIndentLevel(sections[0], 2), 0);
        assert.equal(sectionIndentLevel(sections[1], 2), 1);
        assert.equal(findChapterKeyForSection(groups, 'card-2'), '12_contact');
        assert.equal(findChapterKeyForSection(groups, 'missing'), null);
    });

    it('formats short volume titles, extracts compound keywords, avoids duplicate zh titles, and centers excerpts', () => {
        assert.equal(formatShortVolumeTitle('LS-DYNA dev Keyword Manual Vol II – Material Models'), 'Vol II · Material Models');
        assert.equal(extractCopyableKeyword('*CONTACT'), '*CONTACT');
        assert.equal(extractCopyableKeyword('*MAT_ELASTIC (*MAT_001)'), '*MAT_ELASTIC');
        assert.equal(extractCopyableKeyword('*SECTION_SHELL_{OPTION}'), '*SECTION_SHELL');
        assert.equal(extractCopyableKeyword('Node <Definition>'), null);

        assert.equal(formatSectionDisplayTitle('*MAT_ELASTIC (*MAT_001)', '*MAT_ELASTIC (*MAT_001)', 'zh'), '*MAT_ELASTIC (*MAT_001)');
        assert.equal(formatSectionDisplayTitle('Mandatory Card 2', '必选卡片 2', 'zh'), '必选卡片 2 / Mandatory Card 2');
        assert.equal(formatSectionDisplayTitle('R10', '为创建 LS-DYNA R10 而新增的功能：', 'zh'), '为创建 LS-DYNA R10 而新增的功能 / R10');
        assert.equal(formatSectionDisplayTitle('*CONTACT', '接触', 'zh'), '*CONTACT');
        assert.equal(formatSectionDisplayTitle('Mandatory Card 2', '必选卡片 2', 'en'), 'Mandatory Card 2');

        const longText = `${'intro '.repeat(35)}effective plastic strain at failure is defined by FAIL parameter in card 2${' tail'.repeat(20)}`;
        const centered = buildCenteredExcerpt(longText, 'failure', 90);
        assert.ok(centered.includes('failure'));
        assert.ok(centered.startsWith('…'));
        assert.ok(centered.length <= 92);
    });
});

it('formats compact Vol badges for the fixed manual pack', () => {
    const labels = compactVolumeLabels([
        { manualId: 'a', title: 'LS-DYNA Keyword Manual Vol I – Overview' },
        { manualId: 'b', title: 'LS-DYNA Keyword Manual Vol II – Materials' },
        { manualId: 'c', title: 'Volume III – Multi-Physics' },
        { manualId: 'd', title: 'Theory Manual' },
    ]);
    assert.deepStrictEqual([...labels], [
        ['a', 'Vol I'],
        ['b', 'Vol II'],
        ['c', 'Vol III'],
    ]);
});

it('removes table metadata from matched excerpts without altering identifiers', () => {
    assert.equal(buildCenteredExcerpt('*CONTROL_ENERGY **Energy** for *MAT_001 <!-- manual-table:card-grid -->',
        'energy', 96, ['*CONTROL_ENERGY']), 'Energy for *MAT_001');
    assert.equal(buildCenteredExcerpt('***MAT_001** x**2 + y**2', 'MAT'), '*MAT_001 x**2 + y**2');
    assert.equal(buildCenteredExcerpt('Other text', 'energy', 96, ['*CONTROL']), '');
});
