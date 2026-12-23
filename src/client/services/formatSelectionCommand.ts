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
    resolveFieldLocation, resolveFieldContextAsync, prepareHeader, knownInputFormat,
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
                currentUri === capturedUri && !document.isClosed;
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

        const token = { get isCancellationRequested() { return !stillValid(); } };
        const locate = line => resolveFieldLocation(document, { line, character: document.lineAt(line).text.length }, token);
        const plan = await planLsdynaFormatting({
            document,
            selections: capturedSelections,
            lineArgument: typeof lineNumArg === 'number' ? lineNumArg : undefined,
            fileIndex: getFileIndexForDocument(document),
        }, {
            classifyKeywordLine,
            resolveCard: args => keywordSchema.getCardInfoForDocumentLine(document, args.lineNum, getFieldData(),
                { ...args, cellEdit: true }),
            locate,
            resolveDeepCard: async (line, keywordLine) => {
                const location = await locate(line);
                if (location.status !== 'resolved' || location.keywordLine !== keywordLine) return;
                const schema = getFieldData();
                const result = await resolveFieldContextAsync(document, line, schema, { location, cancellationToken: token });
                if (result.status !== 'resolved') return;
                return keywordSchema.resolveCardFromContext(result.context, schema, null, 'cell-edit').cardInfo || null;
            },
            headerMode: async () => await prepareHeader(document, stillValid) ? knownInputFormat(document) : null,
            alignLine: planAutomaticAlignment,
            splitIncludePathEntry,
            shouldSkipKeyword,
            isStillValid: stillValid,
        });

        // VS Code can echo earlier programmatic selections while the scan runs.
        // Check the final selection immediately before publishing or applying the plan.
        if (!stillValid()) return;
        const selections = editor.selections || [];
        const same = (a, b) => a.line === b.line && a.character === b.character;
        if (capturedSelections.length !== selections.length ||
            !capturedSelections.every((s, i) => s === selections[i] ||
                (same(s.anchor || s.start, selections[i].anchor || selections[i].start) &&
                    same(s.active || s.end, selections[i].active || selections[i].end)))) return;
        if (plan.status === 'rejected') {
            if (plan.reason === 'unsafe-line') notifyUnsafeFormatOnce(document);
            if (plan.reason !== 'cancelled') {
                const reasonText = require('../../core/userFacingReason').userFacingReason(plan.reason, i18n.getLanguage() === 'zh-cn' ? 'zh' : 'en');
                vscode.window.setStatusBarMessage(i18n.get('formatSelectionRejected', reasonText), 6000);
            }
            return;
        }
        if (plan.edits.length === 0) return;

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
