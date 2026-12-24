import { loadKeywordSchema, lookupKeywordSchema, type KeywordSchema } from './keywordSchema';
import { isDeckHeader, stripKeywordInputFormatMarker } from './parser/inputFormat';
import { keywordDataPath } from './keywordDataPath';
const { getAliases } = require('./keywordUtils');

// Manual Vol. I (SET, USER) and Vol. III (STOCHASTIC). Section membership
// supplies navigation and name completion only, never a physical layout.
export const manualSections = new Map<string, string>([
    ['SET_SOLID_GENERATE_INCREMENT_COLLECT', 'SET_SOLID'],
    ['SET_SOLID_INTERSECT', 'SET_SOLID_INTERSECT'],
    ['SET_TSHELL_GENERAL', 'SET_TSHELL'],
    ['SET_TSHELL_GENERAL_COLLECT', 'SET_TSHELL'],
    ['SET_TSHELL_GENERATE', 'SET_TSHELL'],
    ['SET_TSHELL_GENERATE_COLLECT', 'SET_TSHELL'],
    ['SET_MULTI', 'SET_MULTI'],
    ['USER_INTERFACE_CONDUCTIVITY', 'USER_INTERFACE'],
    ['USER_INTERFACE_CONTROL', 'USER_INTERFACE'],
    ['USER_INTERFACE_FRICTION', 'USER_INTERFACE'],
    ['USER_LOADING', 'USER_LOADING'],
    ['USER_NONLOCAL_SEARCH', 'USER_NONLOCAL_SEARCH'],
    ['STOCHASTIC_TBX_PARTICLES', 'STOCHASTIC_TBX_PARTICLES'],
]);

export function keywordExtension(name: string) {
    name = stripKeywordInputFormatMarker(name.trim().replace(/^\*/, '').toUpperCase());
    if (name === 'KEYWORD_ID' || name === 'KEYWORD_JOBID') return { section: 'KEYWORD', name };
    const boundary = /^CASE_(BEGIN|END)_(\d+)$/.exec(name);
    if (boundary) return { section: 'CASE', name, boundary: boundary[1], id: boundary[2] };
    const cycle = /^CONTROL_SUBCYCLE_(\d+)(?:_(\d+))?$/.exec(name);
    if (cycle) {
        const k = cycle[1], l = cycle[2] ?? '1';
        const choices = loadKeywordSchema().CONTROL_SUBCYCLE.c[0];
        const invalid = !choices[0].e.includes(k) || !choices[1].e.includes(l) || Number(l) > Number(k);
        return { section: 'CONTROL_SUBCYCLE', name, k, l, invalid };
    }
    const section = manualSections.get(name);
    if (section) return { section, name };
}

let snippetNames: ReadonlySet<string> = new Set();

export function setKnownKeywordSnippets(names: ReadonlySet<string>): void {
    snippetNames = names;
}

/** Name recognition grants neither a field layout nor permission to edit. */
export function hasExistingKeywordBinding(raw: string, schema: KeywordSchema = loadKeywordSchema(() => 'en')): boolean {
    const name = stripKeywordInputFormatMarker(String(raw || '').trim().toUpperCase().replace(/^\*/, ''));
    if (!/^[A-Z0-9][A-Z0-9_+\/-]*$/.test(name) || /[+%\-]$/.test(name)) return false;
    if (isDeckHeader(name) || name === 'CONTROL_SUBCYCLE') return false;
    if (snippetNames.has(name) || lookupKeywordSchema(name, schema)) return true;
    if (require("./semantics/catalogNativeFileLayout").isVerifiedNativeKeyword(name)) return true;
    return getAliases(name).some(alias => snippetNames.has(alias) || !!schema[alias]);
}

let verifiedNames: ReadonlySet<string> | undefined;

export function isBuiltInKeywordName(raw: string, schema: KeywordSchema = loadKeywordSchema(() => 'en')): boolean {
    if (hasExistingKeywordBinding(raw, schema)) return true;
    const name = stripKeywordInputFormatMarker(String(raw || '').trim().toUpperCase().replace(/^\*/, ''));
    if (name === 'KEYWORD' || name === 'CONTROL_SUBCYCLE') return true;
    const extension = keywordExtension(raw);
    if (extension && !extension.invalid) return true;
    verifiedNames ??= new Set<string>(require(keywordDataPath('engineering/nativeFileNames.json')));
    return verifiedNames.has(name);
}
