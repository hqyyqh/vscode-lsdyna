import { createCommentFolds, documentFolds } from './commentFolds';
const fs = require('fs');
const vscode = require('vscode');
const i18n = require('../../core/i18n');
const { BlockIndex } = require('../../core/incremental/blockIndex');
let request = 0;
const structures = new WeakMap();

async function applyBatch(batch, lineCount, editor, nativeBatch, uri, token) {
    const selections = batch.map(block => ({
        selectionStartLineNumber: block.startLine + 1, selectionStartColumn: 2,
        positionLineNumber: Math.min(block.endLine + 2, lineCount),
        positionColumn: block.endLine + 1 < lineCount ? 1 : 2147483647,
    }));
    if (editor) {
        // Start after '*' so adjacent keyword selections do not merge at their shared boundary.
        editor.selections = selections.map(s => new vscode.Selection(
            new vscode.Position(s.selectionStartLineNumber - 1, 1),
            new vscode.Position(s.positionLineNumber - 1, s.positionColumn - 1)));
        await vscode.commands.executeCommand('editor.createFoldingRangeFromSelection');
    } else if (nativeBatch) {
        const batchCommands: any[] = [{ command: 'setSelection', args: { selection: selections[0] } }];
        for (const selection of selections.slice(1)) batchCommands.push(
            { command: 'createCursor', args: { position: { lineNumber: selection.selectionStartLineNumber, column: 2 } } },
            { command: '_lastCursorMoveToSelect', args: { position: { lineNumber: selection.positionLineNumber, column: selection.positionColumn } } });
        await vscode.commands.executeCommand('runCommands', { commands: [...batchCommands, 'editor.createFoldingRangeFromSelection'] });
    } else {
        const s = selections[0];
        await vscode.commands.executeCommand('vscode.openWith', uri, 'default', {
            selection: new vscode.Range(s.selectionStartLineNumber - 1, 1, s.positionLineNumber - 1, s.positionColumn - 1),
        });
        if (token.isCancellationRequested) return;
        await vscode.commands.executeCommand('editor.createFoldingRangeFromSelection');
    }
}

async function scanFolds(index, document, uri, comments, options) {
    if (document) return index.buildIndexAsync(document.lineCount, line => {
        const text = document.lineAt(line).text;
        comments.accept(text, line);
        return text;
    }, { shouldCancel: () => options.cancellationToken.isCancellationRequested });
    let diskLines = 0;
    await index.buildIndexFromFile(uri.fsPath, { ...options, onNonMeshLine: comments.accept,
        onScanProgress: (_, lines) => { diskLines = lines; } });
    // A file can end with encrypted text beyond the last keyword.
    index.lineCount = diskLines;
}

