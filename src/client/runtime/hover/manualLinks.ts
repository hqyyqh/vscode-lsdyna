import { directoryHints } from '../../../shared/displayPathLabels';
import { pathAction, pickFileLocation } from '../../services/pathQuickPick';
import {
    getManualChapterPresentation, getStructuredManualContext, hasManualReaderPack,
} from './manualContext';
const vscode = require('vscode');
const i18n = require('../../../core/i18n');
const manualIndexer = require('../../../core/manualIndexer');
const path = require('path');

/**
 * Replaces newlines in help descriptors with markdown hard breaks.
 * Kept for non-field monolineage help paths; field help uses formatFieldHelpMarkdown.
 *
 * @param {string} helpText - Input help string.
 * @returns {string} Formatted output.
 */
function formatHoverHelpText(helpText) {
    return helpText.replace(/\r?\n/g, '  \n');
}

function buildManualChapterPickItems(repository, locations) {
    return locations.map(location => {
        const chapter = getManualChapterPresentation(repository, location);
        const description = chapter.pdfPage
            ? `${chapter.manualTitle} · P${chapter.pdfPage}`
            : chapter.manualTitle;
        return {
            label: `$(book) ${chapter.titleEn}`,
            description,
            detail: chapter.titleZh || undefined,
            location,
        };
    });
}

async function pickManualChapter(repository, locations) {
    if (locations.length === 0) return undefined;
    if (locations.length === 1) return locations[0];
    const picked = await vscode.window.showQuickPick(
        buildManualChapterPickItems(repository, locations),
        {
            placeHolder: i18n.get('selectManualChapter'),
            matchOnDescription: true,
            matchOnDetail: true,
        },
    );
    return picked?.location;
}

/**
 * Escape text for use inside markdown link title="…".
 * @param {string} text
 * @returns {string}
 */
function escapeMarkdownLinkTitle(text) {
    return String(text || '')
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\r?\n/g, ' ');
}

/**
 * Compact field-help quiet controls (icon + short label; full hint in title).
 * @returns {string}
 */
function buildFieldHoverQuietLinksMarkdown() {
    const sessionLabel = i18n.get('fieldHoverQuietSessionLink');
    const globalLabel = i18n.get('fieldHoverDisableGlobalLink');
    const sessionTip = escapeMarkdownLinkTitle(i18n.get('fieldHoverQuietSessionTooltip'));
    const globalTip = escapeMarkdownLinkTitle(i18n.get('fieldHoverDisableGlobalTooltip'));
    return (
        `[$(bell-slash) ${sessionLabel}](command:extension.muteFieldHoverSession "${sessionTip}")` +
        ` &nbsp;|&nbsp; ` +
        `[$(lock) ${globalLabel}](command:extension.disableFieldHover "${globalTip}")`
    );
}

/**
 * Resolves local manuals mapping and appends SumatraPDF/PDF links to hover Markdown card.
 * When opts.fieldHoverQuiet is true, appends compact quiet controls on the action row
 * (same line as PDF when manuals exist; light row when they do not).
 *
 * @param {import('vscode').MarkdownString} md - Markdown card.
 * @param {string} kwName - Cleaned keyword name.
 * @param {{ fieldHoverQuiet?: boolean }} [opts]
 */
