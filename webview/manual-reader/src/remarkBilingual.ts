import type { Plugin } from 'unified';

export type SentencePair = { primary: string; secondary: string; unitId?: string };
type Node = { type: string; value?: string; data?: Record<string, unknown>; children?: Node[] };

const PUNCT_MAP: Record<string, string> = {
    '：': ':', '；': ';', '，': ',', '。': '.',
    '（': '(', '）': ')', '【': '[', '】': ']',
    '\u201c': '"', '\u201d': '"', '\u2018': "'", '\u2019': "'",
    '\u00a0': '', '\u3000': '',
};

/** Collapse whitespace / light punctuation so map text can hit rendered markdown. */
export function normalizeMatchText(value: string): string {
    let out = '';
    for (const ch of value) {
        if (/\s/.test(ch)) continue;
        if (ch === '`' || ch === '*' || ch === '_' || ch === '~') continue;
        out += PUNCT_MAP[ch] ?? ch;
    }
    return out;
}

type PreparedPair = { pair: SentencePair; key: string };
type MatchText = { raw: string; key: string; offsets?: number[] };

// Build the UTF-16 source map only when a normalized match needs its original span.
function sourceOffsets(raw: string): number[] {
    const offsets: number[] = [];
    for (let i = 0; i < raw.length; i++) {
        if (normalizeMatchText(raw[i]!)) offsets.push(i);
    }
    return offsets;
}

function locate(text: MatchText, needle: string, key: string) {
    const at = text.key.indexOf(key);
    if (at < 0) return null;
    // A literal occurrence wins even when an earlier occurrence differs only in punctuation.
    const exact = text.raw.indexOf(needle);
    if (exact >= 0) return { index: exact, length: needle.length };
    if (key.length < 2) return null;

    const offsets = text.offsets ??= sourceOffsets(text.raw);
    const index = offsets[at]!;
    return { index, length: offsets[at + key.length - 1]! - index + 1 };
}

export function findMatchSpan(haystack: string, needle: string): { index: number; length: number } | null {
    if (!haystack || !needle) return null;
    return locate({ raw: haystack, key: normalizeMatchText(haystack) }, needle, normalizeMatchText(needle));
}

// Short chapters are cheaper to scan directly. Prefix hits only select candidates:
// the original ordering still decides ties between translations of the same text.
function candidateLookup<T extends { key: string }>(pairs: T[]) {
    if (pairs.length < 256) return () => pairs;

    const buckets = new Map<string, number[]>();
    const widths = new Set<number>();
    pairs.forEach(({ key }, index) => {
        const prefix = key.slice(0, 3);
        if (prefix) widths.add(prefix.length);
        const bucket = buckets.get(prefix);
        if (bucket) bucket.push(index);
        else buckets.set(prefix, [index]);
    });

    return (text: string) => {
        // Even an empty normalized key can match its literal Markdown characters.
        const hits = new Set(buckets.get(''));
        for (const width of widths) {
            for (let i = 0; i <= text.length - width; i++) {
                const bucket = buckets.get(text.slice(i, i + width));
                if (!bucket || hits.has(bucket[0]!)) continue;
                for (const index of bucket) hits.add(index);
            }
        }
        return [...hits].sort((a, b) => a - b).map(index => pairs[index]!);
    };
}

function splitText(value: string, candidates: (text: string) => PreparedPair[]): Node[] {
    const nodes: Node[] = [];
    let remaining = value;
    while (remaining) {
        let selected: SentencePair | undefined;
        let selectedIndex = -1;
        let selectedLength = 0;
        const text = { raw: remaining, key: normalizeMatchText(remaining) };
        for (const { pair, key } of candidates(text.key)) {
            const span = locate(text, pair.primary, key);
            if (!span) continue;
            const better =
                selectedIndex < 0
                || span.index < selectedIndex
                || (span.index === selectedIndex && span.length > selectedLength);
            if (better) {
                selected = pair;
                selectedIndex = span.index;
                selectedLength = span.length;
            }
        }
        if (!selected) {
            nodes.push({ type: 'text', value: remaining });
            break;
        }
        if (selectedIndex > 0) nodes.push({ type: 'text', value: remaining.slice(0, selectedIndex) });
        const matched = remaining.slice(selectedIndex, selectedIndex + selectedLength);
        nodes.push({
            type: 'bilingualText',
            data: {
                hName: 'span',
                hProperties: {
                    className: ['bilingual-text'],
                    dataTranslation: selected.secondary,
                    ...(selected.unitId ? { dataUnitId: selected.unitId } : {}),
                },
            },
            children: [{ type: 'text', value: matched }],
        });
        remaining = remaining.slice(selectedIndex + selectedLength);
    }
    return nodes;
}

