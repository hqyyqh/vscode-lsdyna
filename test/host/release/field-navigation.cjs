'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const vscode = require('vscode');
const { fetchJson, openSocket, createCdp } = require('../../support/devtools.cjs');
const { createEvidenceDirectory } = require('../../../scripts/host/temp-runs.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

exports.check = async (root, checks) => {
    const evidence = createEvidenceDirectory('field-navigation');
    console.log('Field navigation evidence: ' + evidence);
    const document = await vscode.workspace.openTextDocument(path.join(root, 'workspace', 'core.k'));
    const editor = await vscode.window.showTextDocument(document);
    const original = document.getText(), row = document.lineAt(2).text;
    const targets = await fetchJson(`http://127.0.0.1:${process.env.LSDYNA_RELEASE_CDP_PORT}/json/list`);
    const target = targets.find(t => t.type === 'page' && t.url.includes('workbench'));
    assert.ok(target);
    const cdp = createCdp(await openSocket(target.webSocketDebuggerUrl));
    const selected = (start, end) => {
        assert.equal(editor.selection.start.line, 2);
        assert.equal(editor.selection.start.character, start);
        assert.equal(editor.selection.end.character, end);
    };
    // Send actual keys through the workbench so command enablement is also tested.
    const tab = async (reverse = false) => {
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await delay(150);
        for (const type of ['keyDown', 'keyUp']) await cdp.call('Input.dispatchKeyEvent',
            { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: reverse ? 8 : 0 });
        await delay(250);
    };
    try {
        await vscode.commands.executeCommand('notifications.clearAll');
        await vscode.commands.executeCommand('workbench.action.closeSidebar');
        for (const reverse of [false, true]) {
            editor.selection = new vscode.Selection(2, 12, 2, 12);
            await tab(reverse);
            selected(9, 24);
            assert.equal(document.getText(), original);
            await tab(reverse);
            selected(reverse ? 0 : 25, reverse ? 8 : 40);
        }
        checks.push('first-tab-and-shift-tab-select-current-then-navigate');
        editor.selection = new vscode.Selection(2, 12, 2, 12);
        await tab();
        await vscode.commands.executeCommand('type', { text: '12.5' });
        await delay(200);
        const changed = document.lineAt(2).text;
        assert.equal(changed.slice(8, 24).trim(), '12.5');
        assert.equal(changed.slice(0, 8), row.slice(0, 8));
        assert.equal(changed.slice(24), row.slice(24));
        await tab();
        selected(25, 40);
        await vscode.commands.executeCommand('undo');
        await delay(200);
        assert.equal(document.getText(), original);
        checks.push('selected-field-type-preserves-neighbours-and-undo');
        for (const theme of ['Default Light Modern', 'Default Dark Modern']) {
            await vscode.workspace.getConfiguration('workbench').update('colorTheme', theme, vscode.ConfigurationTarget.Global);
            editor.selection = new vscode.Selection(2, 30, 2, 30);
            await tab(true);
            selected(25, 40);
            await delay(300);
            fs.writeFileSync(path.join(evidence, theme.replaceAll(' ', '-') + '.png'),
                Buffer.from((await cdp.call('Page.captureScreenshot')).data, 'base64'));
        }
        checks.push('moved-caret-selects-new-current-field-light-and-dark');

        const file = path.join(root, 'workspace', 'field-widths.k');
        const mass = '    1211     345             0.1       2';
        const fullMass = '    1211' + '12345678' + mass.slice(16);
        const massSet = '57999994            0.06             0.0               0       0';
        const source = ['*KEYWORD', '*ELEMENT_MASS', '$#   eid     nid            mass     pid', mass, fullMass,
            '*CONTROL_OUTPUT', ['1', '3', '', '1', '', '', '', ''].map(value => value.padStart(10)).join(''),
            '$设备配重', '*ELEMENT_MASS_PART_SET', '$#  psid         addmass         finmass            lcid     mwd',
            massSet, '*ELEMENT_MASS_NODE_SET', mass, '*DATABASE_HISTORY_NODE_SET',
            '1'.padStart(10) + '2'.padStart(10), '*END'].join('\n');
        fs.writeFileSync(file, source);
        const deck = await vscode.workspace.openTextDocument(file);
        const active = await vscode.window.showTextDocument(deck);
        for (const [line, col, reverse, start, end] of [
            [3, 3, false, 0, 8], [3, null, false, 9, 16], [3, null, false, 17, 32], [3, null, false, 33, 40],
            [3, null, false, 0, 8], [3, null, true, 33, 40], [4, 11, false, 8, 16],
            [6, 12, false, 11, 20], [6, null, false, 21, 30], [6, null, false, 31, 40],
            [6, null, false, 41, 50], [6, null, false, 51, 60], [6, null, false, 61, 70], [6, null, false, 71, 80],
        ]) {
            if (col !== null) active.selection = new vscode.Selection(line, col, line, col);
            await tab(reverse);
            assert.deepEqual([active.selection.start.line, active.selection.start.character, active.selection.end.character],
                [line, start, end]);
        }
        assert.equal(deck.getText(), source);
        checks.push('mixed-width-tab-and-shift-tab-preserve-leading-blanks-and-full-width-values');

        active.selection = new vscode.Selection(4, 20, 4, 20);
        await tab();
        await vscode.commands.executeCommand('type', { text: '7.39E-2' });
        await delay(200);
        const editedMass = fullMass.slice(0, 16) + '7.39E-2'.padStart(16) + fullMass.slice(32);
        assert.equal(deck.getText(), source.replace(fullMass, editedMass));
        await vscode.commands.executeCommand('undo');
        await delay(200);
        assert.equal(deck.getText(), source);
        checks.push('edit-repeated-mass-in-16-columns-preserves-neighbours-and-undo');

        const compact = '57999994 0.06 0.0 0 0';
        await active.edit(edit => edit.replace(deck.lineAt(10).range, compact));
        active.selection = new vscode.Selection(10, 10, 10, 10);
        await tab();
        assert.equal(deck.getText(), source);
        assert.deepEqual([active.selection.start.character, active.selection.end.character], [9, 24]);
        checks.push('tab-aligns-compact-mass-part-set-with-full-width-psid');
        fs.writeFileSync(path.join(evidence, 'mass-part-set.png'),
            Buffer.from((await cdp.call('Page.captureScreenshot')).data, 'base64'));

        await vscode.workspace.getConfiguration('lsdyna').update('autoFormat', 'onBlur', vscode.ConfigurationTarget.Global);
        const leftAligned = massSet.slice(0, 8) + '0.06'.padEnd(16) + massSet.slice(24);
        await active.edit(edit => edit.replace(deck.lineAt(10).range, leftAligned));
        active.selection = new vscode.Selection(10, 12, 10, 12);
        await vscode.commands.executeCommand('cursorRight');
        await delay(200);
        assert.equal(deck.lineAt(10).text, leftAligned);
        await vscode.commands.executeCommand('cursorDown');
        for (let i = 0; i < 50 && deck.lineAt(10).text !== massSet; i++) await delay(100);
        assert.equal(deck.getText(), source);
        checks.push('leaving-edited-mass-part-set-realigns-only-that-record');
        await vscode.workspace.getConfiguration('lsdyna').update('autoFormat', 'disabled', vscode.ConfigurationTarget.Global);
        for (const [line, expected] of [[12, mass], [14, '1'.padStart(10) + '2'.padStart(10)]]) {
            // Shift only the first value within its field; adjacent values retain their positions.
            const width = line === 12 ? 8 : 10;
            const shifted = expected.slice(0, width).trim().padEnd(width) + expected.slice(width);
            await active.edit(edit => edit.replace(deck.lineAt(line).range, shifted));
            await vscode.commands.executeCommand('extension.lsdynaFormatSelection', line);
            assert.equal(deck.getText(), source);
            await active.edit(edit => edit.replace(deck.lineAt(line).range, shifted));
            active.selection = new vscode.Selection(line, 2, line, 2);
            await tab();
            assert.equal(deck.lineAt(line).text.trimEnd(), expected);
        }
        checks.push('tab-and-block-format-agree-for-node-set-mass-and-ten-column-history');

        for (const [line, start, width, input] of [[3, 8, 8, '123'], [6, 10, 10, '123'],
            [3, 16, 16, '7.39E-2'], [10, 8, 16, '7.20E-2']]) {
            const originalRow = deck.lineAt(line).text;
            const end = start + width;
            const expectValue = (value, caret) => {
                assert.equal(deck.lineAt(line).text, originalRow.slice(0, start) + value.padStart(width) +
                    originalRow.slice(end), `line ${line + 1}, width ${width}, value ${value}`);
                assert.deepEqual([active.selection.active.line, active.selection.active.character], [line, caret]);
            };
            active.selection = new vscode.Selection(line, start + 2, line, start + 2);
            await tab();
            assert.deepEqual([active.selection.start.character, active.selection.end.character], [start + 1, end]);
            let typed = '';
            for (const key of input) {
                await vscode.commands.executeCommand('type', { text: key });
                typed += key;
                expectValue(typed, end);
            }
            for (const type of ['keyDown', 'keyUp']) await cdp.call('Input.dispatchKeyEvent',
                { type, key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
            await delay(200);
            expectValue(typed.slice(0, -1), end);
            await active.edit(edit => edit.replace(deck.lineAt(line).range, originalRow));
            // Type at a caret inside the existing value, without a Tab selection.
            const value = originalRow.slice(start, end).trim();
            active.selection = new vscode.Selection(line, end - 1, line, end - 1);
            await vscode.commands.executeCommand('type', { text: '9' });
            expectValue(value.slice(0, -1) + '9' + value.slice(-1), end - 1);
            await active.edit(edit => edit.replace(new vscode.Range(line, start, line, end), ' '.repeat(width)));
            active.selection = new vscode.Selection(line, start + 2, line, start + 2);
            await vscode.commands.executeCommand('type', { text: '4' });
            expectValue('4', end);
            await vscode.commands.executeCommand('type', { text: '7' });
            expectValue('47', end);
            await active.edit(edit => edit.replace(deck.lineAt(line).range, originalRow));
        }
        checks.push('direct-typing-tab-replacement-and-backspace-align-at-each-keystroke-in-8-10-and-16-columns');
    } finally {
        cdp.close();
        fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({ vscode: vscode.version,
            hostLanguage: vscode.env.language, pluginLanguage: vscode.workspace.getConfiguration('lsdyna').get('language'), checks }, null, 2));
    }
};
