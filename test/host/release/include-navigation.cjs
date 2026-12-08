'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vscode = require('vscode');
const { fetchJson, openSocket, createCdp } = require('../../support/devtools.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

exports.check = async (root, checks) => {
    const dir = path.join(root, 'workspace', 'paths');
    fs.mkdirSync(path.join(dir, 'parts', 'front'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'empty'));
    fs.writeFileSync(path.join(dir, 'parts', 'front', 'beam.k'), '*END');
    const file = path.join(dir, 'main.k');
    fs.writeFileSync(file, '*INCLUDE\n\n*END');
    const doc = await vscode.workspace.openTextDocument(file);
    const editor = await vscode.window.showTextDocument(doc);
    const targets = await fetchJson('http://127.0.0.1:' + process.env.LSDYNA_RELEASE_CDP_PORT + '/json/list');
    const cdp = createCdp(await openSocket(targets.find(t => t.type === 'page' && t.url.includes('workbench')).webSocketDebuggerUrl));
    const evaluate = async expression => (await cdp.call('Runtime.evaluate', { expression, returnByValue: true })).result.value;
    const key = async (key, code, keyCode, text) => {
        await cdp.call('Input.dispatchKeyEvent', {type:'keyDown', key, code, windowsVirtualKeyCode:keyCode, text});
        await cdp.call('Input.dispatchKeyEvent', {type:'keyUp', key, code, windowsVirtualKeyCode:keyCode});
    };
    const expect = async (prefix, label) => {
        let widget;
        for(let i=0;i<60;i++){
            widget = await evaluate("document.querySelector('.suggest-widget.visible')?.innerText || ''");
            if(doc.lineAt(1).text === prefix && editor.selection.active.character === prefix.length &&
                (label ? widget.includes(label) : !widget)) return;
            await delay(50);
        }
        assert.fail(JSON.stringify({prefix,label,actual:doc.lineAt(1).text,caret:editor.selection.active.character,widget}));
    };
    const enter = () => key('Enter','Enter',13);
    const reset = async () => {
        await editor.edit(e => e.replace(doc.lineAt(1).range, ''));
        editor.selection = new vscode.Selection(1,0,1,0);
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await delay(150);
        await key('/','Slash',191,'/');
        await expect('/', 'parts/');
    };
    try {
        for(const method of ['Enter','Tab','slash','mouse','empty','escape']){
            await reset();
            const folder = method === 'empty' ? 'empty' : 'parts';
            await vscode.commands.executeCommand('type', {text:folder.slice(0,2)});
            await expect('/'+folder.slice(0,2), folder+'/');
            if(method==='mouse'){
                const rect = await evaluate("Array.from(document.querySelectorAll('.suggest-widget.visible .monaco-list-row')).find(r=>r.innerText.includes('parts/'))?.getBoundingClientRect().toJSON()");
                assert.ok(rect);
                for(const type of ['mousePressed','mouseReleased']) await cdp.call('Input.dispatchMouseEvent',
                    {type,x:rect.x+22,y:rect.y+rect.height/2,button:'left',clickCount:1});
            } else if(method==='slash') await key('/','Slash',191,'/');
            else if(method==='Tab') await key('Tab','Tab',9);
            else await enter();
            await expect(folder+'/', method==='empty' ? null : 'front/');
            if(method==='escape'){
                await key('Escape','Escape',27); await delay(250); await expect('parts/',null);
            } else if(method!=='empty'){
                await enter(); await expect('parts/front/','beam.k');
                await enter(); await expect('parts/front/beam.k',null);
            }
            checks.push('include-directory-'+method);
        }
        await editor.edit(e => e.replace(doc.lineAt(1).range, '  /pa/keep.k'));
        editor.selection = new vscode.Selection(1,5,1,5);
        await vscode.commands.executeCommand('editor.action.triggerSuggest');
        for (let i=0;i<60;i++) {
            if ((await evaluate("document.querySelector('.suggest-widget.visible')?.innerText || ''")).includes('parts/')) break;
            await delay(50);
        }
        await enter();
        await delay(200);
        assert.equal(doc.lineAt(1).text, '  parts/keep.k');
        assert.equal(editor.selection.active.character, 8);
        checks.push('include-directory-preserves-indentation-and-suffix');
    } finally { cdp.close(); }
};
