import { HEADER_SCAN_LINES } from '../presentation/fieldEvidence';
import { pendingField, prepareEditLine } from './editContext';
import {
    getLsdynaConfigurationValue,
} from '../configuration';
import {
    autoIndentEditBarriers, findNextDataLineInKeywordBlock, getCardFieldsForLine, isFieldHeaderCommentLine,
    notifyUnsafeFormatOnce,
} from '../hover/completion';
import {
    canApplyDocumentEdit, getFieldData, isDocumentReadonlyForAutomaticEdit, isKeywordLineText,
} from '../workspace';
import {
    isActiveLsdynaSemanticLocation,
} from '../presentation/documentPresentation';
import {
    shouldPreserveTextCardLine,
} from './cardMaintenance';
import {
    fieldContextForLine,
} from '../navigation/parameterContext';
const vscode = require('vscode');
const documentEditGuard = require('../../services/documentEditGuard');
const { classifyKeywordLine, isKeywordCommentLine } = require('../../../core/parser/keywordLine');
const {
    extractSmartTokens, planAlignedLine, alignLineText, planAutomaticAlignment, hasDeclaredDefault,
    canOmitTrailingFields, parseTabValueOrder, analyzeTabLineInterpretation, valueOrderFieldIndexAtCaret,
} = require('../../../core/edit/cardLineAlignment');

const lineFormattingState = {
    vimOwnsEditorInput: false,
};

function isVimEnabledInWindow() {
    // getExtension only sees this host. Vim's published setting also exists
    // when Vim runs in the UI host and DynaSense runs in the workspace host.
    // Inspect the contributed default: a saved user preference survives disabling Vim.
    return !!vscode.extensions.getExtension('vscodevim.vim') ||
        typeof vscode.workspace.getConfiguration('vim').inspect?.('useSystemClipboard')?.defaultValue === 'boolean';
}

async function handleEnterIndentationRemoval(event) {
    if (lineFormattingState.vimOwnsEditorInput) return;
    if (event.document.languageId !== 'lsdyna') return;
    if (
        getLsdynaConfigurationValue(
            'clearAutoIndentOnEnter',
            false,
            event.document.uri,
        ) !== true
    ) return;
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document !== event.document) return;

    const editIsCurrent = documentEditGuard.createDocumentEditGuard(event.document, editor);
    const changes = Array.isArray(event.contentChanges) ? event.contentChanges : [];
    if (changes.length === 0) return;

    const sorted = [...changes].sort((left, right) => {
        const lineDelta = left.range.start.line - right.range.start.line;
        return lineDelta || left.range.start.character - right.range.start.character;
    });
    const candidates = [];
    let cumulativeLineDelta = 0;

    for (const change of sorted) {
        const match = change.rangeLength === 0 && String(change.text || '').match(/^\r?\n([ \t]+)$/);
        if (!match) {
            if (changes.length > 1) return;
            continue;
        }

        const indentation = match[1];
        const nextLineNum = change.range.start.line + cumulativeLineDelta + 1;
        const replacedLineCount = change.range.end.line - change.range.start.line;
        const insertedLineCount = (String(change.text).match(/\n/g) || []).length;
        cumulativeLineDelta += insertedLineCount - replacedLineCount;

        try {
            if (event.document.lineAt(nextLineNum).text !== indentation) {
                if (changes.length > 1) return;
                continue;
            }
        } catch (_) {
            return;
        }
        candidates.push({ line: nextLineNum, length: indentation.length });
    }

    if (candidates.length === 0 || (changes.length > 1 && candidates.length !== changes.length)) return;

    let release;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    autoIndentEditBarriers.set(event.document, barrier);
    try {
        if (!await canApplyDocumentEdit(event.document, editIsCurrent) || lineFormattingState.vimOwnsEditorInput) return;
        await editor.edit(editBuilder => {
            for (const candidate of candidates) {
                editBuilder.delete(new vscode.Range(
                    candidate.line, 0,
                    candidate.line, candidate.length,
                ));
            }
        }, { undoStopBefore: false, undoStopAfter: false });
    } catch (err) {
        console.error('[lsdyna] Failed to clear auto indent spaces:', err);
    } finally {
        if (autoIndentEditBarriers.get(event.document) === barrier) autoIndentEditBarriers.delete(event.document);
        release();
    }
}

