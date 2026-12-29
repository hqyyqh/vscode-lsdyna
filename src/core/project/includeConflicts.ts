import { promises as fs } from 'fs';
import * as path from 'path';
import { includeCandidates } from './includeCandidates';

export type Conflict = {
    fromFile: string; lineIndex: number; startChar: number; endChar: number;
    filePath: string; fileName: string; alternatives: string[]; identical?: boolean;
};

export async function checkIncludes(rows, paths, current = () => true, stat = fs.stat) {
    const lookups = new Map<string, Promise<string>>();
    const unavailable = new Set<string>();
    const conflicts: Conflict[] = [];
    function identity(file: string, directory: string) {
        if (!lookups.has(file)) lookups.set(file, (async () => {
            try {
                const info = await stat(file, { bigint: true });
                if (!info.isFile()) return;
                return info.ino ? info.dev + ':' + info.ino : await fs.realpath(file);
            } catch (error) {
                if (!['ENOENT', 'ENOTDIR'].includes(error.code)) unavailable.add(directory);
            }
        })());
        return lookups.get(file);
    }

    let next = 0;
    async function worker() {
        while (current() && next < rows.length) {
            const row = rows[next++];
            const dirs = paths.get(row.fromFile);
            if (!dirs || dirs.length < 2 || !row.fileName || path.isAbsolute(row.fileName)) continue;
            const files = includeCandidates(row.fileName, dirs);
            const selectedIndex = files.findIndex(file => process.platform === 'win32'
                ? file.toLowerCase() === row.filePath.toLowerCase() : file === row.filePath);
            if (selectedIndex < 0 || selectedIndex === files.length - 1) continue;
            const alternatives = [];
            const seen = new Set<string>();
            for (const file of files.slice(selectedIndex + 1)) {
                if (!current()) return;
                const id = await identity(file, dirs.find(dir => path.resolve(dir, row.fileName) === file));
                if (!id || !current()) continue;
                if (!seen.size) {
                    const selected = await identity(row.filePath, path.dirname(row.filePath));
                    if (!selected) break;
                    seen.add(selected);
                }
                if (seen.has(id)) continue;
                seen.add(id);
                alternatives.push(file);
            }
            if (alternatives.length) conflicts.push({ ...row, alternatives });
        }
    }
    await Promise.all(Array.from({ length: Math.min(rows.length, 2) }, worker));
    return { conflicts, unavailable };
}

// Compare disk bytes only on demand. VS Code's text diff can ignore whitespace.
export async function sameBytes(left: string, right: string, current: () => boolean) {
    const a = await fs.open(left, 'r');
    try {
        const b = await fs.open(right, 'r');
        try {
            const [x, y] = await Promise.all([a.stat(), b.stat()]);
            if (x.size !== y.size) return false;
            const first = Buffer.allocUnsafe(65536), second = Buffer.allocUnsafe(65536);
            for (let offset = 0; offset < x.size; offset += first.length) {
                if (!current()) return false;
                const [u,v] = await Promise.all([a.read(first, 0, first.length, offset), b.read(second, 0, second.length, offset)]);
                if (u.bytesRead !== Math.min(first.length, x.size - offset) || u.bytesRead !== v.bytesRead ||
                    !first.subarray(0, u.bytesRead).equals(second.subarray(0, v.bytesRead))) return false;
            }
            return (await a.stat()).mtimeMs === x.mtimeMs && (await b.stat()).mtimeMs === y.mtimeMs;
        } finally { await b.close(); }
    } finally { await a.close(); }
}
