import * as fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createHash } from 'node:crypto';
import * as path from 'node:path';
import { hashFile } from './largeFileEditDocument';
import { RenameProblem } from '../parser/parameterRename';

type Row = { before: string; after: string };
export type RenameBatch = Map<string, Map<number, Row>>;
export type UndoBatch = { rows: RenameBatch; hashes: Map<string, string> };
type Guard = {
    validate(): Promise<void>;
    check(file: string): void;
    progress?(file: string, bytes: number): void;
};
type Stage = {
    file: string; dir: string; original: string; next: string;
    before: string; after: string; identity: string; installed?: string; retain?: boolean;
};

async function identity(file: string, links = 1) {
    const s = await fs.lstat(file, { bigint: true });
    if (!s.isFile() || s.nlink !== BigInt(links) || !(s.mode & BigInt(0o222)) || path.relative(await fs.realpath(file), file))
        throw new RenameProblem('renameReadOnly', file);
    return { key: [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('/'), mode: Number(s.mode & BigInt(0o777)) };
}

// Compare only the edited rows as UTF-8 bytes. Never normalize the rest of a deck.
async function stageRows(stage: Stage, rows: Map<number, Row>, guard: Guard, expected?: string) {
    const { file, next } = stage;
    const source = await identity(file);
    stage.identity = source.key;
    const before = createHash('sha256'), after = createHash('sha256');
    const changes = [...rows.entries()].sort(([a], [b]) => a - b);
    let index = 0, line = 0;
    function replace(raw: Buffer) {
        const [at, row] = changes[index++];
        const bom = !at && raw.subarray(0, 3).equals(Buffer.from([239,187,191])) ? 3 : 0;
        const end = raw.length - (raw.at(-1) === 13 ? 1 : 0);
        if (!raw.subarray(bom, end).equals(Buffer.from(row.before)) || /[\r\n\0]/.test(row.after))
            throw new RenameProblem('renameChanged', file, at);
        return Buffer.concat([raw.subarray(0, bom), Buffer.from(row.after), raw.subarray(end)]);
    }
    async function* chunks() {
        let tail = Buffer.alloc(0);
        for await (const bytes of createReadStream(file, { highWaterMark: 1024 * 1024 })) {
            guard.check(file);
            before.update(bytes);
            guard.progress?.(file, bytes.length);
            const block = tail.length ? Buffer.concat([tail, bytes]) : bytes;
            let start = 0, copy = 0, lf: number;
            const parts: Buffer[] = [];
            while (index < changes.length && (lf = block.indexOf(10, start)) !== -1) {
                if (changes[index][0] === line) {
                    parts.push(block.subarray(copy, start), replace(block.subarray(start, lf)));
                    copy = lf;
                }
                start = lf + 1;
                line++;
            }
            const end = index < changes.length && changes[index][0] === line ? start : block.length;
            tail = block.subarray(end);
            if (tail.length > 1024 * 1024) throw new RenameProblem('renameUnsupported', file, line);
            parts.push(block.subarray(copy, end));
            const data = parts.length === 1 ? parts[0] : Buffer.concat(parts);
            after.update(data);
            yield data;
        }
        if (tail.length) {
            const last = replace(tail);
            after.update(last);
            yield last;
        }
    }
    await pipeline(chunks(), createWriteStream(next, { flags: 'wx', mode: source.mode, flush: true }));
    stage.before = before.digest('hex');
    stage.after = after.digest('hex');
    if (!changes.length || index !== changes.length || expected && expected !== stage.before ||
        (await identity(file)).key !== stage.identity || await hashFile(next) !== stage.after)
        throw new RenameProblem('renameChanged', file);
    await fs.chmod(next, source.mode);
}

async function publish(stage: Stage, guard: Guard) {
    const { file, next, original } = stage;
    if ((await identity(file)).key !== stage.identity) throw new RenameProblem('renameChanged', file);
    // A same-volume link keeps the exact original until every replacement has succeeded.
    await fs.link(file, original);
    const current = await identity(file, 2);
    if (await hashFile(original) !== stage.before || (await identity(file, 2)).key !== current.key)
        throw new RenameProblem('renameChanged', file);
    guard.check(file);
    await fs.rename(next, file);
    stage.installed = '';
    stage.installed = (await identity(file)).key;
}

async function rollback(stages: Stage[]) {
    const failed: string[] = [];
    for (const stage of stages.slice().reverse()) {
        if (stage.installed === undefined) continue;
        try {
            if (await hashFile(stage.original) !== stage.before || await hashFile(stage.file) !== stage.after ||
                (await identity(stage.file)).key !== stage.installed) throw new Error('conflict');
            await fs.rename(stage.original, stage.file);
        } catch {
            stage.retain = true;
            failed.push(stage.original);
        }
    }
    if (failed.length) throw new RenameProblem('renameRecovery', failed[0], -1, failed.join('\n'));
}

export async function saveRenameBatch(rows: RenameBatch, guard: Guard, expected?: Map<string, string>): Promise<UndoBatch> {
    const stages: Stage[] = [];
    const inverse: RenameBatch = new Map();
    try {
        for (const [file, changes] of rows) {
            guard.check(file);
            const dir = await fs.mkdtemp(path.join(path.dirname(file), '.dynasense-rename-'));
            const stage = { file, dir, original: path.join(dir, path.basename(file) + '.bak'), next: path.join(dir, 'replacement.tmp'),
                before: '', after: '', identity: '' };
            stages.push(stage);
            await stageRows(stage, changes, guard, expected?.get(file));
            inverse.set(file, new Map([...changes].map(([n, r]) => [n, { before: r.after, after: r.before }])));
        }
        await guard.validate();
        for (const stage of stages) await publish(stage, guard);
        for (const stage of stages) {
            if (await hashFile(stage.file) !== stage.after || (await identity(stage.file)).key !== stage.installed)
                throw new RenameProblem('renameChanged', stage.file);
        }
        for (const stage of stages) guard.check(stage.file);
        return { rows: inverse, hashes: new Map(stages.map(s => [s.file, s.after])) };
    } catch (error) {
        await rollback(stages);
        throw error;
    } finally {
        for (const s of stages) {
            if (s.retain) continue;
            for (const f of [s.next, s.original]) await fs.unlink(f).catch(e => { if (e.code !== 'ENOENT') console.warn(f, e); });
            await fs.rmdir(s.dir).catch(e => console.warn(s.dir, e));
        }
    }
}