function appendManualLinks(md, kwName, opts: { fieldHoverQuiet?: boolean; compact?: boolean } = {}) {
    const fieldHoverQuiet = !!opts.fieldHoverQuiet;
    const quietLinks = fieldHoverQuiet ? buildFieldHoverQuietLinksMarkdown() : '';
    const cleanKw = manualIndexer.cleanKeyword(kwName);
    const structuredPackAvailable = hasManualReaderPack();
    const structured = structuredPackAvailable ? getStructuredManualContext(cleanKw) : null;
    // A runtime pack is authoritative even when a keyword is absent or an
    // index is malformed. Only a pure PDF directory may use bookmark fallback;
    // otherwise sibling/older PDFs could silently override the configured pack.
    const manuals = structuredPackAvailable ? [] : manualIndexer.getManualLocations(cleanKw);
    const fileCount = structuredPackAvailable ? 0 : manualIndexer.getManualFilesCount();
    const notConfigured = !structuredPackAvailable && fileCount === 0;

    if (opts.compact && !structured && manuals.length === 0) {
        const command = notConfigured ? 'extension.configureManualsDir' : 'extension.manual.openCurrentKeyword';
        const args = encodeURIComponent(JSON.stringify(notConfigured ? [] : [cleanKw]));
        const title = i18n.get(notConfigured ? 'manualSetupTitle' : 'openManualReader');
        md.appendMarkdown(` &nbsp; [$(book)](command:${command}?${args} "${escapeMarkdownLinkTitle(title)}")`);
        return;
    }
    if (notConfigured) {
        md.appendMarkdown('\n\n---');
        md.appendMarkdown(`\n\n${i18n.get('manualDirNotConfigured')}`);
        const setupGuideUrl = i18n.getLanguage() === 'zh-cn'
            ? 'https://github.com/hqyyqh/vscode-lsdyna/blob/master/README_zh.md#手册集成设置'
            : 'https://github.com/hqyyqh/vscode-lsdyna/blob/master/README.md#manual-integration-setup';
        md.appendMarkdown(`\n\n[${i18n.get('configureFolder')}](command:extension.configureManualsDir) &nbsp;|&nbsp; [${i18n.get('howToConfigureManual')}](${setupGuideUrl})`);
        if (quietLinks) {
            md.appendMarkdown(`\n\n${quietLinks}`);
        }
    } else if (structured || manuals.length > 0) {
        if (!opts.compact) md.appendMarkdown('\n\n---');
        const settingsLink = `[$(settings-gear)](command:extension.configureManualsDir "${i18n.get('modifyManualPath')}")`;
        let readerLink = '';
        let pdfLink;
        let matchedKw = cleanKw;
        let isApproximate = false;

        if (structured) {
            const { repository, locations } = structured;
            matchedKw = locations[0].matchedKeyword || cleanKw;
            isApproximate = locations[0].matchKind === 'approximate';
            if (locations.length === 1) {
                const location = locations[0];
                const chapter = getManualChapterPresentation(repository, location);
                const readerArgs = encodeURIComponent(JSON.stringify([
                    cleanKw, location.manualId, location.sectionId, 'reader',
                ]));
                const pdfArgs = encodeURIComponent(JSON.stringify([
                    cleanKw, location.manualId, location.sectionId, 'pdf',
                ]));
                readerLink = `[$(book) ${opts.compact ? '' : i18n.get('manualReaderBilingual')}](command:extension.manual.openPackChapter?${readerArgs} "${i18n.get('openManualReader')}")`;
                const pdfLabel = chapter.pdfPage
                    ? `PDF · ${chapter.manualLabel} · P${chapter.pdfPage}`
                    : `PDF · ${chapter.manualLabel}`;
                const title = escapeMarkdownLinkTitle(
                    i18n.get(
                        'openPdfManualLocation',
                        chapter.manualTitle,
                        chapter.pdfPage ? i18n.get('page', chapter.pdfPage) : chapter.titleEn,
                    ),
                );
                pdfLink = `[$(file-pdf) ${opts.compact ? '' : pdfLabel}](command:extension.manual.openPackChapter?${pdfArgs} "${title}")`;
            } else {
                const readerArgs = encodeURIComponent(JSON.stringify([cleanKw, 'reader']));
                const pdfArgs = encodeURIComponent(JSON.stringify([cleanKw, 'pdf']));
                readerLink = `[$(book) ${opts.compact ? '' : i18n.get('manualReaderChooseChapter')}](command:extension.manual.pickPackChapter?${readerArgs} "${i18n.get('selectManualChapter')}")`;
                pdfLink = `[$(file-pdf) ${opts.compact ? '' : i18n.get('pdfChooseChapter')}](command:extension.manual.pickPackChapter?${pdfArgs} "${i18n.get('selectManualChapter')}")`;
            }
        } else if (manuals.length === 1) {
            const man = manuals[0];
            matchedKw = man.matchedKeyword || cleanKw;
            isApproximate = man.matchKind === 'approximate';
            const volName = path.basename(man.file, '.pdf');
            const openArgs = encodeURIComponent(JSON.stringify([man.file, man.page]));
            const title = escapeMarkdownLinkTitle(
                i18n.get('openPdfManualLocation', volName, i18n.get('page', man.page)),
            );
            pdfLink = `[$(file-pdf) ${opts.compact ? '' : `PDF · P${man.page}`}](command:extension.openManual?${openArgs} "${title}")`;
        } else {
            matchedKw = manuals[0].matchedKeyword || cleanKw;
            isApproximate = manuals[0].matchKind === 'approximate';
            const pickerArgs = encodeURIComponent(JSON.stringify([cleanKw]));
            pdfLink = `[$(file-pdf) ${opts.compact ? '' : i18n.get('pdfChooseBookmark')}](command:extension.manual.pickPdfLocation?${pickerArgs} "${i18n.get('selectPdfManualLocation')}")`;
        }

        if (opts.compact) {
            if (isApproximate) {
                const notice = escapeMarkdownLinkTitle(i18n.get('manualApproximateMatch', matchedKw));
                readerLink = readerLink.replace(/ "([^"]*)"\)$/, (_, title) => ` "${title} · ${notice}")`);
                pdfLink = pdfLink.replace(/ "([^"]*)"\)$/, (_, title) => ` "${title} · ${notice}")`);
            }
            md.appendMarkdown(` &nbsp; ${readerLink} ${pdfLink}`);
            return;
        }
        const documentLinks = readerLink
            ? `${readerLink} &nbsp;|&nbsp; ${pdfLink}`
            : pdfLink;
        const matchNotice = isApproximate
            ? `${i18n.get('manualApproximateMatch', matchedKw)} &nbsp;·&nbsp; `
            : '';
        const quietGroup = quietLinks ? ` &nbsp;·&nbsp; ${quietLinks}` : '';
        md.appendMarkdown(`\n\n${settingsLink} &nbsp;&nbsp; ${matchNotice}${documentLinks}${quietGroup}`);
    } else {
        const args = encodeURIComponent(JSON.stringify([cleanKw]));
        md.appendMarkdown(`\n\n[$(book) ${i18n.get('openManualReader')}](command:extension.manual.openCurrentKeyword?${args})`);
        if (quietLinks) md.appendMarkdown(`\n\n---\n\n${quietLinks}`);
    }
}

