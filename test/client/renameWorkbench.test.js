'use strict';
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { renderWorkbenchShell } = require('../../src/client/runtime/navigation/renameWorkbenchHtml');

function createWorkbench() {
    let window, document, input, messages;
    const send = data => window.dispatchEvent(new window.MessageEvent('message', { data }));
    const state = (seq = 0, count = 6, extra = {}) => send({
        type: 'state', value: input.value, from: 'old', evalSeq: seq, revision: 42, canApply: true, maxAllowedLength: 9,
        files: Array.from({ length: count }, (_, i) => ({
            file: i + '.k', label: i + '.k', sharedBy: !i ? extra.sharedBy : undefined, keywords: [i % 2 ? 'odd' : 'even'], editCount: 1, rows: [],
        })), excluded: [], kind: 'ready', reset: count === 1, summaryText: String(count), applyText: 'Apply all', ...extra,
    });
    const enter = () => input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    const type = (target, value) => {
        target.value = value;
        target.dispatchEvent(new window.Event('input'));
    };
    messages = [];
    const html = renderWorkbenchShell('test', 'en', { title: 'Name', placeholder: 'Name', filterPlaceholder: 'Filter' }, 'next');
    ({ window } = new JSDOM(html, { runScripts: 'dangerously', beforeParse(w) {
        w.acquireVsCodeApi = () => ({ postMessage: message => messages.push({ ...message }) });
    } }));
    document = window.document;
    input = document.querySelector('#nameInput');
    state();
    return { window, document, input, messages, send, state, enter, type };
}

describe('parameter workbench page', () => {
    let window, document, input, messages, send, state, enter, type;
    beforeEach(() => ({ window, document, input, messages, send, state, enter, type } = createWorkbench()));
    afterEach(() => window.close());
    it('selects the initial name and sends just one confirmed revision', () => {
        assert.deepEqual([input.selectionStart, input.selectionEnd], [0, 4]);
        enter(); enter();
        assert.deepEqual(messages.filter(m => m.type === 'apply'), [{ type: 'apply', value: 'next', evalSeq: 0, revision: 42 }]);
    });
    it('flushes the new name without applying it until the new preview is confirmed', () => {
        type(input, 'final');
        enter();
        assert.equal(messages.at(-1).type, 'updateName');
        state(0);
        assert.equal(document.querySelector('#apply').disabled, true);
        state(messages.at(-1).evalSeq);
        enter();
        assert.equal(messages.at(-1).type, 'apply');
    });
    it('requests the related decks without sending paths or committing the new name', () => {
        state(0, 2, { kind: 'shared', joinLabel: 'Add to preview', canApply: false, alertMessage: 'Side.key also includes Body.key.' });
        assert.equal(document.querySelectorAll('#alertBox button').length, 1);
        const join = document.querySelector('#joinBtn');
        assert.equal(document.getElementById(join.getAttribute('aria-describedby')).textContent, 'Side.key also includes Body.key.');
        join.click();
        assert.deepEqual(messages.at(-1), { type: 'join', file: undefined, value: 'next', evalSeq: 1 });
    });
    it('keeps both definitions visible and disables apply until replay completes', () => {
        const cases = ['56', '32'].map(definition => ({ name: 'main_<b>.key', path: '/case/' + definition + '/main_<b>.key', definition }));
        const sharedBy = { label: 'Included by 2 main decks', detail: 'Main decks in this preview\nfront,01.key\nside & roof.key' };
        const data = { cases, sharedBy, applyText: 'Apply changes' };
        state(0, 3, { ...data, canApply: false, checking: true });
        enter();
        assert.ok(!messages.some(m => m.type === 'apply'));
        assert.deepEqual([...document.querySelectorAll('#cases .case-row')].map(n => n.textContent), cases.map(c => c.name + c.definition));
        assert.deepEqual([...document.querySelectorAll('#cases .case-row')].map(n => n.getAttribute('aria-label')),
            cases.map(c => c.path + ' · ' + c.definition));
        state(0, 3, data);
        const tag = document.querySelector('.shared-tag');
        assert.deepEqual([tag.textContent, tag.title], [sharedBy.label, sharedBy.detail]);
        assert.ok(tag.closest('button').getAttribute('aria-description').includes(sharedBy.detail));
        assert.equal(tag.closest('button').querySelector('.nav-count').textContent, '1');
        assert.equal(document.querySelectorAll('.shared-tag').length, 1);
        assert.equal(document.querySelector('#apply').textContent, data.applyText);
        enter();
        assert.equal(messages.at(-1).type, 'apply');
    });
    it('does not mark a valid name or its length as wrong for file-level blockers', () => {
        for (const kind of ['readonly', 'shared']) {
            state(0, 1, { kind, alertMessage: 'Save this file first', canApply: false, maxAllowedLength: 9 });
            assert.ok(document.querySelector('#apply').disabled);
            assert.ok(!input.classList.contains('err'));
            assert.ok(!document.querySelector('#budget').classList.contains('err'));
        }
        state(0, 1, { kind: 'overflow', canApply: false, maxAllowedLength: 1 });
        assert.ok(input.classList.contains('err'));
        assert.ok(document.querySelector('#budget').classList.contains('err'));
    });
    it('keeps stale and composition states non-writable', () => {
        input.dispatchEvent(new window.Event('compositionstart'));
        enter();
        input.dispatchEvent(new window.Event('compositionend'));
        send({ type: 'stale', message: 'Changed' });
        state(messages.at(-1).evalSeq);
        type(input, 'after');
        enter();
        assert.ok(document.querySelector('#recheckBtn'));
        assert.ok(document.querySelector('#apply').disabled);
        assert.ok(!messages.some(m => m.type === 'apply'));
    });
    it('ignores old previews during a root change and keeps a failed refresh locked for writes', () => {
        document.querySelector('#rootBtn').click();
        const request = messages.at(-1);
        assert.equal(request.type, 'changeRoot');
        state(0);
        enter();
        assert.equal(input.readOnly, true);
        send({ type: 'stale', message: 'Changed' });
        assert.equal(input.readOnly, false);
        document.querySelector('#recheckBtn').click();
        assert.equal(messages.at(-1).type, 'recheck');
        state(request.evalSeq, 1);
        assert.equal(input.readOnly, true);
        state(messages.at(-1).evalSeq, 1);
        assert.equal(document.querySelector('#apply').disabled, false);
        assert.ok(!messages.some(m => m.type === 'apply'));
    });
    it('uses only visible cards for expand and resets a hidden filter after switching roots', () => {
        const filter = document.querySelector('#filterInput');
        type(filter, 'odd');
        for (const i of [1, 3, 5]) document.querySelector('[data-toggle="' + i + '.k"]').click();
        document.querySelector('#toggleAll').click();
        assert.equal(document.querySelectorAll('[aria-expanded="true"]').length, 3);
        type(filter, 'unmatched');
        assert.ok(document.querySelector('#apply').disabled);
        state(0, 1);
        assert.equal(filter.value, '');
        assert.equal(document.querySelectorAll('.card').length, 1);
    });
});
