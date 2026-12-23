import * as vscode from 'vscode';
import { createDocumentReadGuard } from '../workspace';
import { getScopedParameterAtCursor } from './parameterNavigation';
import { renameParameter } from './renameParameter';
const i18n = require('../../../core/i18n');

type ParameterTarget = { uri: string; version: number; line: number; character: number; name: string };
export async function targetParameter(targets: ParameterTarget[], action: 'rename' | 'references' | 'definition') {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !Array.isArray(targets) || !targets.length || !['rename', 'references', 'definition'].includes(action)) return;
    const target = targets.length === 1 ? targets[0] : (await vscode.window.showQuickPick(
        targets.map(t => ({ label: t.name, target: t })), { title: i18n.get('renamePickParameter') }))?.target;
    if (!target) return;
    const doc = editor.document;
    const current = () => vscode.window.activeTextEditor === editor && typeof target.uri === 'string' &&
        doc.uri.toString() === vscode.Uri.parse(target.uri).toString() &&
        !doc.isClosed && target.version === doc.version;
    if (current() && Number.isInteger(target.line) && target.line >= 0 && target.line < doc.lineCount &&
        Number.isInteger(target.character) && target.character >= 0 && target.character < doc.lineAt(target.line).text.length) {
        const position = new vscode.Position(target.line, target.character);
        if (action === 'rename') return renameParameter(position, target);
        const param = await getScopedParameterAtCursor(doc, position, current);
        if (current() && param?.name === target.name) {
            if (action === 'references') return vscode.commands.executeCommand('editor.action.findReferences', doc.uri, position);
            editor.selection = new vscode.Selection(position, position);
            return vscode.commands.executeCommand('editor.action.revealDefinition');
        }
    }
    void vscode.window.showWarningMessage(i18n.get('renameTargetChanged'));
}

export function registerParameterMenu(context: vscode.ExtensionContext) {
    let revision = 0, shown = false;
    const refresh = async () => {
        const editor = vscode.window.activeTextEditor, id = ++revision;
        const doc = editor?.document;
        let available = false;
        if (doc?.languageId === 'lsdyna' && doc.uri.scheme === 'file') {
            const at = editor.selection.active;
            const valid = createDocumentReadGuard(doc);
            const current = () => id === revision && valid();
            available = !!await getScopedParameterAtCursor(doc, at, current, true).catch(() => null) && current();
        }
        if (id !== revision || shown === available) return;
        shown = available;
        await vscode.commands.executeCommand('setContext', 'lsdyna.parameterAtCursor', available);
    };
    context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(refresh),
        vscode.window.onDidChangeTextEditorSelection(refresh),
        vscode.workspace.onDidChangeTextDocument(e => {
            if (e.contentChanges.length && e.document === vscode.window.activeTextEditor?.document) void refresh();
        }));
    void refresh();
}