/**
 * Re-resolves PDF locations for a keyword and opens either the sole match or
 * a Quick Pick when several manual positions are available.
 *
 * @param {string} kwName - Keyword whose PDF locations should be shown.
 * @returns {Promise<void>}
 */
async function pickManualLocation(kwName) {
    const cleanKw = manualIndexer.cleanKeyword(typeof kwName === 'string' ? kwName : '');
    const manuals = cleanKw ? manualIndexer.getManualLocations(cleanKw) : [];

    if (manuals.length === 0) {
        vscode.window.showInformationMessage(i18n.get('pdfManualLocationNotFound', cleanKw || kwName || ''));
        return;
    }

    if (manuals.length === 1) {
        const man = manuals[0];
        await vscode.commands.executeCommand('extension.openManual', man.file, man.page);
        return;
    }

    const hints = directoryHints(manuals.map(man => man.file));
    const items = manuals.map(man => {
        const baseName = path.basename(man.file, '.pdf');
        return {
            label: `$(file-pdf) ${baseName}`,
            description: [i18n.get('page', man.page), hints.get(man.file)].filter(Boolean).join(' · '),
            ...pathAction(man.file),
            location: man,
        };
    });
    const picked = await pickFileLocation(items, {
        placeHolder: i18n.get('selectPdfManualLocation'),
        matchOnDescription: true,
        matchOnDetail: true,
    });
    if (!picked) return;

    await vscode.commands.executeCommand('extension.openManual', picked.location.file, picked.location.page);
}

export {
    buildManualChapterPickItems,
    pickManualChapter,
    escapeMarkdownLinkTitle,
    appendManualLinks,
    pickManualLocation,
};
