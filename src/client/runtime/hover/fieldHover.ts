import { appendMatchHover, conflictAt } from '../../services/includeConflicts';
import { parameterKey } from '../../../core/parser/parameterSyntax';
import { resolveFieldLocation } from '../presentation/fieldLocation';
import {
    appendKeywordHoverActions, appendManualLinks, beginHoverRequest, buildHoverInfoIcon,
    unknownKeywordHover, compactHoverCard, escapeMarkdownLinkTitle, isFieldHoverEffective,
} from './hoverActions';
import {
    buildMainDeckContextHoverMarkdown, buildParameterReferenceHoverMarkdown, createReferenceReadGuard, parameterHoverActions, parameterHoverContext,
    getReferenceIndexForDocument, resolveHoverAnalysis,
} from './referenceHover';
import {
    prepareDocumentPresentation,
    shouldSkipAutomaticDocumentScan,
} from '../presentation/documentPresentation';
import {
    HOVER_TRUST, isDocumentReadonlyForAutomaticEdit, getFieldData, getFileIndexForDocument, keywordLineNameFromText, workspaceState,
} from '../workspace';
import {
    findIncludeFileLines,
} from '../presentation/documentLinks';
import {
    getSearchPath, resolveIncludeForNavigation,
} from '../project/includeSearchPaths';
import {
    getLsdynaConfigurationValue,
} from '../configuration';
import {
    buildOfficialFieldChoiceHoverMarkdown, buildVerifiedConditionalCardEditMarkdown,
    keywordCardMaintenanceAction, planOfficialFieldChoicesForDocument,
    planVerifiedConditionalCardsForDocument, prepareCardCommentParameters, prepareFieldInteraction,
} from '../editing/cardMaintenance';
import {
    getParameterAtCursor, parameterNavigationState,
} from '../navigation/parameterNavigation';
import {
    buildTablePreviewReferenceKey, getTablePreviewViewForReference, prepareReferenceDirectory,
} from '../project/projectCache';
import {
    documentGlobalInputFormat, getCardInfoForDocumentLineWithSuggestAsync,
} from './fieldContext';
import {
    findParameterDefinitions,
} from '../navigation/parameterDefinitions';
import {
    getMainDeckContextForDocumentPath,
} from '../project/projectIndexes';
import {
    documentUriIdentity, nativeParameterContextForDocument,
} from '../navigation/parameterContext';
import {
    inlineSemanticLabel,
} from './keywordSupport';
import {
    lookupNormalizedFileIndex,
} from '../project/liveReferenceFiles';
import {
    buildFieldHelpMarkdown, keywordHoverMarkdown, lookupKeywordInfo,
} from './keywordHelp';
import {
    buildCardCommentNoticeMarkdown, buildControlConditionMarkdown, buildKeywordSemanticAdviceMarkdown,
    buildKeywordStructureIssueMarkdown, buildPrefixLayoutIssueMarkdown, collectBoundedPrefixDataRecords,
    getKeywordSemanticAdviceForDocument,
} from '../diagnostics/keywordStructure';
import {
    KEYWORD_STRUCTURE_HOVER_MAX_PHYSICAL_LINES, analyzeKeywordStructureForDocument,
} from '../diagnostics/structureAnalysis';
import {
    fieldReferenceAtPosition,
} from '../navigation/referenceNavigation';
const i18n = require('../../../core/i18n');
const { classifyKeywordLine, isKeywordCommentLine } = require('../../../core/parser/keywordLine');
const {
    globalInputFormatFromKeywordLine,
    keywordInputFormat,
    stripKeywordInputFormatMarker,
} = require('../../../core/parser/inputFormat');
const includeScanner = require('../../../core/parser/includeScanner');
const vscode = require('vscode');
const { getIncludeFilePreview } = require('../../services/includeFilePreview');
const path = require('path');
const {
    isValidParameterName, classifyParameterKeyword, parseParameterDataLine,
} = require('../../../core/parser/parameterSyntax');
const {
    buildProjectReferenceIndex,
    analyzeReference,
    analyzeParameterReferenceAtLocation,
    attachResolvedTableChildren,
} = require('../../../core/references/projectReferenceIndex');
const { compactFieldGrid, hoverTypeSuffix, sharedFieldDetails } = require('../../providers/fieldHoverPresentation');
const {
    buildReferenceHoverSection,
    buildDefinitionHoverSection,
    buildCompactReferenceHover,
    uncertaintyReasonLabel,
} = require('../../../core/references/fieldReferenceHover');
const keywordSchema = require('../../../core/keywordSchema');
const { classifyOpaqueCommentDirective } = require('../../../core/parser/opaqueCommentRange');
const { getSemanticRuntimeCatalogV2 } = require('../../../core/semantics/semanticRuntimeV2');
const {
    getFieldReferenceInfo,
    getActionableFieldReferenceInfo,
    isScannerDefinitionField,
    hasPotentialFieldReference,
    isUnambiguousOperationalProjection,
    parseFieldReferenceValue,
} = require('../../../core/references/fieldReferenceClassifier');

