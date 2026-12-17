import { keywordDataPath } from '../keywordDataPath';
import { descriptorIdentityAt } from './descriptorIdentity';

const data = require(keywordDataPath('native-readers/lspp-optional-card-controls.json'));

/** Native GUI cardinality is separate from suffix parsing and field predicates. */
export function nativeOptionalCardControl(keyword: string, rule: any): any | null {
    const name = keyword.replace(/^\*/, '').toUpperCase();
    const form = require("./catalogInputFormCatalogV4").getCatalogInputFormCatalogV4().formForKeyword(name, false);
    // Named selectors own their conditional/tail cards; a generic count cannot select those branches.
    if ((form?.reference.selectorRuleIds || []).some(id => (form.rules[id]?.selectors || []).some(selector =>
        selector.placement !== 'before-base' || selector.baseCardIndexes?.length))) return null;
    const binding = data.bindings[name] || (form?.source?.datasetSha256 === data.sourceSha256 &&
        !form.source.isUnauditedDiagnostic && data.bindings[form.reference.aliasOf]);
    if (!binding || rule?.catalogSource?.datasetSha256 !== data.sourceSha256 ||
        binding.cardSetId !== rule.cardSetId || !Array.isArray(rule.cards) || binding.cardCount > rule.cards.length ||
        !Number.isInteger(binding.firstCard) || binding.firstCard < 2 ||
        !Number.isInteger(binding.maximum) || binding.maximum < 1 ||
        binding.firstCard - 1 + binding.maximum !== binding.cardCount ||
        rule.states || rule.domains || rule.recordSelection || rule.controllerFields?.length ||
        rule.cards.slice(0, binding.cardCount).some((card: any, index: number) => card.cardIndex !== index + 1 || card.when ||
            card.cardRecordId !== descriptorIdentityAt(binding.cardSetId, index))) return null;
    return binding;
}

export { nativeFormSelectors } from "./catalogInputFormCatalogV4";
