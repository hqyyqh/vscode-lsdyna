const vscode = require('vscode');
const i18n = require('../../core/i18n');
const keywordSchema = require('../../core/keywordSchema');
const { classifyKeywordLine } = require('../../core/parser/keywordLine');
import { planLsdynaFormatting, mapPositionThroughFormattingEdits } from './lsdynaFormatting';

export function createFormatSelectionCommand({
    getLsdynaConfigurationValue,
    getFileIndexForDocument,
    getFieldData,
    planAutomaticAlignment,
    splitIncludePathEntry,
    getOpaqueCommentLocation,
    notifyUnsafeFormatOnce,
    isDocumentReadonlyForAutomaticEdit,
}) {
    return async (lineNumArg?: number) => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) return;
        const document = editor.document;
        const capturedVersion = document.version;
        const capturedUri = document.uri?.toString?.() || document.uri?.fsPath || '';
        const capturedSelections = Array.from(editor.selections || []) as any[];
        const stillValid = () => {
            const active = vscode.window.activeTextEditor;
            const currentUri = document.uri?.toString?.() || document.uri?.fsPath || '';
            return active === editor &&
                active?.document === document &&
                document.version === capturedVersion &&
                currentUri === capturedUri;
        };

        if (
            document.languageId !== 'lsdyna' ||
            document.isUntitled === true ||
            (document.uri?.scheme && document.uri.scheme !== 'file')
        ) return;
        if (await isDocumentReadonlyForAutomaticEdit(document)) return;
        if (!stillValid()) return;

        const ignoredKeywords = getLsdynaConfigurationValue(
            'ignoreFormattingKeywords',
            [],
            document.uri,
        ) || [];
        const shouldSkipKeyword = keywordText => {
            const upper = String(keywordText || '').trim().toUpperCase();
            return ignoredKeywords.some(prefix => upper.startsWith(String(prefix).toUpperCase()));
        };

        const plan = await planLsdynaFormatting({
            document,
            selections: capturedSelections,
            lineArgument: typeof lineNumArg === 'number' ? lineNumArg : undefined,
            fileIndex: getFileIndexForDocument(document),
        }, {
            classifyKeywordLine,
            resolveCard: ({
                lineNum,
                keywordLine,
                dataLineOrdinal,
                observedDataLines,
                globalInputFormat,
                readLine,
            }) => keywordSchema.getCardInfoForDocumentLine(
                document,
                lineNum,
                getFieldData(),
                {
                    keywordLine,
                    dataLineOrdinal,
                    observedDataLines,
                    globalInputFormat,
                    readLine,
                    cellEdit: true,
                },
            ),
            alignLine: planAutomaticAlignment,
            splitIncludePathEntry,
            shouldSkipKeyword,
            isStillValid: stillValid,
            resolveOpaqueState: position => getOpaqueCommentLocation(
                document,
                position,
                { requireLiveSnapshot: true },
            ).state,
        });

        if (plan.status === 'rejected') {
            if (plan.reason === 'unsafe-line') notifyUnsafeFormatOnce(document);
            if (plan.reason !== 'cancelled') {
                const reasonText = require('../../core/userFacingReason').userFacingReason(plan.reason, i18n.getLanguage() === 'zh-cn' ? 'zh' : 'en');
                vscode.window.setStatusBarMessage(i18n.get('formatSelectionRejected', reasonText), 6000);
            }
            return;
        }
        if (!stillValid() || plan.edits.length === 0) return;

        const mappedSelections = capturedSelections.map(selection => {
            const anchor = mapPositionThroughFormattingEdits(
                selection.anchor || selection.start,
                plan.edits,
            );
            const active = mapPositionThroughFormattingEdits(
                selection.active || selection.end,
                plan.edits,
            );
            return new vscode.Selection(
                new vscode.Position(anchor.line, anchor.character),
                new vscode.Position(active.line, active.character),
            );
        });

        const applied = await editor.edit(editBuilder => {
            for (const edit of plan.edits) {
                editBuilder.replace(
                    new vscode.Range(
                        edit.startLine,
                        edit.startCharacter,
                        edit.endLine,
                        edit.endCharacter,
                    ),
                    edit.newText,
                );
            }
        });
        if (!applied) {
            vscode.window.setStatusBarMessage(i18n.get('formatSelectionApplyFailed'), 6000);
            return;
        }
        if (vscode.window.activeTextEditor === editor && editor.document === document) {
            editor.selections = mappedSelections;
        }
    };
}
