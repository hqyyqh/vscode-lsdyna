import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import course = require('./course');

export const marker = '.dynasense-learn';
export const idPattern = /^DynaSense-T-[0-9a-f]{32}$/;

export type Progress = {
    id: string;
    version: number;
    station: number;
    completed: Record<string, string[]>;
    skipped: number[];
    paused: boolean;
};

export function exercise(): Record<string, string> {
    return require('./examples.json').tour || {};
}

async function plain(file: string, directory = false) {
    const stat = await fs.lstat(file);
    if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() :
        !stat.isFile() || stat.nlink !== 1 || stat.size > 65536) ||
        path.relative(await fs.realpath(file), path.resolve(file)) !== '') {
        throw Error('Unsafe practice path');
    }
}

export async function createCopy(storage: string, station = 0): Promise<Progress> {
    const maxCount = course.activeStations(true).length;
    if (!Number.isInteger(station) || station < 0 || station >= maxCount) throw Error('Invalid station');
    await fs.mkdir(storage, { recursive: true });
    await plain(storage, true);
    const id = 'DynaSense-T-' + randomBytes(16).toString('hex');
    const root = path.join(storage, id);
    await fs.mkdir(root);
    for (const [name, data] of Object.entries({ ...exercise(), [marker]: id })) {
        await plain(root, true);
        await fs.writeFile(path.join(root, name), data, { flag: 'wx' });
    }
    const record: Progress = { id, version: 3, station, completed: {}, skipped: [], paused: false };
    await fs.writeFile(root + '.json', JSON.stringify(record), { flag: 'wx' });
    return record;
}

export async function inspect(storage: string, id: string) {
    if (!idPattern.test(id)) throw Error('Invalid practice ID');
    const root = path.join(storage, id);
    await plain(storage, true);
    await plain(root, true);
    await plain(root + '.json');
    const record: Progress = JSON.parse(await fs.readFile(root + '.json', 'utf8'));
    const maxCount = course.activeStations(true).length;
    const validStation = (i: number) => Number.isInteger(i) && i >= 0 && i < maxCount;
    if (record.id !== id || record.version !== 3 || !(validStation(record.station) || record.station === maxCount)
        || !record.completed || typeof record.completed !== 'object'
        || !Array.isArray(record.skipped) || !record.skipped.every(validStation)) {
        throw Error('Invalid progress');
    }
    const files = exercise();
    const names = await fs.readdir(root);
    if (names.length !== Object.keys(files).length + 1) throw Error('Unexpected files');
    await plain(path.join(root, marker));
    if (await fs.readFile(path.join(root, marker), 'utf8') !== id) throw Error('Invalid marker');
    const disk: Record<string, string> = {};
    for (const name of Object.keys(files)) {
        const file = path.join(root, name);
        await plain(file);
        const bytes = await fs.readFile(file);
        if (!Buffer.from(bytes.toString()).equals(bytes)) throw Error('Encoding changed');
        disk[name] = bytes.toString();
    }
    return { root, record, files, disk };
}

export async function lastPractice(storage: string) {
    const last = path.join(storage, 'last');
    await plain(storage, true);
    await plain(last);
    return fs.readFile(last, 'utf8');
}

export async function saveProgress(storage: string, record: Progress) {
    const { root } = await inspect(storage, record.id);
    const temp = root + '.' + randomBytes(12).toString('hex') + '.tmp';
    await fs.writeFile(temp, JSON.stringify(record), { flag: 'wx' });
    await fs.rename(temp, root + '.json');
}

export function compare(files: Record<string, string>, current: Record<string, string>, changes: Record<string, string> = {}) {
    return Object.keys(files).every(name => current[name] === (changes[name] ?? files[name]));
}

export function curveSfoValue(text: string, value: string): string {
    if (value.length > 10 || /[\r\n,]/.test(value)) throw Error('Invalid curve SFO value');
    const lines = text.split(/\r?\n/);
    const idx = lines.findIndex(line => line.startsWith('       201         0       1.0'));
    if (idx < 0 || lines[idx].length !== 80) throw Error('Unexpected curves.k card line');
    lines[idx] = lines[idx].slice(0, 30) + value.padStart(10) + lines[idx].slice(40);
    return lines.join(text.includes('\r\n') ? '\r\n' : '\n');
}
