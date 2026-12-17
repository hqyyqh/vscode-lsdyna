export function estimateClientCacheBytes(value, maxBytes: number) {
    // Cache admission must not serialize a whole vehicle model on the UI thread.
    // Conservatively reject entries whose size cannot be established within a
    // bounded walk; the worker remains the source for uncached project queries.
    const deadline = performance.now() + 25;
    const seen = new Set();
    let bytes = 0;
    let nodes = 0;
    const visit = (current, depth = 0) => {
        if (++nodes > 50000 || depth > 64 ||
            (nodes % 256 === 0 && performance.now() > deadline)) return false;
        if (typeof current === 'string') bytes += 24 + current.length * 6;
        else if (current === null || typeof current !== 'object') bytes += 16;
        else {
            if (seen.has(current)) {
                bytes += 8; // Retained container slots still occupy space for shared objects.
                return bytes <= maxBytes;
            }
            seen.add(current);
            bytes += 64;
            if (bytes > maxBytes) return false;
            if (Array.isArray(current) || current instanceof Set) {
                for (const item of current) if (!visit(item, depth + 1)) return false;
            } else if (current instanceof Map) {
                for (const [key, item] of current) {
                    if (!visit(key, depth + 1) || !visit(item, depth + 1)) return false;
                }
            } else {
                for (const key in current) {
                    if (Object.prototype.hasOwnProperty.call(current, key) &&
                        (!visit(key, depth + 1) || !visit(current[key], depth + 1))) return false;
                }
            }
        }
        return bytes <= maxBytes;
    };
    return visit(value) ? bytes : Number.POSITIVE_INFINITY;
}

export function compactClientProjectSnapshot(snapshot) {
    const sourceGraph = snapshot.graph || {};
    return {
        rootFile: snapshot.rootFile,
        files: Array.isArray(snapshot.files) ? [...snapshot.files] : [],
        graph: {
            includeOccurrences: Array.isArray(sourceGraph.includeOccurrences)
                ? sourceGraph.includeOccurrences.map(occurrence => ({ ...occurrence }))
                : [],
            includeOccurrencesComplete: sourceGraph.includeOccurrencesComplete !== false,
        },
        fileIndexes: snapshot.fileIndexes instanceof Map
            ? snapshot.fileIndexes
            : new Map(Object.entries(snapshot.fileIndexes || {})),
    };
}
