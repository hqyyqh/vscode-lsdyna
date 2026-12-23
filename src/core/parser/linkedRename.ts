import { inspectParameterScope, ParameterRenameScope, RenameProblem } from './parameterRename';

type Inspect = Parameters<typeof inspectParameterScope>;
const identity = (o: ParameterRenameScope['occurrences'][number]) =>
    JSON.stringify([o.file, o.line, o.token.startChar]);

// A shared field connects definitions even when the two root decks supply different values.
// Revisit unresolved roots when another deck adds new shared positions.
export async function inspectLinkedRename(roots: string[], cursor: Inspect[1], from: string, read: Inspect[3],
    cancelled: () => boolean): Promise<ParameterRenameScope> {
    const pending = new Set(roots);
    const linked: ParameterRenameScope[] = [];
    const positions = new Set<string>();
    const unbound = new Map<string, Set<string>>();
    let progress = true;
    while (progress && pending.size) {
        progress = false;
        for (const root of pending) {
            let part: ParameterRenameScope;
            const visited = new Set<string>();
            try {
                part = await inspectParameterScope(root, cursor, from, async (name, paths) => {
                    const deck = await read(name, paths);
                    visited.add(deck.file);
                    return deck;
                }, cancelled, positions);
            }
            catch (e) {
                if (e instanceof RenameProblem && e.reason === 'cannotRenameSymbol') {
                    unbound.set(root, visited);
                    continue;
                }
                throw e;
            }
            pending.delete(root);
            linked.push(part);
            for (const occ of part.occurrences) positions.add(identity(occ));
            progress = true;
        }
    }
    if (!linked.length) throw new RenameProblem('cannotRenameSymbol', cursor.file, cursor.line);
    // A deck that reads a touched file but interprets none of its selected tokens
    // cannot be treated as independent (e.g. a different inherited input format).
    const touched = new Map<string, Map<string, number>>();
    for (const part of linked) for (const occ of part.occurrences) {
        if (!touched.has(occ.file)) touched.set(occ.file, new Map());
        touched.get(occ.file)!.set(identity(occ), occ.line);
    }
    for (const root of pending) for (const file of unbound.get(root) || []) {
        if (touched.has(file)) throw new RenameProblem('renameAmbiguous', file);
    }
    if (linked.length === 1) return linked[0];

    const merged: ParameterRenameScope = { ...linked[0], linked, occupiedNames: new Map(), decks: new Map(),
        formats: new Map(), occurrences: [], excluded: [] };
    const seen = new Set<string>();
    for (const part of linked) {
        // A newly connected position in a previously analysed deck must have the same owner there.
        const own = new Set(part.occurrences.map(identity));
        for (const file of part.decks.keys()) for (const [key, line] of touched.get(file) || []) {
            if (!own.has(key)) throw new RenameProblem('renameAmbiguous', file, line);
        }
        for (const [file, format] of part.formats) {
            if (merged.formats.has(file) && merged.formats.get(file) !== format)
                throw new RenameProblem('renameAmbiguous', file);
            merged.formats.set(file, format);
            merged.decks.set(file, part.decks.get(file)!);
        }
        for (const [name, location] of part.occupiedNames) merged.occupiedNames.set(name, location);
        for (const occ of part.occurrences) {
            const key = identity(occ);
            if (!seen.has(key)) merged.occurrences.push(occ);
            seen.add(key);
        }
        merged.excluded.push(...part.excluded);
        if (part.maxAllowedLength < merged.maxAllowedLength) {
            merged.maxAllowedLength = part.maxAllowedLength;
            merged.bottleneck = part.bottleneck;
        }
    }
    return merged;
}
