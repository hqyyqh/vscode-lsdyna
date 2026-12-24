import * as path from 'node:path';

const language = require('../../../package.json').contributes.languages.find(item => item.id === 'lsdyna');
export const deckExtensions: string[] = language.extensions;
export const deckFilenames: string[] = language.filenames;

export function normalizeExtension(value: unknown): string | undefined {
    if (typeof value !== 'string') return;
    const suffix = value.trim().replace(/^\./, '').toLowerCase();
    if (/^[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9_-]+)*$/.test(suffix)) return '.' + suffix;
}

// VS Code matches the longest user pattern, with the last rule winning ties.
export function associatedLanguage(file: string, associations: Record<string, string>) {
    const patterns = Object.keys(associations);
    if (!patterns.length) return;
    const full = file.replace(/\\/g, '/').toLowerCase();
    const name = path.posix.basename(full);
    let best = '';
    for (const pattern of patterns) {
        if (pattern.length < best.length || typeof associations[pattern] !== 'string') continue;
        const target = pattern.includes('/') ? full : name;
        const lower = pattern.toLowerCase();
        if (/^\*\.[\w.-]+$/.test(lower) ? name.endsWith(lower.slice(1)) : path.matchesGlob(target, lower)) best = pattern;
    }
    return associations[best];
}

export function deckPatterns(extensions: string[], associations: Record<string, string>) {
    const include = new Set([...deckExtensions, ...extensions].map(ext => '**/*' + ext));
    for (const name of deckFilenames) include.add('**/' + name);
    const exclude: string[] = [];
    for (const [pattern, language] of Object.entries(associations)) {
        if (!pattern || typeof language !== 'string') continue;
        const glob = pattern.includes('/') ? pattern : '**/' + pattern;
        const simple = /^\*\*\/\*\.[\w.-]+$/.test(glob);
        const key = simple || deckFilenames.includes(pattern.toLowerCase()) ? glob.toLowerCase() : glob;
        if (language === 'lsdyna') include.add(key);
        else if (!include.delete(key) && !simple && pattern.includes('.')) exclude.push(key);
    }
    return { include: [...include], exclude };
}
