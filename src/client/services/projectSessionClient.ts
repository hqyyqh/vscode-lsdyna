const { ProjectGraph } = require('../../core/project/projectGraph');
const { throwIfCancellationRequested } = require('../../core/scanner/scannerContracts');
const i18n = require('../../core/i18n');

/** Wake the subscriber immediately when a stop arrives between status requests. */
export function waitForProjectProgress(token?: any): Promise<void> {
    return new Promise(resolve => {
        let listener;
        const finish = () => { clearTimeout(timer); listener?.dispose(); resolve(); };
        const timer = setTimeout(finish, 200);
        listener = token?.onCancellationRequested?.(finish);
        if (token?.isCancellationRequested) finish();
    });
}

/** One in-flight pull per subscription; no result arrays accumulate in notifications. */
export async function followProjectStructure(request: (params: any, token?: any) => Promise<any>,
    rootFile: string, options: any = {}, onProgress?: (event: any) => void, token?: any) {
    throwIfCancellationRequested(token);
    let handle = await request({ action: 'open', rootFile, options });
    let restarted = false;
    let graph = new ProjectGraph(); graph.addFile(rootFile);
    const files = new Map<string, any>();
    const occurrences = new Map<string, Map<number, any>>();
    // Physical files may appear several times; tree identity belongs to the Include occurrence.
    const describe = filePath => ({ filePath, scanState: files.get(filePath)?.state || 'waiting', size: files.get(filePath)?.size });
    const childrenOf = filePath => [...(occurrences.get(filePath)?.values() || [])]
        .sort((a, b) => a.lineIndex - b.lineIndex)
        .map(row => ({ ...describe(row.filePath), ...row, occurrenceId: `${row.fromFile}:${row.lineIndex}` }));
    const toTree = (filePath, ancestry = []) => ({ ...describe(filePath),
        children: ancestry.includes(filePath) ? [] : childrenOf(filePath).map(row => ({ ...row,
            ...(row.pending || row.missing ? { children: [] } : toTree(row.filePath, [...ancestry, filePath])) })),
        ...(ancestry.includes(filePath) ? { cycle: true } : {}) });
    graph.toTree = toTree;
    let generation = handle.generation;
    let after = 0;
    let previousState;
    const parents = new Map<string, Set<string>>();
    const discovered = new Set<string>([rootFile]), active = new Set<string>([rootFile]);
    const completed = new Set<string>(), failed = new Set<string>(), missing = new Set<string>();
    const dirty = new Set<string>();
    let lastPublish = 0;
    const snapshot = () => ({ scope: options.singleFileOnly ? 'single-file' : 'project', rootFile,
        graph, files: [...files.keys()], fileIndexes: new Map(), keywordMap: new Map(),
        missingFiles: graph.missingFiles, cycles: graph.cycles, structureOnly: true,
        project: { ...handle, generation }, fileStates: files, describe, childrenOf });
    const publish = (state?, reset = false) => {
        // Propagate to every displayed parent, including repeated occurrences and cycles.
        for (const file of dirty) for (const parent of parents.get(file) || []) dirty.add(parent);
        onProgress?.({ type: 'structureProgress', state, snapshot: snapshot(), changedPaths: new Set(dirty), reset,
            counts: { discovered: discovered.size, completed: completed.size, failed: failed.size, missing: missing.size },
            waitingFile: active.values().next().value });
        dirty.clear(); lastPublish = Date.now();
    };
    try {
        publish(undefined, true);
        while (true) {
            throwIfCancellationRequested(token);
            const page = await request({ action: 'read', lease: handle.lease, generation, after,
                kinds: ['file', 'include'] }, token);
            if (page.state === 'stale') {
                if (restarted) {
                    const error = new Error(i18n.get('projectChangedDuringScan')); error.name = 'ScanChangedError'; throw error;
                }
                restarted = true;
                if (page.generation !== undefined && page.generation !== generation) {
                    generation = page.generation;
                } else {
                    await request({ action: 'release', lease: handle.lease }).catch(() => {});
                    throwIfCancellationRequested(token);
                    handle = await request({ action: 'open', rootFile, options });
                    generation = handle.generation;
                }
                after = 0; previousState = undefined;
                graph = new ProjectGraph(); graph.addFile(rootFile); graph.toTree = toTree;
                files.clear(); occurrences.clear(); dirty.clear(); parents.clear();
                discovered.clear(); discovered.add(rootFile); active.clear(); active.add(rootFile);
                completed.clear(); failed.clear(); missing.clear();
                publish('scanning', true);
                continue;
            }
            for (const row of page.rows) {
                if (row.type === 'file') {
                    files.set(row.filePath, row); graph.addFile(row.filePath);
                    dirty.add(row.filePath); discovered.add(row.filePath);
                    if (row.state === 'scanning') active.add(row.filePath); else active.delete(row.filePath);
                    if (row.state === 'complete') completed.add(row.filePath);
                    if (row.state === 'failed') failed.add(row.filePath);
                }
                if (row.type !== 'include') continue;
                let children = occurrences.get(row.fromFile);
                if (!children) occurrences.set(row.fromFile, children = new Map());
                const previous = children.get(row.lineIndex);
                dirty.add(row.fromFile);
                children.set(row.lineIndex, row);
                if (row.pending || previous && !previous.pending) continue;
                if (row.missing) { graph.addMissingFile(row); missing.add(JSON.stringify([row.fromFile, row.lineIndex])); }
                else if (row.cycle) { graph.addIncludeOccurrence(row.fromFile, row); graph.addCycle(row); }
                else graph.addIncludeEdge(row.fromFile, row.filePath, row);
                if (!row.missing) {
                    discovered.add(row.filePath);
                    if (!parents.has(row.filePath)) parents.set(row.filePath, new Set());
                    parents.get(row.filePath).add(row.fromFile);
                }
            }
            after = page.after;
            if (previousState !== page.state || dirty.size && (!page.pending || Date.now() - lastPublish >= 200))
                publish(page.state);
            previousState = page.state;
            if (!page.pending && page.state !== 'scanning') {
                if (page.state !== 'complete') {
                    const error = Object.assign(new Error(i18n.get('scanStructureIncomplete')), { reason: page.error });
                    error.name = 'ProjectIncompleteError'; throw error;
                }
                return { ...snapshot(), effectiveSearchPathsByFile: new Map([...files].map(([file, row]) => [file, row.effectivePaths])) };
            }
            if (!page.pending) await waitForProjectProgress(token);
        }
    } finally {
        await request({ action: 'release', lease: handle.lease }).catch(() => {});
    }
}