const SKIP_TYPES = new Set(['code', 'inlineCode', 'html', 'math', 'inlineMath', 'bilingualText']);

export const remarkBilingual: Plugin<[{ sentencePairs: SentencePair[]; comparison?: boolean }], Node> = function (options) {
    const pairs = options?.comparison ? [] : (options?.sentencePairs ?? [])
        .filter(pair => pair.primary && pair.secondary && pair.primary !== pair.secondary)
        .sort((left, right) => right.primary.length - left.primary.length)
        .map(pair => ({ pair, key: normalizeMatchText(pair.primary) }));
    const candidates = candidateLookup(pairs);
    return (tree: Node) => {
        if (!pairs.length) return;
        const visit = (node: Node): void => {
            if (!node.children || SKIP_TYPES.has(node.type)) return;
            // Process text siblings even when the parent also holds raw HTML
            // tokens (common for mixed prose + trusted HTML). Never rewrite
            // html/code/math node values themselves.
            const next: Node[] = [];
            for (const child of node.children) {
                if (child.type === 'text' && typeof child.value === 'string') {
                    next.push(...splitText(child.value, candidates));
                } else {
                    visit(child);
                    next.push(child);
                }
            }
            node.children = next;
        };
        visit(tree);
    };
};

type HtmlNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HtmlNode[] };

/** Pair rendered blocks, including the pack's HTML tables, without changing their structure. */
export const rehypeBilingualComparison: Plugin<[{ sentencePairs: SentencePair[]; comparison?: boolean }], HtmlNode> = function (options) {
    const textOf = (node: HtmlNode): string => node.value ?? (node.children || []).map(textOf).join('');
    const plain = (value: string) => value.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/^(?:[•*-] |\d+\. )/, '');
    const pairs = options.sentencePairs.map(pair => ({ ...pair, key: normalizeMatchText(plain(pair.primary)) }));
    const translations = new Map<string, Set<string>>();
    for (const { key, secondary } of pairs) {
        const values = translations.get(key) || new Set<string>();
        values.add(secondary);
        translations.set(key, values);
    }
    // Repeated labels with different meanings cannot be aligned safely from text alone.
    const unambiguous = pairs.filter(pair => pair.key.length > 1 && translations.get(pair.key)?.size === 1);
    const candidates = candidateLookup(unambiguous);
    return tree => {
        if (!unambiguous.length) return;
        const used = new Set<string>();
        const visit = (node: HtmlNode) => {
            if (!node.children || ['pre', 'code', 'math', 'svg'].includes(node.tagName || '')) return;
            if (['p', 'td', 'th', 'li', 'h1', 'h2', 'h3', 'h4'].includes(node.tagName || '')
                && !node.children.some(child => ['p', 'ul', 'ol', 'table'].includes(child.tagName || ''))) {
                const text = normalizeMatchText(textOf(node));
                const matches = [];
                for (const pair of candidates(text)) {
                    const index = text.indexOf(pair.key);
                    if (index >= 0) matches.push({ pair, index });
                }
                matches.sort((a, b) => a.index - b.index || b.pair.key.length - a.pair.key.length);
                let end = -1;
                const selected = matches.filter(({ pair, index }) => {
                    if (index < end) return false;
                    end = index + pair.key.length;
                    return true;
                });
                if (selected.length) {
                    const unitId = selected[0]!.pair.unitId;
                    const properties: Record<string, unknown> = { className: ['bilingual-primary'], lang: 'zh' };
                    if (unitId && !used.has(unitId)) {
                        node.properties = { ...node.properties, id: node.properties?.id || `reader-unit-${unitId}`, dataUnitId: unitId };
                        used.add(unitId);
                    }
                    if (options.comparison) node.children = [
                        { type: 'element', tagName: 'span', properties, children: node.children },
                        { type: 'element', tagName: 'span', properties: { className: ['bilingual-secondary'], lang: 'en' },
                            children: [{ type: 'text', value: selected.map(({ pair }) => pair.secondary.replace(/^(?:[•*-] |\d+\. )/, '')).join(' ') }] },
                    ];
                }
                return;
            }
            node.children.forEach(visit);
        };
        visit(tree);
    };
};
