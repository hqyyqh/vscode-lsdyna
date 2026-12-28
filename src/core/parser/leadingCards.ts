import { getVerifiedPrefixLayout, loadKeywordSchema, lookupKeywordSchema } from '../keywordSchema';
import { nativeSpellingBinding } from '../semantics/nativeSpellingBindings';

// A physical blank before the first value can itself be a required option card.
// Resolve the exact spelling, never infer an extra card from an ID/TITLE suffix.
export function requiredPrefixCardCount(keyword: string): number {
    if (!keyword) return 0;
    const lookup = lookupKeywordSchema(keyword, loadKeywordSchema(() => 'en'));
    const layout = lookup && getVerifiedPrefixLayout(lookup);
    if (layout?.status === 'verified') return layout.requiredCardCount;
    const binding = nativeSpellingBinding(keyword);
    return binding?.prefixCard || binding?.header ? 1 : 0;
}