function getPathEntryRange(document, lineNum, kwLine) {
    let start = lineNum;
    while (start > kwLine + 1) {
        const prevText = document.lineAt(start - 1).text.trim();
        if (isKeywordLineText(prevText) || prevText.startsWith('$')) {
            break;
        }
        if (prevText.endsWith(' +')) {
            start--;
        } else {
            break;
        }
    }

    let end = lineNum;
    while (end < document.lineCount - 1) {
        const curText = document.lineAt(end).text.trim();
        if (curText.endsWith(' +')) {
            const nextText = document.lineAt(end + 1).text.trim();
            if (isKeywordLineText(nextText) || nextText.startsWith('$')) {
                break;
            }
            end++;
        } else {
            break;
        }
    }

    return { start, end };
}

function splitIncludePathEntry(fullPath) {
    if (fullPath.length > 236) {
        return { status: 'tooLong', maxLength: 236, actualLength: fullPath.length };
    }
    if (fullPath.length <= 80) return { status: 'unchanged', lines: [fullPath] };
    if (fullPath.length <= 156) {
        return { status: 'formatted', lines: [
            fullPath.slice(0, 78) + ' +',
            fullPath.slice(78)
        ] };
    }
    return { status: 'formatted', lines: [
        fullPath.slice(0, 78) + ' +',
        fullPath.slice(78, 156) + ' +',
        fullPath.slice(156)
    ] };
}

function isIncludeFileKeyword(kwText) {
    const upper = String(kwText || '').trim().toUpperCase();
    return upper.startsWith('*INCLUDE') && !upper.startsWith('*INCLUDE_PATH');
}

function isSingleEightyColumnCard(cardFields) {
    return Array.isArray(cardFields) &&
        cardFields.length === 1 &&
        Number(cardFields[0]?.w) === 80;
}

async function formatPathEntryIfNeeded(document, lineNum, kwLine) {
    const editIsCurrent = documentEditGuard.createDocumentEditGuard(document);
    if (!await canApplyDocumentEdit(document, editIsCurrent) || lineFormattingState.vimOwnsEditorInput) return;
    if (!isActiveLsdynaSemanticLocation(
        document,
        { line: lineNum, character: document.lineAt(lineNum).text.length },
        { requireLiveSnapshot: true },
    )) return;
    const edit = createPathEntryFormatEdit(document, lineNum, kwLine);
    const result = edit.result;
    if (result.status === 'tooLong' || !edit.range) return result;

    isFormattingLine = true;
    try {
        const editor = vscode.window.activeTextEditor;
        if (editor && editor.document === document) {
            await editor.edit(editBuilder => {
                editBuilder.replace(edit.range, edit.newText);
            }, { undoStopBefore: false, undoStopAfter: false });
        } else {
            const workspaceEdit = new vscode.WorkspaceEdit();
            workspaceEdit.replace(document.uri, edit.range, edit.newText);
            await vscode.workspace.applyEdit(workspaceEdit);
        }
    } catch (err) {
        console.error('Error formatting path entry:', err);
    } finally {
        isFormattingLine = false;
    }
    return result;
}

function createPathEntryFormatEdit(document, lineNum, kwLine) {
    const range = getPathEntryRange(document, lineNum, kwLine);
    const lines = [];
    for (let i = range.start; i <= range.end; i++) {
        lines.push(document.lineAt(i).text);
    }

    const parts = [];
    for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.endsWith(' +')) {
            parts.push(trimmed.slice(0, -2));
        } else {
            parts.push(trimmed);
        }
    }

    const fullPath = parts.join('');
    const result = splitIncludePathEntry(fullPath);
    if (result.status === 'tooLong') return { result };
    const newLines = result.lines;

    const newText = newLines.join('\n');
    const oldText = lines.join('\n');

    if (newText === oldText) return { result };

    const endLineText = document.lineAt(range.end).text;
    return {
        result,
        range: new vscode.Range(
            new vscode.Position(range.start, 0),
            new vscode.Position(range.end, endLineText.length)
        ),
        newText,
    };
}

let isFormattingLine = false;

let formatLineErrorObserverForTesting = null;

function setFormatLineErrorObserverForTesting(observer) {
    formatLineErrorObserverForTesting = typeof observer === 'function' ? observer : null;
}

function matchesConfiguredReadonlyPattern(document, settingName) {
    return documentEditGuard.matchesConfiguredReadonlyPattern(document, settingName, vscode);
}

