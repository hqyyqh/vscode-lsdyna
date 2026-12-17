import { directoryHints } from '../shared/displayPathLabels';
import type { Entry } from './projectSessions';

function collectHints(entry: Entry) {
    const files = entry.manifest?.files;
    const paths = files ? files.map(row => row.file) : [...entry.fileOrder.keys()];
    const includes = entry.manifest?.includes ?? entry.snapshot?.graph?.includeOccurrences ?? [];
    const targets = directoryHints(includes.map(row => row.fileName).filter(Boolean));
    return { count: paths.length, files, directories: directoryHints(paths), targets };
}

// A matching basename may be on another page or under another keyword.
export function* keywordPageRows(entry: Entry, request, rows: any[]) {
    if (request.groupBy && request.groupBy !== 'filePath') {
        yield* rows;
        return;
    }
    const files = entry.manifest?.files;
    if (!entry.hints || entry.hints.count !== (files?.length ?? entry.fileOrder.size) || entry.hints.files !== files) {
        entry.hints = collectHints(entry);
    }
    for (const row of rows) {
        const directory = entry.hints.directories.get(row.type === 'group' ? row.key : row.filePath);
        const target = entry.hints.targets.get(row.displayIdentity?.path);
        yield directory || target ? { ...row, locationHints: { directory, target } } : row;
    }
}
