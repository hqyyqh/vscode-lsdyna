export function createWorkspaceWatcherManager({
    createWatcher,
    onFileEvent,
}: {
    createWatcher: (glob: string) => any;
    onFileEvent: (uri: any) => void;
}) {
    if (typeof createWatcher !== 'function' || typeof onFileEvent !== 'function') {
        throw new TypeError('createWorkspaceWatcherManager requires createWatcher and onFileEvent');
    }

    let watchers: any[] = [];

    return {
        rebuild(patterns: string[]) {
            const nextWatchers: any[] = [];
            try {
                for (const pattern of patterns) {
                    const watcher = createWatcher(pattern);
                    nextWatchers.push(watcher);
                    watcher.onDidChange(onFileEvent);
                    watcher.onDidCreate(onFileEvent);
                    watcher.onDidDelete(onFileEvent);
                }
            } catch (error) {
                for (const watcher of nextWatchers) watcher.dispose();
                throw error;
            }

            const previousWatchers = watchers;
            watchers = nextWatchers;
            for (const watcher of previousWatchers) watcher.dispose();
        },

        dispose(): void {
            const current = watchers;
            watchers = [];
            for (const watcher of current) watcher.dispose();
        },
    };
}
