'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const { hashFile } = require('../../../support/editor-safety/fileOracle.js');
const {
    workspaceRoot,
    openFixture,
    activatedExtensionModule,
    waitForAssertion,
} = require('./fixtures');

async function assertEntityReferencesWebviewActivatesAndQueries() {
    const commands = await vscode.commands.getCommands(true);
    for (const command of [
        'extension.queryLsdynaEntityId',
        'extension.entityReferences.refresh',
        'lsdynaEntityReferences.focus',
    ]) {
        assert.ok(commands.includes(command), `Missing object-reference command: ${command}`);
    }

    await openFixture('comment-curve.key');
    await vscode.commands.executeCommand('lsdynaEntityReferences.focus');
    const result = await vscode.commands.executeCommand(
        'extension.queryLsdynaEntityId',
        { targetKind: 'curve', id: 3 },
    );
    assert.ok(result, 'Object-reference command did not return a query result');
    assert.ok(['exact', 'complete', 'ambiguous'].includes(result.state), JSON.stringify(result.reasons));
    assert.ok(
        result.locations.some(location =>
            location.role === 'definition' && location.keyword === '*DEFINE_CURVE'
        ),
        'Object-reference Webview query did not resolve the curve definition',
    );
}

async function assertLargeFileCustomEditorOpensReadonly() {
    const filePath = path.join(workspaceRoot, 'large-file-viewer.key');
    const uri = vscode.Uri.file(filePath);
    const descriptor = fs.openSync(filePath, 'w');
    const header = Buffer.from([
        '*KEYWORD',
        '*PART',
        'Large file viewer fixture',
        '   2000101   2000101   2000101',
        '*MAT_ELASTIC',
        '   2000101',
        '',
    ].join('\n'), 'utf8');
    const chunk = Buffer.from(`${'$ large-file-viewer fixture'.padEnd(79)}\n`.repeat(8192), 'utf8');
    try {
        fs.writeSync(descriptor, header);
        while (fs.fstatSync(descriptor).size < 50 * 1024 * 1024) fs.writeSync(descriptor, chunk);
    } finally {
        fs.closeSync(descriptor);
    }
    const before = fs.statSync(filePath);
    const beforeSha256 = await hashFile(filePath);
    assert.ok(before.size >= 50 * 1024 * 1024);
    assert.ok(!vscode.workspace.textDocuments.some(document => document.uri.fsPath === filePath));

    try {
        const opened = await vscode.commands.executeCommand(
            'extension.openLsdynaLargeFileViewer',
            uri,
        );
        assert.strictEqual(opened, true);
        await waitForAssertion(() => {
            const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
            assert.strictEqual(input?.viewType, 'lsdyna.largeFileViewer');
            assert.strictEqual(path.resolve(input?.uri?.fsPath).toLowerCase(), path.resolve(filePath).toLowerCase());
        });
        assert.ok(!vscode.workspace.textDocuments.some(document => document.uri.fsPath === filePath));

        await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
        const after = fs.statSync(filePath);
        assert.strictEqual(after.size, before.size);
        assert.strictEqual(await hashFile(filePath), beforeSha256, 'Readonly viewer changed source bytes');
    } finally {
        if (vscode.window.tabGroups.activeTabGroup.activeTab?.input?.viewType ===
            'lsdyna.largeFileViewer') {
            await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
        }
        fs.rmSync(filePath, { force: true });
        // A cancelled background reader can briefly leave a Windows delete-pending
        // entry. Do not feed that transient fixture into the next byte snapshot.
        await waitForAssertion(() => assert.ok(!fs.readdirSync(workspaceRoot).includes(path.basename(filePath))));
    }
}

