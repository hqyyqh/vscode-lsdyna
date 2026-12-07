import * as vscode from 'vscode';
import * as path from 'node:path';

const scans = new Map<string, { source: vscode.CancellationTokenSource; root?: string }>();

function stopProjectScan(viewId: string) {
    const job = scans.get(viewId);
    const other = scans.get(viewId === 'lsdynaIncludeTree' ? 'lsdynaKeywordIndex' : 'lsdynaIncludeTree');
    job?.source.cancel();
    if (job?.root && other?.root === job.root) other.source.cancel();
}

export function cancelViewScan(viewId: string) { scans.get(viewId)?.source.cancel(); }

/** Keep cancellation owned by the scan when its view is hidden or collapsed. */
export async function withViewScanProgress<T>(viewId: string, title: string,
    task: (progress: vscode.Progress<{ message?: string; increment?: number }>, token: vscode.CancellationToken) => Promise<T>,
    rootFile?: string): Promise<T> {
    cancelViewScan(viewId);
    const source = new vscode.CancellationTokenSource();
    const root = rootFile && path.resolve(rootFile);
    scans.set(viewId, { source, root: process.platform === 'win32' ? root?.toLowerCase() : root });
    if (viewId === 'lsdynaKeywordIndex') void vscode.commands.executeCommand('setContext', 'lsdynaKeywordIndex.projectScan', !!rootFile);
    void vscode.commands.executeCommand('setContext', `${viewId}.scanRunning`, true);
    try {
        return await vscode.window.withProgress({ location: { viewId }, title }, progress => task(progress, source.token));
    } finally {
        if (scans.get(viewId)?.source === source) {
            scans.delete(viewId);
            void vscode.commands.executeCommand('setContext', `${viewId}.scanRunning`, false);
        }
        source.dispose();
    }
}

export function registerViewScanCancellation(context: vscode.ExtensionContext) {
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.entityReferences.cancel', () => cancelViewScan('lsdynaEntityReferences')),
        vscode.commands.registerCommand('extension.cancelIncludeScan', () => stopProjectScan('lsdynaIncludeTree')),
        vscode.commands.registerCommand('extension.cancelKeywordScan', () => stopProjectScan('lsdynaKeywordIndex')),
        vscode.commands.registerCommand('extension.cancelDocumentKeywordScan', () => {
            if (!scans.get('lsdynaKeywordIndex')?.root) cancelViewScan('lsdynaKeywordIndex');
        }),
    );
    context.subscriptions.push({ dispose() { for (const { source } of scans.values()) source.cancel(); } });
}
