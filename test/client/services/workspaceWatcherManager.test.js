'use strict';

const assert = require('assert');

describe('createWorkspaceWatcherManager', () => {
    it('owns and disposes a newly created watcher if any event registration fails', () => {
        const { createWorkspaceWatcherManager } = require('../../../out/client/services/workspaceWatcherManager');
        for (const method of ['onDidChange', 'onDidCreate', 'onDidDelete']) {
            let fail = false;
            const created = [];
            const manager = createWorkspaceWatcherManager({
                createWatcher(glob) {
                    const watcher = { glob, disposed: 0, dispose() { this.disposed++; } };
                    for (const event of ['onDidChange', 'onDidCreate', 'onDidDelete']) watcher[event] = () => {
                        if (fail && event === method) throw Error('controlled registration error');
                    };
                    created.push(watcher);
                    return watcher;
                },
                onFileEvent() {},
            });
            manager.rebuild(['**/*.k']);
            const original = [...created];
            fail = true;
            assert.throws(() => manager.rebuild(['**/*.new']), /controlled registration error/);
            assert.equal(created.at(-1).disposed, 1, method);
            assert.ok(original.every(watcher => watcher.disposed === 0));
            manager.dispose();
            assert.ok(original.every(watcher => watcher.disposed === 1));
        }
    });

    it('preserves path filters and swaps watcher sets without lifecycle gaps', () => {
        const { createWorkspaceWatcherManager } = require('../../../out/client/services/workspaceWatcherManager');
        const events = [];
        const created = [];
        const disposed = [];
        const createWatcher = glob => {
            events.push(`create:${glob}`);
            created.push(glob);
            return {
                onDidChange(handler) { this.change = handler; },
                onDidCreate(handler) { this.create = handler; },
                onDidDelete(handler) { this.delete = handler; },
                dispose() {
                    events.push(`dispose:${glob}`);
                    disposed.push(glob);
                },
            };
        };
        const fileEvents = [];
        const manager = createWorkspaceWatcherManager({
            createWatcher,
            onFileEvent: uri => fileEvents.push(uri),
        });

        const first = ['**/*.asc', '**/*.k', '**/models/**/*.dat'];
        manager.rebuild(first);
        assert.deepStrictEqual(created, first);

        created.length = 0;
        events.length = 0;
        const second = ['**/*.k', '**/*.foo'];
        manager.rebuild(second);
        assert.deepStrictEqual(created, second);
        const lastCreate = events.reduce((index, event, current) => event.startsWith('create:') ? current : index, -1);
        const firstDispose = events.findIndex(event => event.startsWith('dispose:'));
        assert.ok(firstDispose > lastCreate, 'new watchers must exist before old watchers are disposed');

        manager.dispose();
        assert.equal(disposed.length, first.length + second.length);
    });
});
