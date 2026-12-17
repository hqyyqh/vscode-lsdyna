import { describe, expect, it } from 'vitest';
import { findMatchSpan, normalizeMatchText, remarkBilingual, type SentencePair } from '../src/remarkBilingual';

type Node = { type: string; value?: string; data?: Record<string, unknown>; children?: Node[] };

function runPlugin(tree: Node, pairs: Array<{ primary: string; secondary: string; unitId?: string }>): Node {
    const factory = remarkBilingual as unknown as (options: { sentencePairs: typeof pairs }) => (tree: Node) => void;
    factory({ sentencePairs: pairs })(tree);
    return tree;
}

describe('normalizeMatchText / findMatchSpan', () => {
    it('unifies fullwidth punctuation and whitespace', () => {
        expect(normalizeMatchText('EQ.0：关闭')).toBe(normalizeMatchText('EQ.0: 关闭'));
    });

    it('returns exact spans first and normalized spans when needed', () => {
        const haystack = '静摩擦系数。\n\nEQ.0：关闭（默认）';
        expect(findMatchSpan(haystack, '静摩擦系数。')).toEqual({ index: 0, length: '静摩擦系数。'.length });
        const span = findMatchSpan(haystack, 'EQ.0: 关闭(默认)');
        expect(span).not.toBeNull();
        expect(haystack.slice(span!.index, span!.index + span!.length)).toContain('EQ.0');
        expect(findMatchSpan(haystack, '不存在')).toBeNull();
    });
});

describe('remarkBilingual', () => {
    function segments(text: string, pairs: SentencePair[]) {
        const tree = runPlugin({ type: 'root', children: [{ type: 'text', value: text }] }, pairs);
        return tree.children!.map(node => {
            const props = node.data?.hProperties as Record<string, string> | undefined;
            return [node.value ?? node.children![0]!.value, props?.dataTranslation, props?.dataUnitId];
        });
    }

    it('keeps exact preference per sentence, then earliest original span, longest and stable order', () => {
        const pairs = [
            { primary: 'EQ:0', secondary: 'off' },
            { primary: '初始', secondary: 'initial' },
            { primary: '初始应力', secondary: 'stress', unitId: 'first' },
            { primary: '初始应力', secondary: 'other', unitId: 'second' },
        ];
        expect(segments('EQ：0初始 应力EQ:0', pairs)).toEqual([
            ['EQ：0', undefined, undefined], ['初始 应力', 'stress', 'first'], ['EQ:0', 'off', undefined],
        ]);
        expect(segments('EQ：0初始', pairs)).toEqual([['EQ：0', 'off', undefined], ['初始', 'initial', undefined]]);
    });

    it.each([0, 1, 16, 32, 64, 128, 255, 256, 257, 512, 1024, 1326, 1500, 3000])(
        'preserves text and ordered matches with %i candidates', count => {
            const pairs: SentencePair[] = Array.from({ length: count }, (_, i) => ({
                primary: ['默认', '是', '***', 'A_B', 'A B', '😀值', '静摩擦系数。', '静摩擦', '𠀀：甲'][i] ?? 'shared-' + i,
                secondary: 'translation-' + i, unitId: 'unit-' + i,
            }));
            const text = '😀值是默认***𠀀:甲A\nB静摩擦系数.静摩擦系数。shared-1234默认';
            const result = segments(text, pairs);
            expect(result.map(item => item[0]).join('')).toBe(text);
            // Compare against exhaustive selection, including ties between identical normalized keys.
            const ordered = pairs.slice().sort((a, b) => b.primary.length - a.primary.length);
            const expected = [];
            let rest = text;
            while (rest) {
                const [hit] = ordered.flatMap(pair => {
                    const span = findMatchSpan(rest, pair.primary);
                    return span ? [{ ...span, pair }] : [];
                }).sort((a, b) => a.index - b.index || b.length - a.length);
                if (!hit) { expected.push([rest, undefined, undefined]); break; }
                if (hit.index) expected.push([rest.slice(0, hit.index), undefined, undefined]);
                const end = hit.index + hit.length;
                expected.push([rest.slice(hit.index, end), hit.pair.secondary, hit.pair.unitId]);
                rest = rest.slice(end);
            }
            expect(result).toEqual(expected);
        },
    );

    it('agrees with the direct scan on seeded combinations of overlapping and repeated labels', () => {
        let seed = 42;
        const labels = ['默认', 'EQ.0', '是', 'FS', 'A_B', 'A B', '𠀀值', '初始', '初始应力', '：', '***'];
        const pick = () => labels[(seed = (seed * 16807) % 2147483647) % labels.length]!;
        const padding = Array.from({ length: 256 }, (_, i) => ({ primary: 'absent-' + i, secondary: 'unused' }));
        for (let n = 0; n < 50; n++) {
            const pairs = Array.from({ length: 16 }, (_, i) => ({ primary: pick(), secondary: String(i) }));
            const text = Array.from({ length: 10 }, pick).join(' ');
            expect(segments(text, [...padding, ...pairs])).toEqual(segments(text, pairs));
        }
    });

    it('wraps normalized matches in prose and GFM table text', () => {
        const tree: Node = {
            type: 'root',
            children: [
                {
                    type: 'paragraph',
                    children: [{ type: 'text', value: '静摩擦系数。 还有 EQ.0：关闭。' }],
                },
                {
                    type: 'tableCell',
                    children: [{ type: 'text', value: '默认' }],
                },
            ],
        };
        runPlugin(tree, [
            { primary: '静摩擦系数。', secondary: 'Static coefficient of friction.', unitId: 'u1' },
            { primary: 'EQ.0: 关闭', secondary: 'EQ.0: Off' },
            { primary: '默认', secondary: 'Default' },
        ]);
        const bilingual = JSON.stringify(tree).match(/bilingual-text/g) || [];
        expect(bilingual.length).toBeGreaterThanOrEqual(3);
    });

    it('still skips code and raw html node values', () => {
        const primary = 'This ordinary sentence has a translation.';
        const tree: Node = {
            type: 'root',
            children: [
                { type: 'paragraph', children: [{ type: 'text', value: primary }] },
                { type: 'inlineCode', value: primary },
                { type: 'html', value: `<span>${primary}</span>` },
            ],
        };
        runPlugin(tree, [{ primary, secondary: '译文' }]);
        const dump = JSON.stringify(tree);
        expect((dump.match(/bilingual-text/g) || []).length).toBe(1);
    });

    it('keeps text siblings when a parent also has html children', () => {
        const tree: Node = {
            type: 'root',
            children: [
                {
                    type: 'paragraph',
                    children: [
                        { type: 'text', value: '前文 默认 后文' },
                        { type: 'html', value: '<br>' },
                    ],
                },
            ],
        };
        runPlugin(tree, [{ primary: '默认', secondary: 'Default' }]);
        expect(JSON.stringify(tree)).toContain('bilingual-text');
    });
});