/** Poll the existing worker scan; only bounded progress and requested windows cross the boundary. */
export async function followLargeFileIndex(request: (params: any, token?: any) => Promise<any>,
    rootFile: string, onProgress: ((index: any) => Promise<void>) | undefined, cancellationToken: any) {
    let handle = await request({ action: 'file-view-open', rootFile, progressive: true }, cancellationToken);
    let restarted = false, published = false;
    try {
        while (!cancellationToken.isCancellationRequested) {
            const progress = await request({ action: 'file-view', mode: 'progress',
                lease: handle.lease, generation: handle.generation }, cancellationToken);
            const index = { ...handle, ...progress, remote: true,
                largeFileLineMap: { lineCount: progress.lineCount, complete: progress.state === 'complete' } };
            if (progress.state === 'complete') return index;
            if (progress.state === 'stale' && !restarted && !published) {
                restarted = true;
                await request({ action: 'release', lease: handle.lease }).catch(() => {});
                handle = await request({ action: 'file-view-open', rootFile, progressive: true }, cancellationToken);
                continue;
            }
            if (progress.state !== 'scanning') throw new Error('large-file-index-incomplete');
            if (progress.lineCount !== undefined) { published = true; await onProgress?.(index); }
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        throw Object.assign(new Error('Cancelled'), { name: 'CancellationError' });
    } catch (error) {
        await request({ action: 'release', lease: handle.lease }).catch(() => {});
        throw error;
    }
}
