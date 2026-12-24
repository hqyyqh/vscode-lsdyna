import { parameterKey } from '../parser/parameterSyntax';
import { bindingAvailable, parameterBindingId } from './visibleParameters';

type Site = { filePath: string; line: number; start: number; name: string };
type Definition = Site & { kind: 'definition'; type: string; inactive?: boolean; raw: string; reason: string; unresolved: boolean; values: string[]; local: boolean };
export const parameterSiteKey = (site: Site) => JSON.stringify([site.filePath, site.line, site.start]);
const siteOf = (binding: any): Site => ({ filePath: binding.filePath, line: binding.definitionLine,
    start: binding.definitionStart, name: binding.name });

// Replay deltas in record order. Rebuilding every visible binding per use is quadratic on large decks.
function cursor(context: any) {
    const bindings = new Map();
    let next = 0;
    return (line: number, character: number, name: string) => {
        while (next < context.timeline.length) {
            const point = context.timeline[next];
            if (!bindingAvailable(point, line, character)) break;
            for (const [id, binding] of point.updates) bindings.set(id, binding);
            next++;
        }
        return bindings.has(name) ? bindings.get(name) : context.initialBindings?.get(name);
    };
}

export function parameterInventory(index: any, reasons: Set<string>) {
    const definitions = new Map<string, Definition>();
    const uses: any[] = [];
    for (const issue of index.includeIssues?.values() || []) reasons.add(issue.reason);
    for (const contexts of index.parameterContextsByFile.values()) for (const context of contexts) {
        for (const reason of context.initialUncertaintyReasons || []) reasons.add(reason);
        for (const point of context.timeline) {
            for (const reason of point.uncertaintyReasons || []) reasons.add(reason);
            const b = point.definitionBinding;
            if (!parameterBindingId(b)) continue;
            const site = siteOf(b);
            const id = parameterSiteKey(site);
            const row: Definition = definitions.get(id) || { ...site, kind: 'definition', type: b.parameterType,
                reason: b.reason, raw: String(b.rawValue).slice(0, 512), values: [], unresolved: false, local: !!b.local };
            if (b.value == null) row.unresolved ||= b.parameterType !== 'C';
            else if (!row.values.includes(String(b.value))) row.values.push(String(b.value));
            definitions.set(id, row);
        }
    }
    return { definitions, uses,
        declaration(filePath: string, definition: any) {
            // The environment omits a duplicate when the deck keeps the first definition.
            const site = { filePath, line: definition.lineIndex, start: definition.startChar, name: definition.name };
            const id = parameterSiteKey(site);
            if (!definitions.has(id)) definitions.set(id, { ...site, kind: 'definition', type: definition.parameterType,
                inactive: true, reason: 'unbound', raw: definition.value.slice(0, 512), values: [], unresolved: false, local: definition.options.local });
        },
        inFile(filePath: string, contexts: any[]) {
            let readers: ReturnType<typeof cursor>[];
            return (ref: any, keyword: string) => {
                readers ??= contexts.map(cursor);
                const targets = new Map<string, number>();
                let missing = 0, uncertain = false;
                for (const [i, read] of readers.entries()) {
                    const b = read(ref.lineIndex, ref.nameStartChar, parameterKey(ref.name));
                    if (!parameterBindingId(b)) {
                        missing++;
                        uncertain ||= ref.lineIndex >= contexts[i].firstMissingLine;
                        continue;
                    }
                    const id = parameterSiteKey(siteOf(b));
                    targets.set(id, (targets.get(id) || 0) + 1);
                }
                uses.push({ kind: 'use', filePath, line: ref.lineIndex, start: ref.nameStartChar,
                    name: ref.name, keyword, field: ref.fieldName, targets: [...targets.keys()],
                    targetCounts: [...targets.values()], occurrences: readers.length, missing, uncertain });
            };
        } };
}
