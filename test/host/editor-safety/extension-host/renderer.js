'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { fetchJson, openSocket, createCdp } = require('../../../support/devtools.cjs');
const workspaceRoot = process.env.LSDYNA_EDITOR_SAFETY_WORKSPACE;
const devToolsPort = Number(process.env.LSDYNA_EDITOR_SAFETY_CDP_PORT || 0);

async function connectWorkbenchDevTools() {
    if (!devToolsPort || typeof fetch !== 'function') {
        throw new Error('VS Code renderer DevTools is unavailable');
    }

    const deadline = Date.now() + 5000;
    let target = null;
    while (Date.now() < deadline && !target) {
        try {
            const targets = await fetchJson(`http://127.0.0.1:${devToolsPort}/json/list`, Math.min(3000, deadline - Date.now()));
            target = targets.find(item =>
                item.type === 'page' &&
                typeof item.url === 'string' &&
                item.url.includes('/workbench.html') &&
                item.webSocketDebuggerUrl
            );
        } catch (_) {
            // Electron may publish its DevTools target after the extension host starts.
        }
        if (!target) await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (!target) throw new Error('VS Code workbench DevTools target was not published');

    const socket = await openSocket(target.webSocketDebuggerUrl, Math.min(3000, deadline - Date.now()));
    const cdp = createCdp(socket, 3000);
    return { socket, ...cdp };
}

async function getRendererActiveElement(devTools) {
    const response = await devTools.call('Runtime.evaluate', {
        expression: `(() => {
            const element = document.activeElement;
            return element ? {
                tagName: element.tagName,
                className: String(element.className || ''),
                inEditor: !!element.closest('.part.editor'),
                value: typeof element.value === 'string' ? element.value : null
            } : null;
        })()`,
        returnByValue: true,
    });
    return response.result ? response.result.value : null;
}

async function waitForRendererInput(devTools, expectedValue = null) {
    const deadline = Date.now() + 3000;
    let activeElement = null;
    while (Date.now() < deadline) {
        activeElement = await getRendererActiveElement(devTools);
        if (
            activeElement &&
            activeElement.tagName === 'INPUT' &&
            (expectedValue === null || activeElement.value === expectedValue)
        ) {
            return activeElement;
        }
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(
        `Renderer input did not become ready: ${JSON.stringify(activeElement)}`,
    );
}

async function waitForRendererEditorFocus(devTools) {
    const deadline = Date.now() + 3000;
    let activeElement = null;
    while (Date.now() < deadline) {
        activeElement = await getRendererActiveElement(devTools);
        if (
            activeElement && activeElement.inEditor &&
            (
                (
                    activeElement.tagName === 'TEXTAREA' &&
                    activeElement.className.includes('inputarea')
                ) ||
                activeElement.className.includes('native-edit-context')
            )
        ) {
            return activeElement;
        }
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(
        `Renderer editor did not receive focus: ${JSON.stringify(activeElement)}`,
    );
}

async function waitForRendererActionWidget(devTools) {
    const deadline = Date.now() + 5000;
    let widget = null;
    while (Date.now() < deadline) {
        const response = await devTools.call('Runtime.evaluate', {
            expression: `(() => {
                const queryAllDeep = selector => {
                    const matches = [];
                    const roots = [document];
                    for (const root of roots) {
                        matches.push(...root.querySelectorAll(selector));
                        for (const element of root.querySelectorAll('*')) {
                            if (element.shadowRoot) roots.push(element.shadowRoot);
                            if (String(element.tagName || '').toUpperCase() === 'IFRAME') {
                                try {
                                    if (element.contentDocument) roots.push(element.contentDocument);
                                } catch (_) {
                                    // Cross-origin frames are outside the VS Code workbench DOM.
                                }
                            }
                        }
                    }
                    return matches;
                };
                const isVisible = element => {
                    if (!element || element.nodeType !== 1 ||
                        typeof element.getBoundingClientRect !== 'function') return false;
                    const rect = element.getBoundingClientRect();
                    const view = element.ownerDocument && element.ownerDocument.defaultView;
                    const style = view && view.getComputedStyle(element);
                    return rect.width > 0 && rect.height > 0 &&
                        style && style.display !== 'none' && style.visibility !== 'hidden';
                };
                for (const element of queryAllDeep('.action-widget').filter(isVisible)) {
                    const rows = Array.from(
                        element.querySelectorAll('.monaco-list-row.action')
                    ).filter(isVisible).map(row =>
                        String(row.textContent || '').trim()
                    );
                    if (rows.length > 0) {
                        return {
                            text: String(element.textContent || '').trim(),
                            rows
                        };
                    }
                }
                return null;
            })()`,
            returnByValue: true,
        });
        widget = response.result ? response.result.value : null;
        if (widget && widget.rows.length > 0) return widget;
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    await captureRendererDiagnostic(devTools, 'code-action-widget');
    throw new Error(
        `Renderer Code Action widget did not become ready: ${JSON.stringify(widget)}`,
    );
}

async function waitForRendererRefactorPreview(devTools) {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
        const response = await devTools.call('Runtime.evaluate', {
            expression: `Array.from(document.querySelectorAll('.bulk-edit-panel[data-state="data"]'))
                .some(element => element.offsetParent !== null && element.querySelector('.monaco-list-row'))`,
            returnByValue: true,
        });
        if (response.result?.value === true) return;
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    await captureRendererDiagnostic(devTools, 'refactor-preview');
    throw new Error('Refactor preview did not finish loading its proposed edits');
}

async function getRendererMenuItemState(devTools, expectedKeybinding) {
    if (process.platform === 'darwin') {
        const label = { 'Ctrl+V': 'Paste', 'Ctrl+X': 'Cut' }[expectedKeybinding];
        return require('../../../support/editor-safety/native-menu.cjs')(label);
    }
    const response = await devTools.call('Runtime.evaluate', {
        expression: `(() => {
            const normalize = value => String(value || '').replace(/\\s+/g, '').toLowerCase();
            const queryAllDeep = selector => {
                const matches = [];
                const roots = [document];
                for (const root of roots) {
                    matches.push(...root.querySelectorAll(selector));
                    for (const element of root.querySelectorAll('*')) {
                        if (element.shadowRoot) roots.push(element.shadowRoot);
                    }
                }
                return matches;
            };
            const isVisible = element => {
                if (!(element instanceof HTMLElement)) return false;
                const rect = element.getBoundingClientRect();
                const style = getComputedStyle(element);
                return rect.width > 0 && rect.height > 0 &&
                    style.display !== 'none' && style.visibility !== 'hidden';
            };
            const elements = queryAllDeep(
                '.monaco-menu .action-menu-item'
            ).filter(isVisible);
            const items = elements.map(element => ({
                text: String(element.textContent || '').trim(),
                keybinding: String(
                    element.querySelector('.keybinding')?.textContent || ''
                ).trim(),
                ariaLabel: element.getAttribute('aria-label') || '',
                disabled: element.getAttribute('aria-disabled') === 'true'
            }));
            const expected = normalize(${JSON.stringify(expectedKeybinding)});
            const targetIndex = items.findIndex(item =>
                !item.disabled && normalize(item.keybinding) === expected
            );
            if (targetIndex < 0) return { items, point: null };
            const clickTarget = elements[targetIndex].querySelector('.action-label') ||
                elements[targetIndex];
            const rect = clickTarget.getBoundingClientRect();
            return {
                items,
                point: {
                    x: rect.left + rect.width / 2,
                    y: rect.top + rect.height / 2,
                    ...items[targetIndex]
                }
            };
        })()`,
        returnByValue: true,
    });
    return response.result ? response.result.value : null;
}

async function waitForRendererMenuItem(devTools, expectedKeybinding) {
    const deadline = Date.now() + 3000;
    let state = null;
    while (Date.now() < deadline) {
        state = await getRendererMenuItemState(devTools, expectedKeybinding);
        if (state?.point) return state.point;
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    await captureRendererDiagnostic(
        devTools,
        `context-menu-${String(expectedKeybinding).replace(/[^a-z0-9]+/gi, '-')}`,
    );
    throw new Error(
        `Renderer menu item did not become ready (${expectedKeybinding}): ` +
        JSON.stringify(state),
    );
}

async function getRendererSuggestionWidget(devTools) {
    const response = await devTools.call('Runtime.evaluate', {
        expression: `(() => {
            const isVisible = element => {
                if (!(element instanceof HTMLElement)) return false;
                const rect = element.getBoundingClientRect();
                const style = getComputedStyle(element);
                return rect.width > 0 &&
                    rect.height > 0 &&
                    style.display !== 'none' &&
                    style.visibility !== 'hidden';
            };
            const element = document.querySelector('.suggest-widget');
            if (!isVisible(element)) return null;
            const rows = Array.from(
                element.querySelectorAll('.monaco-list-row')
            ).filter(isVisible).map(row =>
                String(row.textContent || '').trim()
            );
            return {
                text: String(element.innerText || '').trim().slice(0, 500),
                selected: String(element.querySelector('.monaco-list-row.focused')?.textContent || '').trim(),
                rows
            };
        })()`,
        returnByValue: true,
    });
    return response.result ? response.result.value : null;
}

async function waitForRendererSuggestionWidget(devTools) {
    const deadline = Date.now() + 3000;
    let widget = null;
    while (Date.now() < deadline) {
        widget = await getRendererSuggestionWidget(devTools);
        if (widget && widget.rows.length > 0) return widget;
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(
        `Renderer Suggest widget did not become ready: ${JSON.stringify(widget)}`,
    );
}

async function dispatchRendererKey(devTools, key, code, virtualKeyCode, modifiers = 0) {
    // These editor shortcuts use Command on macOS; Ctrl+Space remains Control.
    if (process.platform === 'darwin' && (modifiers & 2) && ['KeyA', 'KeyZ', 'Slash', 'Enter'].includes(code))
        modifiers = (modifiers & ~2) | 4;
    const params = {
        key,
        code,
        modifiers,
        windowsVirtualKeyCode: virtualKeyCode,
        nativeVirtualKeyCode: virtualKeyCode,
    };
    if (modifiers === 0 && typeof key === 'string' && key.length === 1) {
        params.text = key;
        params.unmodifiedText = key;
    }
    await devTools.call('Input.dispatchKeyEvent', {
        type: params.text ? 'keyDown' : 'rawKeyDown',
        ...params,
    });
    await devTools.call('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
}

async function getRendererVisibleElementCenter(devTools, selector) {
    const response = await devTools.call('Runtime.evaluate', {
        expression: `(() => {
            const queryAllDeep = query => {
                const matches = [];
                const roots = [document];
                for (const root of roots) {
                    matches.push(...root.querySelectorAll(query));
                    for (const element of root.querySelectorAll('*')) {
                        if (element.shadowRoot) roots.push(element.shadowRoot);
                        if (String(element.tagName || '').toUpperCase() === 'IFRAME') {
                            try {
                                if (element.contentDocument) roots.push(element.contentDocument);
                            } catch (_) {
                                // Cross-origin frames are outside the VS Code workbench DOM.
                            }
                        }
                    }
                }
                return matches;
            };
            const elements = queryAllDeep(${JSON.stringify(selector)});
            const element = elements.find(candidate => {
                if (!candidate || candidate.nodeType !== 1 ||
                    typeof candidate.getBoundingClientRect !== 'function') return false;
                const rect = candidate.getBoundingClientRect();
                const view = candidate.ownerDocument && candidate.ownerDocument.defaultView;
                const style = view && view.getComputedStyle(candidate);
                return rect.width > 0 && rect.height > 0 &&
                    style && style.display !== 'none' && style.visibility !== 'hidden';
            });
            if (!element) return null;
            const rect = element.getBoundingClientRect();
            let x = rect.left + rect.width / 2;
            let y = rect.top + rect.height / 2;
            let view = element.ownerDocument && element.ownerDocument.defaultView;
            while (view && view !== window) {
                let frame;
                try {
                    frame = view.frameElement;
                } catch (_) {
                    return null;
                }
                if (!frame) return null;
                const frameRect = frame.getBoundingClientRect();
                x += frameRect.left + Number(frame.clientLeft || 0);
                y += frameRect.top + Number(frame.clientTop || 0);
                view = frame.ownerDocument && frame.ownerDocument.defaultView;
            }
            return {
                x,
                y,
                text: String(element.textContent || '').trim()
            };
        })()`,
        returnByValue: true,
    });
    const point = response.result ? response.result.value : null;
    if (!point) throw new Error(`Visible renderer element not found: ${selector}`);
    return point;
}

async function getRendererVisibleTextElementCenter(
    devTools,
    selector,
    textFragment,
    startsWith = false,
) {
    const response = await devTools.call('Runtime.evaluate', {
        expression: `(() => {
            const queryAllDeep = query => {
                const matches = [];
                const roots = [document];
                for (const root of roots) {
                    matches.push(...root.querySelectorAll(query));
                    for (const element of root.querySelectorAll('*')) {
                        if (element.shadowRoot) roots.push(element.shadowRoot);
                        if (String(element.tagName || '').toUpperCase() === 'IFRAME') {
                            try {
                                if (element.contentDocument) roots.push(element.contentDocument);
                            } catch (_) {}
                        }
                    }
                }
                return matches;
            };
            const expected = ${JSON.stringify(String(textFragment))};
            const elements = queryAllDeep(${JSON.stringify(selector)});
            const element = elements.find(candidate => {
                if (!candidate || candidate.nodeType !== 1 ||
                    typeof candidate.getBoundingClientRect !== 'function') return false;
                const rect = candidate.getBoundingClientRect();
                const view = candidate.ownerDocument && candidate.ownerDocument.defaultView;
                const style = view && view.getComputedStyle(candidate);
                const text = String(candidate.textContent || '').trim() || candidate.getAttribute('aria-label') || candidate.getAttribute('title') || '';
                const textMatches = ${startsWith ? 'text.startsWith(expected)' : 'text.includes(expected)'};
                return textMatches && rect.width > 0 && rect.height > 0 &&
                    style && style.display !== 'none' && style.visibility !== 'hidden';
            });
            if (!element) return null;
            const rect = element.getBoundingClientRect();
            let x = rect.left + rect.width / 2;
            let y = rect.top + rect.height / 2;
            let view = element.ownerDocument && element.ownerDocument.defaultView;
            while (view && view !== window) {
                let frame;
                try { frame = view.frameElement; } catch (_) { return null; }
                if (!frame) return null;
                const frameRect = frame.getBoundingClientRect();
                x += frameRect.left + Number(frame.clientLeft || 0);
                y += frameRect.top + Number(frame.clientTop || 0);
                view = frame.ownerDocument && frame.ownerDocument.defaultView;
            }
            return { x, y, text: String(element.textContent || '').trim() };
        })()`,
        returnByValue: true,
    });
    return response.result ? response.result.value : null;
}

async function waitForRendererVisibleTextElementCenter(
    devTools,
    selector,
    textFragment,
    startsWith = false,
    timeoutMs = 5000,
) {
    const deadline = Date.now() + timeoutMs;
    let point = null;
    while (Date.now() < deadline) {
        point = await getRendererVisibleTextElementCenter(
            devTools,
            selector,
            textFragment,
            startsWith,
        );
        if (point) return point;
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    await captureRendererDiagnostic(
        devTools,
        `visible-text-${String(textFragment).replace(/[^a-z0-9]+/gi, '-')}`,
    );
    throw new Error(
        `Visible renderer text element did not appear: ${selector} / ${textFragment}; ` +
        JSON.stringify(point),
    );
}

async function getRendererEditorPositionPoint(devTools, oneBasedLine, zeroBasedColumn = 0) {
    const response = await devTools.call('Runtime.evaluate', {
        expression: `(() => {
            const editor = document.querySelector('.monaco-editor.focused');
            if (!(editor instanceof HTMLElement)) return null;
            const lineNumber = Array.from(
                editor.querySelectorAll('.margin-view-overlays .line-numbers')
            ).find(element => String(element.textContent || '').trim() === ${JSON.stringify(String(oneBasedLine))});
            if (!(lineNumber instanceof HTMLElement)) return null;
            const lineRect = lineNumber.getBoundingClientRect();
            const viewLine = Array.from(editor.querySelectorAll('.view-lines .view-line'))
                .find(element => {
                    const rect = element.getBoundingClientRect();
                    return Math.abs(rect.top - lineRect.top) < 1;
                });
            if (!(viewLine instanceof HTMLElement)) return null;

            const walker = document.createTreeWalker(viewLine, NodeFilter.SHOW_TEXT);
            let remaining = ${Number(zeroBasedColumn)};
            let node = walker.nextNode();
            while (node) {
                const length = String(node.nodeValue || '').length;
                if (remaining <= length) {
                    const range = document.createRange();
                    range.setStart(node, remaining);
                    range.collapse(true);
                    const rect = range.getBoundingClientRect();
                    return {
                        x: Math.ceil(rect.left),
                        y: lineRect.top + lineRect.height / 2,
                        lineText: String(viewLine.textContent || '')
                    };
                }
                remaining -= length;
                node = walker.nextNode();
            }
            return null;
        })()`,
        returnByValue: true,
    });
    const point = response.result ? response.result.value : null;
    if (!point) {
        throw new Error(
            `Visible editor position not found: ${oneBasedLine}:${zeroBasedColumn}`,
        );
    }
    return point;
}

async function dispatchRendererMouseClick(
    devTools,
    point,
    modifiers = 0,
    button = 'left',
) {
    const buttonMask = button === 'right' ? 2 : button === 'middle' ? 4 : 1;
    const base = {
        x: point.x,
        y: point.y,
        modifiers,
        button,
        clickCount: 1,
        pointerType: 'mouse',
    };
    await devTools.call('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        ...base,
        button: 'none',
        buttons: 0,
    });
    let pressError = null;
    try {
        await devTools.call('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            ...base,
            buttons: buttonMask,
        });
    } catch (err) {
        pressError = err;
    }
    try {
        await devTools.call('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            ...base,
            buttons: 0,
        });
    } catch (err) {
        if (!pressError) throw err;
    }
    if (pressError) throw pressError;
}

async function dispatchRendererMouseDrag(devTools, start, end, modifiers = 0) {
    const mouseEvent = (type, point, options = {}) => devTools.call(
        'Input.dispatchMouseEvent',
        {
            type,
            x: point.x,
            y: point.y,
            modifiers,
            button: options.button || 'left',
            buttons: options.buttons || 0,
            clickCount: 1,
            pointerType: 'mouse',
        },
    );
    await mouseEvent('mouseMoved', start, { button: 'none' });
    let dragError = null;
    try {
        await mouseEvent('mousePressed', start, { buttons: 1 });
        for (let step = 1; step <= 4; step++) {
            const fraction = step / 4;
            await mouseEvent('mouseMoved', {
                x: start.x + (end.x - start.x) * fraction,
                y: start.y + (end.y - start.y) * fraction,
            }, { buttons: 1 });
        }
    } catch (err) {
        dragError = err;
    }
    try {
        await mouseEvent('mouseReleased', end);
    } catch (err) {
        if (!dragError) throw err;
    }
    if (dragError) throw dragError;
}

async function setRendererComposition(devTools, text) {
    await devTools.call('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
    });
}

async function commitRendererComposition(devTools, text) {
    await devTools.call('Input.insertText', { text });
}

async function captureRendererDiagnostic(devTools, name) {
    const basePath = path.join(
        path.dirname(workspaceRoot),
        name,
    );
    const screenshot = await devTools.call('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: false,
        fromSurface: true,
    });
    fs.writeFileSync(`${basePath}.png`, Buffer.from(screenshot.data, 'base64'));

    const state = await devTools.call('Runtime.evaluate', {
        expression: `(() => {
            const queryAllDeep = selector => {
                const matches = [];
                const roots = [document];
                for (const root of roots) {
                    matches.push(...root.querySelectorAll(selector));
                    for (const element of root.querySelectorAll('*')) {
                        if (element.shadowRoot) roots.push(element.shadowRoot);
                    }
                }
                return matches;
            };
            const isVisible = element =>
                element instanceof HTMLElement &&
                element.offsetParent !== null;
            const describe = element => element ? {
                tagName: element.tagName,
                className: String(element.className || ''),
                id: element.id || '',
                value: typeof element.value === 'string' ? element.value : null,
                text: String(element.textContent || '').trim().slice(0, 500),
                ariaLabel: element.getAttribute('aria-label'),
                title: element.getAttribute('title')
            } : null;
            return {
                activeElement: describe(document.activeElement),
                visibleInputs: Array.from(document.querySelectorAll('input'))
                    .filter(isVisible)
                    .map(describe),
                visibleRenameOrPreviewElements: Array.from(
                    document.querySelectorAll(
                        '[class*="rename"], [class*="bulk-edit"], [class*="refactor"]'
                    )
                ).filter(isVisible).map(describe),
                visibleContextOrMenuElements: queryAllDeep(
                    '[class*="context-view"], [class*="monaco-menu"], [role="menu"]'
                ).filter(isVisible).map(describe)
            };
        })()`,
        returnByValue: true,
    });
    const diagnostic = state.result ? state.result.value : null;
    fs.writeFileSync(
        `${basePath}.json`,
        `${JSON.stringify(diagnostic, null, 2)}\n`,
        'utf8',
    );
    console.error(`Renderer diagnostic screenshot: ${basePath}.png`);
    console.error(`Renderer diagnostic state: ${basePath}.json`);
    if (process.env.GITHUB_ACTIONS === 'true' && process.platform === 'darwin' && name.startsWith('context-menu-')) {
        // Native menus are outside Chromium screenshots. Retain the CI fixture's screen before cleanup.
        try {
            assert.strictEqual(path.basename(name), name);
            const output = path.resolve(__dirname, '../../../../.artifacts/node/editor-diagnostics');
            fs.mkdirSync(output, { recursive: true });
            for (const suffix of ['.png', '.json']) fs.copyFileSync(basePath + suffix, path.join(output, name + suffix));
            require('node:child_process').execFileSync('/usr/sbin/screencapture',
                ['-x', path.join(output, name + '-native.png')], { timeout: 5000 });
        } catch (error) { console.error('Native menu diagnostic capture failed:', error.message); }
    }
    return diagnostic;
}

module.exports = {
    connectWorkbenchDevTools,
    getRendererActiveElement,
    waitForRendererInput,
    waitForRendererEditorFocus,
    waitForRendererActionWidget,
    waitForRendererRefactorPreview,
    getRendererMenuItemState,
    waitForRendererMenuItem,
    getRendererSuggestionWidget,
    waitForRendererSuggestionWidget,
    dispatchRendererKey,
    getRendererVisibleElementCenter,
    waitForRendererVisibleTextElementCenter,
    getRendererEditorPositionPoint,
    dispatchRendererMouseClick,
    dispatchRendererMouseDrag,
    setRendererComposition,
    commitRendererComposition,
    captureRendererDiagnostic,
};
