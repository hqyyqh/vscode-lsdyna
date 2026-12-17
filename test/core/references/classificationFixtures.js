const assert = require('assert');
// Numbered aliases added after the original inventory expectations: keep exact coordinates and dispositions.
const numberedAliasContract = require('../../fixtures/public-behavior/reference-numbered-alias-contract.json');
const aliasKeywords = new Set(numberedAliasContract.numberedAliases);
let frozenReferenceRecords;
function sourceReferenceRecords() {
    if (!frozenReferenceRecords) {
        const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib');
        const root = path.resolve(__dirname, '../../..');
        const manifest = require(path.join(root, 'keywords/sources/manifest.json'));
        const source = manifest.bundles.find(bundle => bundle.bundle === 'semantic-v2');
        frozenReferenceRecords = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root, source.path)))).references;
    }
    return frozenReferenceRecords;
}
const keywordSchema = require('../../../out/core/keywordSchema');
const componentJointDidOverlay = require(
    "../../../keywords/authoring/compatibility/component_joint_did_official_float.json"
);
const runtimeTableLayoutCorrections = require(
    "../../../keywords/authoring/engineering/runtimeTableLayoutCorrections.json"
);
const runtimeSemanticRelationCorrections = require(
    "../../../keywords/authoring/engineering/runtimeSemanticRelationCorrections.json"
);
const {
    applyRuntimeSemanticRelationCorrection,
    buildRuntimeTableLayoutIndex,
    // Audit the retained manual supplement independently of native precedence.
    getRegistryApprovedFieldReferenceInfo: getActionableFieldReferenceInfo,
    getFieldReferenceInfo,
    getRegistryApprovedFieldReferenceInfo,
    isCoherentReferenceTargetNamespace,
    manualRulesForField,
    parseFieldReferenceValue,
    referenceTargets,
    selectorMapsToRequestedCard,
} = require('../../../out/core/references/fieldReferenceClassifier');

module.exports = {
    assert,
    sourceReferenceRecords,
    keywordSchema,
    runtimeSemanticRelationCorrections,
    applyRuntimeSemanticRelationCorrection,
    getActionableFieldReferenceInfo,
    getFieldReferenceInfo,
    parseFieldReferenceValue,
    numberedAliasContract,
    aliasKeywords,
    getRegistryApprovedFieldReferenceInfo,
    manualRulesForField,
    componentJointDidOverlay,
    isCoherentReferenceTargetNamespace,
    buildRuntimeTableLayoutIndex,
    runtimeTableLayoutCorrections,
    referenceTargets,
    selectorMapsToRequestedCard
};