/** Manual native ranges also work when a large editor is not synchronized to extensions. */
async function foldKeywordBlock(item, action: 'current' | 'foldAll' | 'unfoldAll' | 'foldComments' | 'unfoldComments' | 'tree' = 'tree') {
    const atCursor = action === 'current';
    const all = !atCursor && action !== 'tree';
    const commentsOnly = action === 'foldComments' || action === 'unfoldComments';
    const unfold = action === 'unfoldAll' || action === 'unfoldComments';
    const occurrence = item?.occurrence;
    if (!all && !atCursor && (!occurrence?.filePath || !Number.isInteger(occurrence.startLine) || occurrence.startLine < 0)) return;
    const generation = ++request;
    const uri = all || atCursor ? vscode.window.tabGroups.activeTabGroup.activeTab?.input?.uri
        : vscode.Uri.file(occurrence.filePath);
    if (!uri || (uri.scheme && uri.scheme !== 'file')) return;
    const warn = key => vscode.window.showWarningMessage(i18n.get(key));
    let restoreCursor;
    try {
        if (!all) await vscode.commands.executeCommand('vscode.openWith', uri, 'default');
        const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
        const current = () => generation === request && vscode.window.tabGroups.activeTabGroup.activeTab === tab &&
            tab?.input?.uri?.toString() === uri.toString();
        if (!current()) return;
        const document = vscode.workspace.textDocuments.find(doc => !doc.isClosed && doc.uri.toString() === uri.toString());
        const editor = vscode.window.activeTextEditor;
        const synchronized = document && editor?.document === document;
        const cursorLine = atCursor && synchronized ? editor.selection.active.line : undefined;
        const nativeCursor = atCursor && !synchronized;
        const config = vscode.workspace.getConfiguration('editor', uri);
        if (!document && config.get('largeFileOptimizations', true)) {
            return warn('keywordFoldLargeFileOptimizations');
        }
        if (!config.get('folding', true)) return warn('keywordFoldDisabled');
        const version = document?.version;
        const provided = synchronized && all && documentFolds.get(document);
        if (provided && provided.version === version && config.get('foldingStrategy', 'auto') === 'auto' &&
            provided.ranges.length <= config.get('foldingMaximumRegions', 5000)) {
            const selectionLines = provided.ranges.filter(range =>
                (range.kind === vscode.FoldingRangeKind.Comment) === commentsOnly).map(range => range.start);
            if (selectionLines.length) await vscode.commands.executeCommand(unfold ? 'editor.unfold' : 'editor.fold',
                { levels: 1, selectionLines });
            return;
        }
        const clean = () => current() && (document
            ? !document.isClosed && document.version === version
            : !vscode.window.tabGroups.all.some(group => group.tabs.some(candidate =>
                candidate.input?.uri?.toString() === uri.toString() && candidate.isDirty)));
        if (!clean()) return warn('keywordFoldChanged');
        const stamp = stat => `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
        const before = document ? null : stamp(await fs.promises.stat(uri.fsPath));
        const cached = structures.get(tab);
        const reusable = cached?.uri === uri.toString() && cached.document === document &&
            cached.version === version && cached.stamp === before;
        const comments = createCommentFolds();
        const index = reusable ? cached.index : new BlockIndex(uri.fsPath);
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Window,
            title: i18n.get('keywordFoldProgress'), cancellable: true }, async (_progress, token) => {
            const options = { cancellationToken: { get isCancellationRequested() { return token.isCancellationRequested || !clean(); } } };
            try {
                // Reuse the scan independently of native range preparation.
                if (!reusable) {
                    await scanFolds(index, document, uri, comments, options);
                }
            } catch (error) {
                if (!options.cancellationToken.isCancellationRequested) throw error;
            }
            if (options.cancellationToken.isCancellationRequested) return;
            if (!clean() || (!document && before !== stamp(await fs.promises.stat(uri.fsPath)))) return warn('keywordFoldChanged');
            const snapshot = reusable ? cached : { uri: uri.toString(), document, version, stamp: before, index, comments: comments.finish(index.blocks, index.lineCount), nativeRangesReady: false };
            structures.set(tab, snapshot);
            // Native fold-up would also collapse indentation parents spanning multiple keyword blocks.
            if (nativeCursor && index.blocks.some(block => block.keywordStartChar > 0)) return warn('keywordFoldCursorIndented');
            // ponytail: manual range removals are not observable; rebuild with Fold All until VS Code exposes range-change events.
            if (nativeCursor && snapshot.nativeRangesReady) {
                if (!clean()) return;
                await vscode.commands.executeCommand('removeSecondaryCursors');
                if (clean()) await vscode.commands.executeCommand('editor.fold', { direction: 'up', levels: Number.MAX_SAFE_INTEGER });
                return;
            }
            const blocks = commentsOnly ? snapshot.comments.concat(index.blocks.filter(block => block.opaqueKind)).sort((a, b) => a.startLine - b.startLine)
                : all || nativeCursor ? index.blocks.filter(block => !block.opaqueKind) : atCursor ? [index.findBlockAtLine(cursorLine)].filter(Boolean)
                : index.blocks.filter(candidate => candidate.startLine === occurrence.startLine &&
                candidate.endLine === occurrence.endLine && candidate.keyword === occurrence.rawKeyword);
            if (!all && !blocks.length) return atCursor ? undefined : warn('keywordFoldChanged');
            const foldable = blocks.filter(block => block.endLine > block.startLine);
            if (!foldable.length) return;
            const setFolded = (fold: boolean) => vscode.commands.executeCommand(fold ? 'editor.fold' : 'editor.unfold',
                { levels: 1, selectionLines: foldable.map(block => block.startLine) });
            if (unfold) return setFolded(false);
            const commands = synchronized ? [] : await vscode.commands.getCommands();
            if (synchronized && commentsOnly) {
                const selections = editor.selections;
                restoreCursor = () => { if (clean()) editor.selections = selections; };
            }
            if (nativeCursor || (commentsOnly && !synchronized && commands.includes('editor.action.setSelectionAnchor'))) {
                if (!['editor.action.setSelectionAnchor', 'editor.action.goToSelectionAnchor', 'editor.action.cancelSelectionAnchor']
                    .every(command => commands.includes(command))) return warn('keywordFoldCursorUnavailable');
                if (!clean()) return;
                await vscode.commands.executeCommand('removeSecondaryCursors');
                if (!clean()) return;
                await vscode.commands.executeCommand('editor.action.setSelectionAnchor');
                restoreCursor = async () => {
                    if (!current()) return;
                    if (clean()) await vscode.commands.executeCommand('editor.action.goToSelectionAnchor');
                    if (current()) await vscode.commands.executeCommand('editor.action.cancelSelectionAnchor');
                };
            }
            // ponytail: native multi-cursor commands are version-dependent; use single ranges if unavailable.
            const nativeBatch = ['runCommands', 'setSelection', 'createCursor', '_lastCursorMoveToSelect']
                .every(command => commands.includes(command));
            const batchSize = synchronized || nativeBatch
                ? Math.max(1, Math.min(128, config.get('multiCursorLimit', 10000))) : 1;
            for (let offset = 0; offset < foldable.length; offset += batchSize) {
                if (options.cancellationToken.isCancellationRequested) return;
                if (!document && before !== stamp(await fs.promises.stat(uri.fsPath))) return warn('keywordFoldChanged');
                if (options.cancellationToken.isCancellationRequested) return;
                const batch = foldable.slice(offset, offset + batchSize);
                await applyBatch(batch, index.lineCount, synchronized ? editor : null, nativeBatch, uri, options.cancellationToken);
            }
            if (options.cancellationToken.isCancellationRequested) return;
            if (!document && before !== stamp(await fs.promises.stat(uri.fsPath))) return warn('keywordFoldChanged');
            if (options.cancellationToken.isCancellationRequested) return;
            if (action === 'foldAll' || nativeCursor) snapshot.nativeRangesReady = true;
            if (restoreCursor) {
                await setFolded(false);
                await restoreCursor(); restoreCursor = undefined;
                if (options.cancellationToken.isCancellationRequested) return;
                // Restoring a cursor inside a hidden span reveals it. Fold from the restored position.
                if (commentsOnly) return setFolded(true);
                await vscode.commands.executeCommand('editor.fold', { direction: 'up', levels: Number.MAX_SAFE_INTEGER });
            }
            if (action === 'foldAll' && !synchronized && !options.cancellationToken.isCancellationRequested) await vscode.commands.executeCommand('vscode.openWith', uri, 'default', {
                selection: new vscode.Range(0, 0, 0, 0),
            });
        });
    } catch (error) {
        if (error?.name !== 'CancellationError' && error?.code !== 'CANCELLED') await warn('keywordFoldFailed');
    } finally {
        if (restoreCursor) await restoreCursor();
    }
}

module.exports = {
    foldKeywordBlock,
    foldAllKeywordBlocks: () => foldKeywordBlock(undefined, 'foldAll'),
    foldKeywordAtCursor: () => foldKeywordBlock(undefined, 'current'),
    unfoldAllKeywordBlocks: () => foldKeywordBlock(undefined, 'unfoldAll'),
    foldComments: () => foldKeywordBlock(undefined, 'foldComments'),
    unfoldComments: () => foldKeywordBlock(undefined, 'unfoldComments'),
};
