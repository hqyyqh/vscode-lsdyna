import {
    CACHE_MEBIBYTE, activeEffectiveSearchPathCache, activeFileIndexCache, activeMainDeckContextSelector,
    activeProjectReferenceIndexCache, normalizeSnapshotRootKey,
} from '../workspace';

const projectCacheState = {
    activeProjectCacheAccessSequence: 0,
    activeOnDemandReferenceLookupCache: new WeakMap(),
};

const CLIENT_PROJECT_SEMANTIC_CACHE_BYTES = 32 * CACHE_MEBIBYTE;

const activeProjectScopeCache = new Map();

const activeProjectCacheMetadata = new Map();

const activeFileIndexOwners = new Map();

function removeClientProjectRoot(rootFileOrKey, {
    preserveMainDeckSelection = false,
    preserveProjectScope = false,
} = {}) {
    if (!rootFileOrKey) return false;
    const rootKey = activeProjectCacheMetadata.has(rootFileOrKey)
        ? rootFileOrKey
        : normalizeSnapshotRootKey(rootFileOrKey);
    const metadata = activeProjectCacheMetadata.get(rootKey);
    const cached = activeProjectReferenceIndexCache.get(rootKey);
    const scope = activeProjectScopeCache.get(rootKey);
    if (!metadata && !cached && !scope) return false;

    const rootFile = metadata?.rootFile || cached?.snapshot?.rootFile || scope?.rootFile;
    for (const fileKey of metadata?.fileKeys || []) {
        const owners = activeFileIndexOwners.get(fileKey);
        if (!owners) continue;
        owners.delete(rootKey);
        if (owners.size > 0) continue;
        activeFileIndexOwners.delete(fileKey);
        const fileIndex = activeFileIndexCache.get(fileKey);
        if (!Number.isInteger(fileIndex?.documentVersion)) {
            activeFileIndexCache.delete(fileKey);
        }
    }
    activeProjectCacheMetadata.delete(rootKey);
    activeProjectReferenceIndexCache.delete(rootKey);
    if (!preserveProjectScope) activeProjectScopeCache.delete(rootKey);
    if (rootFile) {
        activeEffectiveSearchPathCache.clearRoot(rootFile);
        if (!preserveMainDeckSelection) activeMainDeckContextSelector.clearRoot(rootFile);
    }
    return true;
}

function clientProjectCacheStats(maxBytes = CLIENT_PROJECT_SEMANTIC_CACHE_BYTES) {
    let totalBytes = 0;
    for (const metadata of activeProjectCacheMetadata.values()) totalBytes += metadata.byteSize;
    return {
        entryCount: activeProjectCacheMetadata.size,
        totalBytes,
        maxBytes,
    };
}

function evictClientProjectsIfNeeded(protectedRootKey = null, maxBytes = CLIENT_PROJECT_SEMANTIC_CACHE_BYTES) {
    let stats = clientProjectCacheStats(maxBytes);
    while (stats.totalBytes > maxBytes) {
        const candidates = [...activeProjectCacheMetadata.entries()]
            .filter(([rootKey]) => rootKey !== protectedRootKey)
            .sort((left, right) => left[1].lastAccessedAt - right[1].lastAccessedAt);
        const victimKey = candidates.length > 0 ? candidates[0][0] : protectedRootKey;
        if (!victimKey || !removeClientProjectRoot(victimKey, {
            preserveMainDeckSelection: true,
            preserveProjectScope: true,
        })) break;
        stats = clientProjectCacheStats(maxBytes);
    }
}

export {
    CLIENT_PROJECT_SEMANTIC_CACHE_BYTES, activeFileIndexOwners, activeProjectCacheMetadata,
    activeProjectScopeCache, clientProjectCacheStats, evictClientProjectsIfNeeded, projectCacheState,
    removeClientProjectRoot,
};