async function assertCellNavigationBelongsToTheOpenDocument() {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const fixturePath = path.join(workspaceRoot, 'fixed-stale-nav.key');
    const originalBytes = fs.readFileSync(fixturePath);
    const uri = vscode.Uri.file(path.join(workspaceRoot, 'cell-navigation-identity.key')).with({ scheme: 'untitled' });
    let original = await vscode.workspace.openTextDocument(uri);
    if (original.languageId !== 'lsdyna') original = await vscode.languages.setTextDocumentLanguage(original, 'lsdyna');
    const initialEditor = await vscode.window.showTextDocument(original, { preview: false });
    await initialEditor.edit(builder => builder.insert(new vscode.Position(0, 0), originalBytes.toString('utf8')));
    const originalText = original.getText();
    const originalLine = original.lineAt(2).text;
    const initialVersion = original.version;
    const events = [];
    const ids = new WeakMap();
    let nextId = 0;
    const id = document => {
        if (!ids.has(document)) ids.set(document, ++nextId);
        return ids.get(document);
    };
    const observe = (kind, document) => {
        if (document.uri.toString() === uri.toString()) events.push({
            kind, id: id(document), version: document.version, closed: document.isClosed,
        });
    };
    id(original);
    const closeSubscription = vscode.workspace.onDidCloseTextDocument(document => observe('close', document));
    let lastChange;
    const changeSubscription = vscode.workspace.onDidChangeTextDocument(event => {
        observe('change', event.document);
        if (event.document.uri.toString() === uri.toString() && event.contentChanges.length) lastChange = event;
    });
    const { createCardCellEditGuard } = require(path.join(
        vscode.extensions.getExtension('hqyyqh.dynasense').extensionPath,
        'out/client/services/cardCellEditGuard.js'));
    const fields = [{ p: 0, w: 8 }, { p: 8, w: 16 }, { p: 24, w: 16 },
        { p: 40, w: 16 }, { p: 56, w: 8 }, { p: 64, w: 8 }];
    const makeGuard = () => createCardCellEditGuard({ getCardFieldsForLine: () => fields,
        isLsdynaDocument: () => true, isProtectEnabled: () => true });
    const staleGuard = makeGuard();
    staleGuard.markA(original, 2, 1, true);
    const snapshot = staleGuard.getNav();
    let mutationRejected = false;
    try { snapshot.fieldIndex = 0; } catch (error) { mutationRejected = error instanceof TypeError; }
    const snapshotImmutable = mutationRejected && Object.isFrozen(snapshot) && staleGuard.getNav().fieldIndex === 1;
    staleGuard.markA(original, 2, 1, true);
    const loadedExtension = vscode.extensions.getExtension('hqyyqh.dynasense');
    const currentModule = activatedExtensionModule(loadedExtension, loadedExtension.exports._internals);
    assert.ok(currentModule, 'activated extension module must be in the CommonJS cache');
    assert.equal(fs.realpathSync(currentModule.filename).toLowerCase(),
        fs.realpathSync(path.join(loadedExtension.extensionPath, 'out/extension.js')).toLowerCase());
    const internals = currentModule.exports._internals;
    const singleton = internals.ensureCardCellEditGuard();
    assert.strictEqual(singleton, loadedExtension.exports._internals.ensureCardCellEditGuard());
    const clearNav = singleton.clearNav;
    const scopedClears = [];
    singleton.clearNav = document => {
        if (document) scopedClears.push({ id: id(document), closed: document.isClosed });
        return clearNav(document);
    };
    let reopened;
    try {
        internals.markCardCellA(singleton, original, 2, 1, true);
        await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
        await waitForAssertion(() => assert.equal(original.isClosed, true));
        const closeListenerClearedOwner = scopedClears.some(entry => entry.id === id(original) && entry.closed);
        reopened = await vscode.workspace.openTextDocument(uri);
        if (reopened.languageId !== 'lsdyna') reopened = await vscode.languages.setTextDocumentLanguage(reopened, 'lsdyna');
        const currentEditor = await vscode.window.showTextDocument(reopened, { preview: false });
        await currentEditor.edit(builder => builder.insert(new vscode.Position(0, 0), originalText));
        await waitForAssertion(() => assert.ok(lastChange && lastChange.document === reopened));
        const reopenedInitialVersion = reopened.version;
        const selection = new vscode.Selection(2, 9, 2, 24);
        currentEditor.selection = selection;
        const staleType = staleGuard.planType(reopened, selection, '9');
        const liveGuard = makeGuard();
        liveGuard.markA(reopened, 2, 1, true);
        lastChange = undefined;
        await currentEditor.edit(builder => builder.replace(new vscode.Range(2, 9, 2, 24), '9'));
        await waitForAssertion(() => assert.ok(lastChange && lastChange.document === reopened && lastChange.contentChanges[0].text === '9'));
        const stalePaste = staleGuard.planPostEditCorrection(reopened, lastChange.contentChanges);
        const livePaste = liveGuard.planPostEditCorrection(reopened, lastChange.contentChanges);
        const checks = { newObject: reopened !== original, sameUri: reopened.uri.toString() === original.uri.toString(),
            sameInitialVersion: reopenedInitialVersion === initialVersion, changeOwnsReopenedObject: lastChange.document === reopened,
            oldObjectClosed: original.isClosed, originalCloseObserved: events.some(event => event.kind === 'close' && event.id === id(original)),
            livePasteRetainsColumns: !!livePaste && livePaste.newText.slice(24) === originalLine.slice(24),
            staleTypeRejected: staleType === null, stalePasteRejected: stalePaste === null, snapshotImmutable };
        const evidencePath = process.env.LSDYNA_CELL_NAV_EVIDENCE;
        const beforeUndo = { checks, scopedClears, events, singletonNav: singleton.getNav(reopened),
            version: reopened.version, activeOwnsReopened: vscode.window.activeTextEditor?.document === reopened,
            originalText, pastedText: reopened.getText() };
        await vscode.commands.executeCommand('undo');
        if (evidencePath) fs.writeFileSync(evidencePath, JSON.stringify({ phase: 'undo-observation', beforeUndo,
            version: reopened.version, activeOwnsReopened: vscode.window.activeTextEditor?.document === reopened,
            currentText: reopened.getText() }, null, 2));
        await waitForAssertion(() => assert.equal(reopened.getText(), originalText));
        checks.closeListenerClearedOwner = closeListenerClearedOwner;
        internals.markCardCellA(singleton, reopened, 2, 1, true);
        const currentNav = singleton.getNav(reopened);
        const selected = new vscode.Selection(2, currentNav.expectedStart, 2, currentNav.expectedEnd);
        checks.liveTabEligible = internals.isTabSelectionEligible(currentEditor, selected);
        checks.staleTabRejected = !internals.isTabSelectionEligible(initialEditor, selected);
        checks.graceOwnsReopenedDocument = internals.hasRecentCardCellSelectionGrace(reopened) &&
            !internals.hasRecentCardCellSelectionGrace(original) &&
            internals.cardCellASelectionGraceRemaining(currentNav, reopened) > 0 &&
            internals.cardCellASelectionGraceRemaining(currentNav, original) === 0;
        singleton.clearNav(original);
        singleton.onSelectionChange(initialEditor);
        singleton.planPostEditCorrection(original, lastChange.contentChanges);
        checks.queuedOldEventsPreserveNewNav = JSON.stringify(singleton.getNav(reopened)) === JSON.stringify(currentNav);
        singleton.clearNav(reopened);
        checks.diskFixtureUnchanged = fs.readFileSync(fixturePath).equals(originalBytes);
        const evidence = { host: vscode.version, node: process.version, originalId: id(original), reopenedId: id(reopened),
            initialVersion, reopenedInitialVersion, reopenedVersionAfterUndo: reopened.version, events, scopedClears, checks,
            activatedModule: currentModule.filename, sourceRestored: reopened.getText() === originalText, resourceKind: 'owned untitled input deck' };
        if (evidencePath) fs.writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
        for (const [name, passed] of Object.entries(checks)) assert.equal(passed, true, name);
    } finally {
        singleton.clearNav = clearNav; singleton.clearNav();
        closeSubscription.dispose(); changeSubscription.dispose();
        if (reopened && !reopened.isClosed) {
            await vscode.window.showTextDocument(reopened);
            await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
        }
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        assert.deepEqual(fs.readFileSync(fixturePath), originalBytes);
    }
}

module.exports = {
    assertEntityReferencesWebviewActivatesAndQueries,
    assertLargeFileCustomEditorOpensReadonly,
    assertCellNavigationBelongsToTheOpenDocument,
};