function extensionHover(kwName, extension, detailed) {
    const title = '**' + inlineSemanticLabel('*' + kwName) + '**';
    let body = '';
    if (extension.boundary) body = extension.boundary === 'BEGIN'
        ? i18n.get('subcaseBegin', extension.id) : i18n.get('subcaseEnd', extension.id);
    else if (extension.k) body = i18n.get('subcycleParameters', extension.k, extension.l);
    else if (extension.section === 'KEYWORD') body = extension.name === 'KEYWORD_ID'
        ? i18n.get('headerProjectPrefix') : i18n.get('headerJobPrefix');
    const md = new vscode.MarkdownString(title);
    md.isTrusted = HOVER_TRUST;
    md.supportThemeIcons = true;
    appendManualLinks(md, extension.name, { compact: !detailed });
    if (body) md.appendMarkdown('\n\n' + body);
    return new vscode.Hover(md);
}

let hoverObserver: ((info: { filePath: string; line: number; character: number }) => void) | undefined;
function setHoverObserver(fn?: (info: { filePath: string; line: number; character: number }) => void) {
    hoverObserver = fn;
}

class LsdynaFieldHoverProvider {
    /**
     * Generates Hover cards for includes, parameter references, keywords, or card fields.
     *
     * @param {import('vscode').TextDocument} document - Active document.
     * @param {import('vscode').Position} position - Cursor position.
     * @returns {import('vscode').Hover|null} Hover card or null.
     */
    async provideDetailedHover(document, position, cancellationToken = undefined) {
        return this.provideHoverContent(document, position, cancellationToken, true);
    }

    async provideHover(document, position, cancellationToken = undefined, detailed = undefined) {
        const request = beginHoverRequest(document, position);
        if (request.curveRefresh && request.curveViews && !cancellationToken?.isCancellationRequested) {
            request.curveRefresh = false;
            return request.curveViews.helpShown ? request.curveViews.help : request.curveViews.preview;
        }
        request.curveRefresh = false;
        request.curveViews = undefined;
        const expanded = detailed ?? request.expanded;
        const hover = await this.provideHoverContent(document, position, cancellationToken, expanded);
        if (hover && expanded) {
            const args = encodeURIComponent(JSON.stringify([request.id]));
            const content = hover.contents[0];
            if (content?.value) content.value = `[$(chevron-up)](command:extension.toggleHoverDetails?${args} "${i18n.get('hoverCollapse')}")\n\n${content.value}`;
        }
        if (hover && document?.uri?.fsPath) {
            hoverObserver?.({ filePath: document.uri.fsPath, line: position.line, character: position.character });
        }
        return hover;
    }