async function formatLineIfNeeded(document, lineNum) {
    const current = documentEditGuard.createDocumentEditGuard(document);
    if (isFormattingLine || lineNum >= document.lineCount || lineNum < 0) return;
    if (await isDocumentReadonlyForAutomaticEdit(document)) return;
    if (!current() || isFormattingLine || lineFormattingState.vimOwnsEditorInput) return;
    const text = document.lineAt(lineNum).text;
    const isFieldHeaderLine = isFieldHeaderCommentLine(text);
    if (((isFieldHeaderLine && lineNum >= HEADER_SCAN_LINES) || pendingField(document, lineNum)) && !await prepareEditLine(document, lineNum, current)) return;
    if (!current() || isFormattingLine || lineFormattingState.vimOwnsEditorInput) return;
    if (!isActiveLsdynaSemanticLocation(
        document,
        { line: lineNum, character: document.lineAt(lineNum).text.length },
        { requireLiveSnapshot: true },
    )) return;

    const trimmed = text.trimStart();

    // Skip keywords
    if (isKeywordLineText(text)) return;
    if (shouldPreserveTextCardLine(document, lineNum)) return;
    const isCommentLine = trimmed.startsWith('$');
    if (isCommentLine && !isFieldHeaderLine) return;

    const fieldContext = fieldContextForLine(document, lineNum, getFieldData());
    const kwLine = fieldContext.status === 'resolved' ? fieldContext.context.keywordLine : null;

    if (kwLine !== null) {
        const kwText = classifyKeywordLine(document.lineAt(kwLine).text).normalizedKeyword;
        if (kwText.startsWith('*PARAMETER')) return;
        if (!isCommentLine && (kwText === '*INCLUDE_PATH' || kwText === '*INCLUDE_PATH_RELATIVE')) {
            await formatPathEntryIfNeeded(document, lineNum, kwLine);
            return;
        }
        if (!trimmed.startsWith('$') && isIncludeFileKeyword(kwText)) {
            const cardFields = getCardFieldsForLine(document, lineNum);
            if (isSingleEightyColumnCard(cardFields)) {
                await formatPathEntryIfNeeded(document, lineNum, kwLine);
                return;
            }
        }
    }

    const targetLineNum = isFieldHeaderLine ? await findNextDataLineInKeywordBlock(document, lineNum + 1, current) : lineNum;
    if (targetLineNum === null) return;
    if (targetLineNum !== lineNum && pendingField(document, targetLineNum) &&
        !await prepareEditLine(document, targetLineNum, current)) return;
    if (!current() || isFormattingLine || lineFormattingState.vimOwnsEditorInput) return;
    const cardFields = getCardFieldsForLine(document, targetLineNum);
    if (!cardFields || cardFields.length === 0) return;

    const alignment = planAutomaticAlignment(text, cardFields, isFieldHeaderLine);
    if (alignment.status === 'unsafe') {
        notifyUnsafeFormatOnce(document);
        return;
    }
    const alignedText = alignment.text;
    if (text === alignedText) return;

    isFormattingLine = true;
    try {
        const editor = vscode.window.activeTextEditor;
        if (!editor) return;
        if (editor.document === document) {
            // A TextEditor proxy can remain addressable while VS Code is closing
            // its view. Calling edit() on that stale proxy throws
            // "Illegal argument: TextEditor"; revalidate visibility immediately
            // before committing the automatic write.
            if (
                'viewColumn' in editor &&
                (
                    editor.viewColumn === undefined ||
                    !vscode.window.visibleTextEditors.includes(editor)
                )
            ) {
                return;
            }
            const range = new vscode.Range(
                new vscode.Position(lineNum, 0),
                new vscode.Position(lineNum, text.length)
            );
            await editor.edit(editBuilder => {
                editBuilder.replace(range, alignedText);
            }, { undoStopBefore: false, undoStopAfter: false });
        } else {
            const edit = new vscode.WorkspaceEdit();
            const range = new vscode.Range(
                new vscode.Position(lineNum, 0),
                new vscode.Position(lineNum, text.length)
            );
            edit.replace(document.uri, range, alignedText);
            await vscode.workspace.applyEdit(edit);
        }
    } catch (err) {
        if (formatLineErrorObserverForTesting) {
            formatLineErrorObserverForTesting(err);
        }
        console.error('Error formatting line:', err);
    } finally {
        isFormattingLine = false;
    }
}

export {
    createPathEntryFormatEdit, formatLineErrorObserverForTesting, formatLineIfNeeded,
    formatPathEntryIfNeeded, getPathEntryRange, handleEnterIndentationRemoval, isFormattingLine,
    isIncludeFileKeyword, isSingleEightyColumnCard, isVimEnabledInWindow, lineFormattingState,
    matchesConfiguredReadonlyPattern, setFormatLineErrorObserverForTesting, splitIncludePathEntry,
};
