import {
    isDocumentReadonlyForAutomaticEdit, isLsdynaFile,
} from '../workspace';
import {
    getOpaqueCommentLocation,
} from '../presentation/documentPresentation';
const {
    planLineCommentToggle: planLineCommentTogglePure,
    LINE_COMMENT_TOGGLE_LIMITS,
} = require('../../../core/edit/lineCommentToggle');
const vscode = require('vscode');
const i18n = require('../../../core/i18n');
const {
    isColumnZeroKeywordBoundary,
    classifyInlineCommentedKeyword,
    resolveOpaqueLocationFromBlocks,
    resolveOpaqueLocationBounded,
} = require('../../../core/parser/opaqueCommentRange');
const { classifyOpaqueCommentDirective } = require('../../../core/parser/opaqueCommentRange');

// --- LS-DYNA line comment toggle (column-0 $) ---
//
// VS Code's built-in editor.action.commentLine inserts the lineComment symbol
// before the first non-whitespace character. LS-DYNA requires the $ marker at
// the very first column of the line, so a dedicated command takes over Ctrl+/ in
// lsdyna editors and toggles a single $ at character index 0. The pure planner
// below is exported via _internals for unit testing.

/**
 * Plan a column-0 $ line-comment toggle for a set of lines.
 *
 * @param {Array<{line:number,text:string}>} lineEntries - Lines to consider.
 * @returns {{mode:'comment'|'uncomment'|'noop', edits:Array<{line:number,type:'insert'|'delete'}>}}
 *   comment  -> insert $ at column 0 of each uncommented line
 *   uncomment-> delete the single column-0 $ of each $-prefixed line
 *   noop     -> nothing eligible to toggle
 */
function planLineCommentToggle(lineEntries) {
    return planLineCommentTogglePure(lineEntries);
}

/**
 * Toggle a column-0 $ line comment in lsdyna documents. Multi-line, multi-cursor
 * and overlapping selections are planned into a single atomic editor.edit so one
 * Ctrl+Z fully restores the document. Non-lsdyna documents fall through to VS
 * Code's built-in editor.action.commentLine to preserve default behavior.
 */
async function handleLineCommentToggle(editor) {
    if (!editor) return;
    const document = editor.document;
    if (!document || document.isClosed) return;
    if (!isLsdynaFile(document)) {
        return vscode.commands.executeCommand('editor.action.commentLine');
    }
    // Snapshot selections before the edit to build the deduplicated line set. We
    // deliberately do NOT rewrite selections afterwards: VS Code's editor.edit
    // already advances a caret at an insert point and tracks a deletion, so the
    // caret stays on the same original character (mirroring built-in comment
    // line). A rejected edit (read-only / stale) applies nothing and advances
    // nothing, so failing closed needs no manual selection fix-up — which also
    // avoids the double-shift that re-reading selections after the edit caused.
    const selectionsBefore: any[] = Array.from(editor.selections || []) as any[];
    const capturedVersion = Number.isInteger(document.version) ? document.version : null;
    const capturedUri = document.uri?.toString?.() || document.uri?.fsPath || '';
    const capturedSelections = selectionsBefore.map(selection => ({
        start: { line: selection.start.line, character: selection.start.character },
        end: { line: selection.end.line, character: selection.end.character },
        isEmpty: selection.isEmpty,
    }));
    const sameSelections = () => {
        const current = editor.selections || [];
        if (current.length !== capturedSelections.length) return false;
        return current.every((selection, index) => {
            const expected = capturedSelections[index];
            return selection.start.line === expected.start.line
                && selection.start.character === expected.start.character
                && selection.end.line === expected.end.line
                && selection.end.character === expected.end.character;
        });
    };
    const snapshotIsCurrent = () => {
        const currentUri = document.uri?.toString?.() || document.uri?.fsPath || '';
        return editor.document === document
            && !document.isClosed
            && (capturedVersion === null || document.version === capturedVersion)
            && currentUri === capturedUri
            && sameSelections();
    };
    if (await isDocumentReadonlyForAutomaticEdit(document)) return false;
    if (!snapshotIsCurrent()) return false;

    const lineNumbers = [];
    const seen = new Set();
    for (const selection of selectionsBefore) {
        const excludesEndLine = (
            !selection.isEmpty &&
            selection.end.character === 0 &&
            selection.end.line > selection.start.line
        );
        const endLine = selection.end.line - (excludesEndLine ? 1 : 0);
        for (let lineNum = selection.start.line; lineNum <= endLine; lineNum++) {
            if (!seen.has(lineNum)) {
                seen.add(lineNum);
                lineNumbers.push(lineNum);
                if (seen.size > LINE_COMMENT_TOGGLE_LIMITS.maxSelectedLines) {
                    vscode.window.setStatusBarMessage(i18n.get('commentToggleRejected'), 2200);
                    return false;
                }
            }
        }
    }
    lineNumbers.sort((a, b) => a - b);
    let fallbackReads = 0;
    const lineEntries = lineNumbers.map(line => {
        const text = document.lineAt(line).text;
        let kind;
        if (classifyInlineCommentedKeyword(text)) {
            kind = 'disabled-keyword';
        } else if (classifyOpaqueCommentDirective(text)) {
            kind = 'opaque-control';
        } else {
            const location = getOpaqueCommentLocation(
                document,
                { line, character: text.length },
                {
                    requireLiveSnapshot: true,
                    readLine: index => {
                        fallbackReads++;
                        if (fallbackReads > 4096) throw new Error('fallback-read-limit');
                        return document.lineAt(index).text;
                    },
                },
            );
            if (location.state === 'unknown') kind = 'unknown';
            else if (location.state === 'opaque') kind = 'opaque-body';
            else if (/^\*[A-Za-z0-9_]/.test(text)) kind = 'keyword';
            else if (/^[ \t]*\$#/.test(text)) kind = 'field-header';
            else if (/^[ \t]*$/.test(text)) kind = 'blank';
            else if (text.startsWith('$')) kind = 'line-comment';
            else kind = 'code';
        }
        return { line, text, kind };
    });

    const plan = planLineCommentToggle(lineEntries);
    if (plan.status === 'rejected') {
        vscode.window.setStatusBarMessage(
            plan.reason === 'opaque-state-unknown'
                ? i18n.get('commentToggleOpaqueUnknown')
                : i18n.get('commentToggleRejected'),
            2200,
        );
        return false;
    }
    if (plan.status === 'noop' || plan.edits.length === 0) return;

    if (!snapshotIsCurrent()) return false;

    try {
        const applied = await editor.edit(editBuilder => {
            for (const edit of plan.edits) {
                if (edit.type === 'insert') {
                    editBuilder.insert(new vscode.Position(edit.line, 0), '$');
                } else if (edit.type === 'delete') {
                    editBuilder.delete(new vscode.Range(edit.line, 0, edit.line, 1));
                } else if (edit.type === 'insert-keyword-comment') {
                    editBuilder.insert(new vscode.Position(edit.line, 0), '*COMMENT ');
                } else if (edit.type === 'delete-keyword-comment') {
                    editBuilder.delete(new vscode.Range(
                        edit.line,
                        0,
                        edit.line,
                        edit.endCharacter,
                    ));
                }
            }
        });
        if (!applied) return false;
        return true;
    } catch (err) {
        // An edit failure rejects the promise; nothing was applied. Fail closed
        // with no partial write.
        return false;
    }
}

export {
    handleLineCommentToggle, planLineCommentToggle,
};