    async provideHoverContent(document, position, cancellationToken = undefined, detailed = false) {
        const request = beginHoverRequest(document, position);
        detailed = detailed ?? request.expanded;
        const documentVersion = document.version;
        const isCurrent = createReferenceReadGuard(document, cancellationToken);
        if (!isCurrent()) return null;
        if (cancellationToken?.isCancellationRequested) return null;
        if (shouldSkipAutomaticDocumentScan(document)) return null;
        const location = await resolveFieldLocation(document, position, cancellationToken);
        if (location.status !== 'resolved' || !isCurrent()) return null;
        const hoverKeywordLine = location.keywordLine;
        const fieldOptions = { cancellationToken, keywordLine: hoverKeywordLine, location };
        const needsIncludeDirectory =
            /^INCLUDE(?:_|$)/i.test(stripKeywordInputFormatMarker(keywordLineNameFromText(document.lineAt(hoverKeywordLine).text)));
        if (needsIncludeDirectory && !await prepareDocumentPresentation(document)) return null;
        if (!isCurrent()) return null;
        const includeEntries = needsIncludeDirectory ? findIncludeFileLines(document) : [];
        const includeEntry = includeEntries.find(entry => includeScanner.includeEntryContainsLine(entry, position.line));
        if (includeEntry) {
            const ranges = includeScanner.getIncludeEntryRanges(includeEntry);
            const rangeOnLine = ranges.find(r => r.lineIndex === position.line && position.character >= r.startChar && position.character <= r.endChar);
            if (rangeOnLine) {
                try {
                    const file = document.uri.fsPath;
                    const hoverRange = new vscode.Range(rangeOnLine.lineIndex, rangeOnLine.startChar, rangeOnLine.lineIndex, rangeOnLine.endChar);
                    const at = { root: getMainDeckContextForDocumentPath(file).rootFile, file, line: includeEntry.lineIndex };
                    const match = at.root && conflictAt(at);
                    const matched = match && match.fileName === includeEntry.fileName ? match : null;
                    const resolved = matched ? { ok: true, fullPath: matched.filePath }
                        : await resolveIncludeForNavigation(includeEntry.fileName, getSearchPath(document), document.uri);
                    if (!isCurrent()) return null;
                    if (!resolved.ok) return new vscode.Hover(new vscode.MarkdownString().appendText(resolved.message), hoverRange);
                    const fullPath = resolved.fullPath;
                    const includeArgs = encodeURIComponent(JSON.stringify([fullPath, { source: file, name: includeEntry.fileName, version: document.version }]));
                    const md = new vscode.MarkdownString();
                    md.isTrusted = HOVER_TRUST;
                    md.supportThemeIcons = true;
                    if (matched) {
                        appendMatchHover(md, at, matched);
                        md.appendMarkdown(
                            (matched.alternatives.length > 2 ? ' &nbsp; ' : '\n\n') +
                            `[${detailed ? i18n.get('openSplit') : '$(split-horizontal)'}](command:extension.openIncludeSplit?${includeArgs} "${escapeMarkdownLinkTitle(i18n.get('openSplit'))}")` +
                            (detailed ? '' : ` &nbsp; [$(ellipsis)](command:extension.hoverMore?${encodeURIComponent(JSON.stringify([request.id]))} "${escapeMarkdownLinkTitle(i18n.get('hoverMore'))}")`)
                        );
                    } else {
                        md.appendMarkdown(
                            `[${detailed ? i18n.get('openNewTab') : '$(go-to-file)'}](command:extension.openIncludeNewTab?${includeArgs} "${escapeMarkdownLinkTitle(i18n.get('openNewTab') + (detailed ? '' : ' · ' + fullPath))}") &nbsp;&nbsp;&nbsp;&nbsp; ` +
                            `[${detailed ? i18n.get('openSplit') : '$(split-horizontal)'}](command:extension.openIncludeSplit?${includeArgs} "${i18n.get('openSplit')}") &nbsp;&nbsp;&nbsp;&nbsp; ` +
                            `[${detailed ? i18n.get('openFolder') : '$(folder-opened)'}](command:extension.openIncludeFolder?${includeArgs} "${i18n.get('openFolder')}")`
                        );
                    }
                    const preview = detailed ? await getIncludeFilePreview(fullPath, getLsdynaConfigurationValue('hover.previewMaxLines', 20)) : null;
                    if (!isCurrent()) return null;
                    if (preview) {
                        md.appendMarkdown('\n\n---\n\n');
                        if (preview.text) md.appendCodeblock(preview.text, 'lsdyna');
                        if (detailed && preview.truncated) md.appendMarkdown(`\n\n> ${i18n.get('includePreviewTruncated').replace(/\n/g, '  \n> ')}`);
                    }
                    return new vscode.Hover(detailed || matched ? md : compactHoverCard(`**${new vscode.MarkdownString().appendText(path.basename(fullPath)).value}**`, '', '', request, md.value), hoverRange);
                } catch (e) {
                    // File does not exist, fall through to default keyword/field hover
                }
            }
        }

        if (!await prepareFieldInteraction(document, position, fieldOptions) || !isCurrent()) return null;
        const line = document.lineAt(position.line);
        const text = line.text;
        const trimmed = text.trimStart();

        // Parameter hover is document-local first. Project evaluation is an optional
        // second layer and is not required to show a definition already in this file.
        const parameterAtCursor = getParameterAtCursor(document, position, location);
        let nativeParameterMarkdown = '';
        if (parameterAtCursor) {
            await prepareReferenceDirectory(cancellationToken);
            if (!isCurrent()) return null;
            const located = (await getCardInfoForDocumentLineWithSuggestAsync(document, position.line, getFieldData(), fieldOptions)).cardInfo;
            if (!isCurrent()) return null;
            const isParameterKeyword = located?.keywordName ? Boolean(classifyParameterKeyword(located.keywordName)) : false;
            const isParameterOnly = isParameterKeyword || parameterAtCursor.kind === 'definition' || parameterAtCursor.syntax === 'bare';
            const nativeField = !isParameterOnly && located?.resolutionSource === 'native-file-reader' ? located.card.find(field =>
                field.nativeRange && position.character >= field.nativeRange.start && position.character < field.nativeRange.end) : null;
            const parameterName = parameterAtCursor.name;
            const sourceDefinitions = findParameterDefinitions(document)
                .get(parameterKey(parameterName)) || [];
            const mainDeckContext = getMainDeckContextForDocumentPath(document.uri.fsPath);
            const referenceIndexState = parameterHoverContext(mainDeckContext);
            let effectiveAnalysis = nativeField ? nativeParameterContextForDocument(document).resolve(nativeField.rawValue, position.line) : referenceIndexState && referenceIndexState.projectScoped
                ? analyzeParameterReferenceAtLocation(
                    referenceIndexState.referenceIndex,
                    parameterName,
                    {
                        documentPath: document.uri.fsPath,
                        lineIndex: position.line,
                    }
                )
                : sourceDefinitions.length === 0
                    ? { resolved: false, reasons: ['project-scan-unavailable'] }
                    : null;
            if (workspaceState.referenceQueryClient && mainDeckContext.state !== 'ambiguous') {
                const parameterContext = nativeParameterContextForDocument(document);
                const raw = nativeField?.rawValue || '&' + parameterName;
                parameterContext.resolve(raw, position.line, true);
                await parameterContext.flush?.();
                if (!isCurrent()) return null;
                effectiveAnalysis = parameterContext.resolve(raw, position.line, true);
            }
            const mainDeckContextMarkdown = buildMainDeckContextHoverMarkdown(
                referenceIndexState,
                document.uri.fsPath
            );
            const editable = document.uri.scheme === 'file' && !await isDocumentReadonlyForAutomaticEdit(document);
            if (!isCurrent()) return null;
            const last = parameterNavigationState.lastCount;
            const count = last && document === parameterNavigationState.parameterReferenceDocument &&
                last.version === document.version && last.root === mainDeckContext.rootFile && last.line === position.line &&
                last.character >= parameterAtCursor.fullRange.start.character && last.character < parameterAtCursor.fullRange.end.character
                ? last.count : undefined;
            const actions = parameterHoverActions(document, position, parameterAtCursor, editable, count);
            if (!detailed) {
                const value = effectiveAnalysis?.resolved ? ` = ${inlineSemanticLabel(String(effectiveAnalysis.value))}`
                    : ` · ${i18n.get('hoverUnresolved')}`;
                const fieldName = nativeField ? `**${new vscode.MarkdownString().appendText(nativeField.n).value}**${hoverTypeSuffix(nativeField)} · ` : '';
                const source = parameterAtCursor.kind !== 'definition' && sourceDefinitions.length === 1
                    ? ' · ' + i18n.get('renameLocalLine', sourceDefinitions[0].lineIndex + 1) : '';
                const md = compactHoverCard(`${fieldName}$(symbol-variable) ${inlineSemanticLabel('&' + parameterName)}${value}${source}`,
                    actions, '', request);
                return new vscode.Hover(md, nativeField ? new vscode.Range(position.line, nativeField.nativeRange.start, position.line, nativeField.nativeRange.end) : parameterAtCursor.fullRange);
            }
            const md = new vscode.MarkdownString(buildParameterReferenceHoverMarkdown({
                parameterName,
                sourceDefinitions,
                effectiveAnalysis,
                mainDeckContextMarkdown,
            }));
            md.isTrusted = HOVER_TRUST;
            md.supportThemeIcons = true;
            md.appendMarkdown('\n\n' + actions);
            if (!nativeField) return new vscode.Hover(md, parameterAtCursor.fullRange);
            nativeParameterMarkdown = md.value;
        }

        // Hover on keyword lines
        const currentClassification = classifyKeywordLine(text);
        if (currentClassification.isKeyword) {
            if (!await prepareCardCommentParameters(document, position.line, cancellationToken) || !isCurrent()) return null;
            const kwName = currentClassification.normalizedKeyword.slice(1);
            if (!kwName) return null;

            let previewMd = '';
            let previewDefinition = null;
            const normalizedKw = kwName.toUpperCase();
            if (normalizedKw.startsWith('DEFINE_CURVE') || normalizedKw.startsWith('DEFINE_TABLE')) {
                await prepareReferenceDirectory(cancellationToken);
                if (!isCurrent()) return null;
                const referenceIndexState = await getReferenceIndexForDocument(document, cancellationToken);
            if (!isCurrent() || referenceIndexState?.unavailable) return null;
                const remotePreview = referenceIndexState?.remote ? await workspaceState.referenceQueryClient.sourceAnalysis({
                    rootFile: referenceIndexState.rootFile, scope: referenceIndexState.projectScoped ? 'project' : 'single-file',
                    filePath: document.uri.fsPath, line: position.line, mode: 'preview', documentVersion: document.version,
                }, cancellationToken) : null;
                if (!isCurrent()) return null;
                const fileIndex = referenceIndexState?.remote
                    ? { referenceDefinitions: { curves: remotePreview?.status === 'ready' && remotePreview.definition ? [remotePreview.definition] : [], tables: [] } }
                    : lookupNormalizedFileIndex(referenceIndexState?.snapshot?.fileIndexes, document.uri.fsPath) || getFileIndexForDocument(document);
                if (fileIndex && fileIndex.referenceDefinitions) {
                    const { curves, tables } = fileIndex.referenceDefinitions;
                    const match = (curves || []).find(c => c.startLine === position.line) ||
                                  (tables || []).find(t => t.startLine === position.line);
                    if (match) {
                        const themeKind = vscode.window?.activeColorTheme?.kind;
                        const resolvedMatch = match.kind === 'table' && referenceIndexState && !referenceIndexState.remote
                            ? attachResolvedTableChildren(
                                match,
                                referenceIndexState.referenceIndex,
                                { projectScoped: referenceIndexState.projectScoped }
                            )
                            : match;
                        const tablePreviewKey = buildTablePreviewReferenceKey(
                            document.uri.fsPath,
                            position.line,
                            `definition:${resolvedMatch.keyword}:${resolvedMatch.id ?? resolvedMatch.idRaw ?? ''}`
                        );
                        previewDefinition = resolvedMatch;
                        previewMd = buildDefinitionHoverSection(
                            resolvedMatch,
                            themeKind,
                            {
                                key: tablePreviewKey,
                                view: getTablePreviewViewForReference(tablePreviewKey),
                                filePath: document.uri.fsPath,
                                lineIndex: position.line,
                                character: 0,
                                endCharacter: document.lineAt(position.line).text.length,
                            },
                            !detailed,
                        );
                    }
                }
            }

            const recognition = require('../../../core/keywordRecognition');
            const extension = recognition.keywordExtension(kwName);
            if (extension) return extension.invalid ? null : extensionHover(kwName, extension, detailed);
            if (!recognition.isBuiltInKeywordName(kwName)) return unknownKeywordHover(kwName, previewMd, document, position.line, detailed, request);
            const lookup = lookupKeywordInfo(kwName);
            const prefixRecords = collectBoundedPrefixDataRecords(document, position.line);
            const prefixDataLines = prefixRecords.map(record => record.text);
            const parameterContext = prefixDataLines.some(text => text.includes('&')) ? nativeParameterContextForDocument(document) : undefined;
            const nativeCards = require('../../../core/semantics/nativeFieldResolution').hasNativeFileReader(lookup?.inputName || kwName)
                ? prefixDataLines.flatMap((currentText, index) => {
                    const result = keywordSchema.resolveCardFromContext({
                        keywordLine: position.line, keywordText: text, currentText,
                        dataLineOrdinal: index + 1, observedDataLines: prefixDataLines,
                        recordLines: prefixRecords.map(record => record.line), parameterContext,
                        globalInputFormat: documentGlobalInputFormat(document),
                    }, getFieldData());
                    return result.cardInfo ? [result.cardInfo.card] : [];
                }) : undefined;
            const maintenance = keywordCardMaintenanceAction(document, position.line);
            if (!detailed) {
                const id = previewDefinition ? ` · ${inlineSemanticLabel(String(previewDefinition.id ?? previewDefinition.idRaw ?? ''))}` : '';
                const title = `**$(symbol-keyword) ${new vscode.MarkdownString().appendText('*' + kwName).value}**${id}`;
                const cards = nativeCards?.length ? nativeCards : lookup ? keywordSchema.getRenderedCardsForLookup(lookup, prefixDataLines, undefined, { keywordText: text, globalInputFormat: documentGlobalInputFormat(document), parameterContext }) : [];
                const body = previewMd || (previewDefinition ? i18n.get('hoverUnavailable') : compactFieldGrid(cards));
                const args = encodeURIComponent(JSON.stringify([{ uri: documentUriIdentity(document), documentVersion: document.version, keywordLine: position.line }]));
                const manager = require('../../../core/keywordRecognition').hasExistingKeywordBinding(kwName)
                    ? `[$(settings-gear)](command:extension.lsdynaChooseKeywordOptions?${args} "${i18n.get('keywordHoverConfigureOptionsTooltip')}")` : '';
                const update = maintenance ? ` &nbsp; [$(comment)](command:extension.updateKeywordCards?${encodeURIComponent(JSON.stringify([maintenance.request]))} "${maintenance.title}")` : '';
                return new vscode.Hover(compactHoverCard(title, body, kwName, request, manager + update));
            }
            let hoverContent = lookup ? keywordHoverMarkdown(
                kwName,
                lookup.entry,
                lookup.activeOptions,
                lookup.canonicalName,
                prefixDataLines,
                nativeCards,
                {keywordText:text, globalInputFormat:documentGlobalInputFormat(document), parameterContext,
                    recordLines:prefixRecords.map(record => record.line)},
            ) : `**${inlineSemanticLabel('*' + kwName)}**\n\n${compactFieldGrid(nativeCards || [])}`;
            const semanticAdvice = getKeywordSemanticAdviceForDocument(document, position.line, lookup);
            const semanticMarkdown = buildKeywordSemanticAdviceMarkdown(semanticAdvice);
            if (semanticMarkdown) hoverContent += `\n\n${semanticMarkdown}`;
            const structureAnalysis = analyzeKeywordStructureForDocument(
                document,
                position.line,
                { maximumPhysicalLines: KEYWORD_STRUCTURE_HOVER_MAX_PHYSICAL_LINES },
            );
            const cardEditPlan = planVerifiedConditionalCardsForDocument(document, position.line);
            const cardEditMarkdown = buildVerifiedConditionalCardEditMarkdown(
                cardEditPlan,
                document,
                position.line,
            );
            const structureMarkdown = buildKeywordStructureIssueMarkdown(
                structureAnalysis,
                document,
                position.line,
                position.line,
                { allowRepair: cardEditPlan?.status !== 'ready' },
            );
            if (structureMarkdown) hoverContent += `\n\n${structureMarkdown}`;
            if (cardEditMarkdown) hoverContent += `\n\n${cardEditMarkdown}`;
            if (previewMd) {
                hoverContent = `${previewMd}\n\n---\n\n${hoverContent}`;
            }
            const md = new vscode.MarkdownString(hoverContent);
            md.isTrusted = HOVER_TRUST;
            md.supportThemeIcons = true;
            md.supportHtml = true;
            if (!classifyOpaqueCommentDirective(text)) {
                appendKeywordHoverActions(md, position.line, document, maintenance);
            }
            appendManualLinks(md, kwName);
            return new vscode.Hover(md);
        }

        // Fixed field help requires fixed data; conversion is an explicit editor action.
        if (isKeywordCommentLine(text)) return null;

        const resolvedCard = await getCardInfoForDocumentLineWithSuggestAsync(document, position.line, getFieldData(), fieldOptions);
        if (!isCurrent()) return null;
        const kwLine = resolvedCard.keywordLine;
        if (!Number.isInteger(kwLine)) return null;
        const kwText = document.lineAt(kwLine).text.trim();
        const kwName = kwText.slice(1).toUpperCase().split(/[\s,]/)[0];
        const cardInfo = resolvedCard.cardInfo;
        const card = cardInfo ? cardInfo.card : null;
        if (!card || card.length === 0) {
            const rejectionMessage = String(resolvedCard.reason || '').endsWith('spelling-rejected')
                ? (i18n.getLanguage() === 'zh-cn'
                    ? '当前字段规则不支持此关键字拼写，无法提供对应的字段说明。'
                    : 'This keyword spelling is not supported by the current field rules; no corresponding field help is available.') : '';
            const controlIssue = String(resolvedCard.reason || '').match(/^native-control-(.+)-(missing|blank|unresolved)$/);
            const controlMessage = controlIssue ? (i18n.getLanguage() === 'zh-cn'
                ? `无法确定此处字段：控制字段 ${controlIssue[1]} ${controlIssue[2] === 'missing' ? '所在记录缺失' : controlIssue[2] === 'blank' ? '为空，默认值尚未得到文件规则验证' : '的值无法解析'}。`
                : `Cannot determine this field: control ${controlIssue[1]} ${controlIssue[2] === 'missing' ? 'has no source record' : controlIssue[2] === 'blank' ? 'is blank and its file default is not verified' : 'has an unresolved value'}.`) : '';
            const parameterIssue = String(resolvedCard.reason || '').startsWith('native-parameter-')
                ? String(resolvedCard.reason).slice('native-'.length).split(',').map(uncertaintyReasonLabel).join('\n\n')
                : '';
            const issue = buildPrefixLayoutIssueMarkdown(
                resolvedCard.prefixLayoutStatus,
                resolvedCard.unsupportedOptions,
            ) || rejectionMessage || parameterIssue || controlMessage || (String(resolvedCard.reason || '').startsWith('native-')
                ? (i18n.getLanguage() === 'zh-cn'
                    ? '无法确定此处字段：控制值、记录结构或输入格式尚未得到确认。'
                    : 'Cannot determine this field: the control value, record layout, or input format is not resolved.')
                : '');
            if (!issue) return null;
            if (!detailed) return new vscode.Hover(compactHoverCard(`**${inlineSemanticLabel('*' + kwName)}**`, '', kwName, request));
            const issueMd = new vscode.MarkdownString(issue);
            issueMd.isTrusted = HOVER_TRUST;
            issueMd.supportHtml = true;
            issueMd.supportThemeIcons = true;
            return new vscode.Hover(
                issueMd,
                new vscode.Range(position.line, 0, position.line, text.length),
            );
        }

        // Field-help quiet switch: only suppress card-field hovers (not include/param/keyword).
        if (!isFieldHoverEffective(document.uri)) return null;

        const col = position.character;
        const matchingFields = card.filter(f => col >= f.p && col < f.p + f.w);
        const field = matchingFields[0];
        const sharedNativeFields = matchingFields.length > 1 && matchingFields.every(f => f.nativeIdentity);
        const cardCommentNoticeMarkdown = buildCardCommentNoticeMarkdown(
            cardInfo, document, kwLine, position.line, sharedNativeFields ? null : field,
        );
        if (!field) {
            if (!cardCommentNoticeMarkdown) return null;
            if (!detailed) return new vscode.Hover(compactHoverCard(`**${inlineSemanticLabel('*' + kwName)}**`, '', kwName, request));
            const conflictMd = new vscode.MarkdownString(cardCommentNoticeMarkdown);
            conflictMd.isTrusted = HOVER_TRUST;
            conflictMd.supportHtml = true;
            conflictMd.supportThemeIcons = true;
            return new vscode.Hover(
                conflictMd,
                new vscode.Range(position.line, 0, position.line, text.length),
            );
        }

        // Limit the hover to a region with the same set of native identities.
        // Otherwise a single-field hover can stay cached as the cursor enters
        // a partially overlapping field's window.
        const boundaries = card.flatMap(f => f.nativeRange ? [f.nativeRange.start, f.nativeRange.end] : []);
        const nativeStart = field.nativeRange ? Math.max(field.nativeRange.start, ...boundaries.filter(value => value <= col)) : Math.min(text.length, field.p);
        const nativeEnd = field.nativeRange ? Math.min(field.nativeRange.end, ...boundaries.filter(value => value > col)) : Math.min(text.length, field.p + field.w);
        if (sharedNativeFields) {
            if (!detailed) return new vscode.Hover(compactHoverCard(matchingFields.map(f =>
                `**${new vscode.MarkdownString().appendText(f.n).value}**${hoverTypeSuffix(f)}`).join(' · '), '', kwName, request), new vscode.Range(position.line, nativeStart, position.line, nativeEnd));
            const md = sharedFieldDetails(matchingFields, text, HOVER_TRUST, candidate => buildFieldHelpMarkdown(candidate, {
                keyword: cardInfo.keywordName || kwName, cardIndex: cardInfo.cardIndex, fieldIndex: card.indexOf(candidate),
            }));
            const conditions = buildControlConditionMarkdown(document, kwLine, matchingFields.map(candidate => candidate.n));
            if (conditions) md.appendMarkdown(`\n\n${conditions}`);
            if (cardCommentNoticeMarkdown) md.appendMarkdown(`\n\n${cardCommentNoticeMarkdown}`);
            if (cardInfo.nativeConditions?.length) md.appendMarkdown(`\n\n${cardInfo.nativeConditions.join(' · ')}`);
            if (nativeParameterMarkdown) md.appendMarkdown(`\n\n${nativeParameterMarkdown}`);
            appendManualLinks(md, resolvedCard.suggestedName || kwName, { fieldHoverQuiet: true });
            return new vscode.Hover(md, new vscode.Range(position.line, nativeStart, position.line, nativeEnd));
        }

        const fieldCardCommentNoticeMarkdown = cardCommentNoticeMarkdown;
        const typeLabel = hoverTypeSuffix(field);
        const helpKeywordName = cardInfo.keywordName || resolvedCard.suggestedName || kwName;
        const formattedHelp = buildFieldHelpMarkdown(field, {
            compact: !detailed,
            hoverRequest: request,
            keyword: helpKeywordName,
            cardIndex: cardInfo.cardIndex,
            fieldIndex: card.indexOf(field),
        });
        const helpText = formattedHelp ? `\n\n${formattedHelp}` : '';
        const suggestInfoIcon = resolvedCard.viaSuggest && resolvedCard.suggestedName
            ? ` ${buildHoverInfoIcon([
                i18n.get('unknownKeywordHoverHint'),
                i18n.get('unknownKeywordFieldHelpFromSimilar', resolvedCard.suggestedName, resolvedCard.typedName || kwName),
                i18n.get('unknownKeywordSuggestStillUnknown'),
            ])}`
            : '';

        const gridTable = compactFieldGrid([card], field.n);
        const rawFieldValue = field.rawValue ?? text.slice(field.p, field.p + field.w);
        const referenceOptions = { keyword: helpKeywordName, cardIndex: cardInfo.cardIndex, field };
        let referenceInfo = fieldReferenceAtPosition(document, position, { semanticScope: "keyword-catalog", location, cardInfo: resolvedCard.viaSuggest ? null : cardInfo })?.referenceInfo || null;
        if (!referenceInfo && !require('../../../core/references/registryReferenceScanner').nativeReferenceCoversField(referenceOptions) &&
            !(field.nativeIdentity && !field.nativeStaticBinding) && field.di !== 'self') {
            await getSemanticRuntimeCatalogV2().prepareDefinitionScannersForKeyword(helpKeywordName);
            if (!isCurrent()) return null;
            // An object's own ID cannot be a reference; its scanner needs only one shard.
            if (!isScannerDefinitionField(referenceOptions) && hasPotentialFieldReference(referenceOptions)) {
                await prepareReferenceDirectory(cancellationToken);
                if (!isCurrent()) return null;
                referenceInfo = getActionableFieldReferenceInfo(referenceOptions);
            }
        }
        const referenceValue = referenceInfo ? parseFieldReferenceValue(rawFieldValue, referenceInfo) : null;
        const manualKw = resolvedCard.suggestedName || kwName;
        const officialChoicePlan = resolvedCard.viaSuggest || (field.nativeIdentity && !field.nativeStaticBinding)
            ? null
            : planOfficialFieldChoicesForDocument(document, position, {
                keywordLine: kwLine,
                expectedDocumentVersion: document.version,
                maximumKeywordLookback: 0,
            });
        const officialChoiceMarkdown = buildOfficialFieldChoiceHoverMarkdown(
            officialChoicePlan,
            document,
        );

        if (!detailed && !(referenceInfo && referenceValue)) {
            const choice = buildOfficialFieldChoiceHoverMarkdown(officialChoicePlan, document, true);
            const title = `$(symbol-field) **${new vscode.MarkdownString().appendText(field.n).value}**${typeLabel}`;
            return new vscode.Hover(compactHoverCard(title, `${formattedHelp}${formattedHelp ? '\n\n' : ''}${gridTable}`, manualKw, request, choice),
                new vscode.Range(position.line, nativeStart, position.line, nativeEnd));
        }
        let md;
        if (referenceInfo && referenceValue) {
            md = new vscode.MarkdownString(`### $(symbol-field) <span style="color:var(--vscode-textLink-foreground);">**${field.n}**</span>${suggestInfoIcon}${typeLabel}`);
            md.isTrusted = HOVER_TRUST;
            md.supportHtml = true;
            md.supportThemeIcons = true;

            const referenceIndexState = await getReferenceIndexForDocument(document, cancellationToken);
            if (!isCurrent() || referenceIndexState?.unavailable) return null;
            const remoteAnalysis = referenceIndexState?.remote ? await workspaceState.referenceQueryClient.sourceAnalysis({
                rootFile: referenceIndexState.rootFile, scope: referenceIndexState.projectScoped ? 'project' : 'single-file',
                filePath: document.uri.fsPath, line: position.line, mode: 'hover', documentVersion: document.version,
                source: { referenceValue, referenceInfo },
            }, cancellationToken) : null;
            if (!isCurrent()) return null;
            const analysis = referenceIndexState?.remote ? remoteAnalysis?.analysis || {
                state: 'uncertain', definitions: [], reasons: remoteAnalysis?.reasons || ['project-scan-unavailable'],
            } : resolveHoverAnalysis(
                referenceIndexState,
                referenceValue,
                referenceInfo,
                {
                    documentPath: document.uri.fsPath,
                    lineIndex: position.line,
                }
            );
            const themeKind = vscode.window?.activeColorTheme?.kind;
            const tablePreviewKey = buildTablePreviewReferenceKey(
                document.uri.fsPath,
                position.line,
                field.n
            );

            if (!detailed) {
                const preview = buildCompactReferenceHover(analysis, themeKind, {
                    key: tablePreviewKey, view: getTablePreviewViewForReference(tablePreviewKey),
                    filePath: document.uri.fsPath, lineIndex: position.line, character: field.p, endCharacter: field.p + field.w,
                });
                const id = analysis.transformResolution?.resolved ? analysis.transformResolution.effectiveId
                    : analysis.parameterResolution?.resolved ? analysis.parameterResolution.value
                    : ['parameter', 'expression'].includes(referenceValue.kind) ? referenceValue.raw : referenceValue.id;
                const title = `**${inlineSemanticLabel(field.n)}** ${inlineSemanticLabel(String(id ?? rawFieldValue))}${typeLabel}` +
                    (preview.status ? ` · ${preview.status}` : '');
                const body = preview.body || `${formattedHelp}${formattedHelp ? '\n\n' : ''}${gridTable}`;
                const range = new vscode.Range(position.line, nativeStart, position.line, nativeEnd);
                if (preview.body?.includes('data:image/svg+xml;base64,')) {
                    const args = encodeURIComponent(JSON.stringify([request.id]));
                    const fullHelp = buildFieldHelpMarkdown(field, { keyword: helpKeywordName,
                        cardIndex: cardInfo.cardIndex, fieldIndex: card.indexOf(field) });
                    const view = (help: boolean) => new vscode.Hover(compactHoverCard(title,
                        help ? `${fullHelp}${fullHelp ? '\n\n' : ''}${gridTable}` : body, manualKw, request,
                        `[$(${help ? 'graph-line' : 'info'})](command:extension.toggleCurveHover?${args} "${i18n.get(help ? 'hoverShowCurvePreview' : 'hoverShowFieldHelp')}")${preview.actions ? ' &nbsp; ' + preview.actions : ''}`), range);
                    request.curveViews = { preview: view(false), help: view(true), helpShown: false };
                    return request.curveViews.preview;
                }
                return new vscode.Hover(compactHoverCard(title, body, manualKw, request, preview.actions), range);
            }
            md.appendMarkdown(buildReferenceHoverSection({
                fieldName: field.n,
                referenceValue,
                isSignedSwitch: referenceValue.isSignedSwitch,
                analysis,
                themeKind,
                documentPath: document.uri.fsPath,
                tablePreviewContext: {
                    key: tablePreviewKey,
                    view: getTablePreviewViewForReference(tablePreviewKey),
                    filePath: document.uri.fsPath,
                    lineIndex: position.line,
                    character: field.p,
                    endCharacter: field.p + field.w,
                },
                workspaceSearchContext: {
                    filePath: document.uri.fsPath,
                    lineIndex: position.line,
                    character: field.p,
                    documentVersion: document.version,
                    projectRootFile: referenceIndexState && referenceIndexState.projectScoped
                        ? referenceIndexState.rootFile
                        : undefined,
                },
            }));
            const mainDeckContextMarkdown = buildMainDeckContextHoverMarkdown(
                referenceIndexState,
                document.uri.fsPath
            );
            if (mainDeckContextMarkdown) {
                md.appendMarkdown(`\n\n${mainDeckContextMarkdown}`);
            }

            // Manual & columns at the bottom
            md.appendMarkdown(`\n\n---\n\n${helpText}\n\n---\n\n${gridTable}`);
            if (officialChoiceMarkdown) md.appendMarkdown(`\n\n${officialChoiceMarkdown}`);
            if (fieldCardCommentNoticeMarkdown) md.appendMarkdown(`\n\n${fieldCardCommentNoticeMarkdown}`);
            appendManualLinks(md, manualKw, { fieldHoverQuiet: true });
        } else {
            md = new vscode.MarkdownString(`### $(symbol-field) <span style="color:var(--vscode-textLink-foreground);">**${field.n}**</span>${suggestInfoIcon}${typeLabel}${helpText}\n\n---\n\n${gridTable}`);
            md.isTrusted = HOVER_TRUST;
            md.supportHtml = true;
            md.supportThemeIcons = true;
            if (officialChoiceMarkdown) md.appendMarkdown(`\n\n${officialChoiceMarkdown}`);
            if (fieldCardCommentNoticeMarkdown) md.appendMarkdown(`\n\n${fieldCardCommentNoticeMarkdown}`);
            appendManualLinks(md, manualKw, { fieldHoverQuiet: true });
        }

        const conditions = buildControlConditionMarkdown(document, kwLine, [field.n]);
        if (conditions) md.appendMarkdown(`\n\n${conditions}`);
        if (cardInfo.nativeConditions?.length) {
            md.appendMarkdown(`\n\n${cardInfo.nativeConditions.map(value => `\`${value}\``).join(' · ')}`);
        }
        if (nativeParameterMarkdown) md.appendMarkdown(`\n\n---\n\n${nativeParameterMarkdown}`);
        const range = new vscode.Range(position.line, nativeStart, position.line, nativeEnd);
        return new vscode.Hover(md, range);
    }
}

export {
    LsdynaFieldHoverProvider, setHoverObserver,
};
