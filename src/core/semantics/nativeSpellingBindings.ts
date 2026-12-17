import { keywordDataPath } from '../keywordDataPath';
import { typeReaderCard } from '../fieldDisplayCatalog';

const spellingReaders = require(keywordDataPath("native-readers/lspp-spelling-file-readers.json"));
const contactIdMppFixed = require(keywordDataPath("native-readers/lspp-contact-id-mpp-fixed-readers.json"));
const contactMppTail = require(keywordDataPath("native-readers/lspp-contact-mpp-tail-readers.json"));
const originalContactPrefixes = new Set(['CONTACT_DRAWBEAD', 'CONTACT_RIGID_BODY_ONE_WAY_TO_RIGID_BODY',
    'CONTACT_RIGID_BODY_TWO_WAY_TO_RIGID_BODY', 'CONTACT_RIGID_NODES_TO_RIGID_BODY']);
const interfaceComponents = Object.fromEntries(([
    ['INTERFACE_COMPONENT_NODE', "record:d69bdde291095487ba49c3be:b5c79314283453c6f605d790", ["record:d69bdde291095487ba49c3be:016e8bcf258f5da27cec9c14", "record:d69bdde291095487ba49c3be:9bb06355583e0c6d4c05cb59", "record:d69bdde291095487ba49c3be:6d72e3dc1f8318e37e2613e1"], 'NSID'],
    ['INTERFACE_COMPONENT_SEGMENT', "record:d69bdde291095487ba49c3be:c9a7e8a72c6a071af03f1ff6", ["record:d69bdde291095487ba49c3be:9c4a47a30b909c9ecc920eae", "record:d69bdde291095487ba49c3be:3e57318acc008f2d5e9d8138", "record:d69bdde291095487ba49c3be:5c51b48e97ee5caa859cc4a0"], 'SSID'],
    ['INTERFACE_COMPONENT_SPH', "record:d69bdde291095487ba49c3be:b5c79314283453c6f605d790", ["record:d69bdde291095487ba49c3be:016e8bcf258f5da27cec9c14", "record:d69bdde291095487ba49c3be:9bb06355583e0c6d4c05cb59", "record:d69bdde291095487ba49c3be:6d72e3dc1f8318e37e2613e1"], 'NSID'],
] as const).flatMap(([baseKeyword, cardSetId, payloadAddresses, payloadName]) => ['', '_ID', '_TITLE'].map(suffix =>
    [baseKeyword + suffix, { baseKeyword, cardSetId, payloadAddresses, payloadName,
        interfaceComponent: true, header: !!suffix, referenceKeyword: baseKeyword,
        kind: suffix ? 'batch-fixed' : 'generic-fixed' }])));

export function nativeInterfaceComponentBinding(keyword: string): any {
    return interfaceComponents[keyword.replace(/^\*/, '')];
}
// Exact saved spelling in the frozen contact-mpp-tail specialSaved thermal deck.
// This does not extend native authority to other manual suffix permutations.
export function nativeSpellingName(keyword: string): string {
    let name = keyword.replace(/^\*/, '');
    if (name.endsWith('_ID_MPP') && originalContactPrefixes.has(name.slice(0, -7)))
        name = name.slice(0, -7) + '_MPP_ID';
    return name === 'CONTACT_SURFACE_TO_SURFACE_MPP_THERMAL_FRICTION_ID'
        ? 'CONTACT_SURFACE_TO_SURFACE_THERMAL_FRICTION_MPP_ID' : name;
}
export function nativeSpellingBinding(keyword: string, displayFields = false): any {
    const name = nativeSpellingName(keyword);
    const component = nativeInterfaceComponentBinding(name);
    if (component) return component;
    const binding = spellingReaders.bindings[name] || contactIdMppFixed.bindings[name] || contactMppTail.bindings[name];
    if (!binding) return undefined;
    const original = originalContactPrefixes.has(binding.baseKeyword) && contactMppTail.bindings[name];
    if (!displayFields) return original ? { ...binding, originalContactPrefix: true, referenceKeyword: name } : binding;
    if (!original && !binding.prefixCard && !binding.fileCards && !binding.extraCards) return binding;
    return { ...binding,
        ...(binding.prefixCard && {prefixCard: typeReaderCard(name, 'prefixCard', binding.prefixCard)}),
        ...(binding.extraCards && {extraCards: binding.extraCards.map(card => typeReaderCard(name, 'extraCards', card))}),
        ...(binding.fileCards && {fileCards: binding.fileCards.map(card => typeReaderCard(name, 'fileCards', card))}),
        ...(original && {originalContactPrefix: true, referenceKeyword: name}),
    };
}
export function nativeSpellingFieldHelp(address: string): string | undefined {
    return contactIdMppFixed.fieldHelpByAddress[address] ?? contactMppTail.fieldHelpByAddress[address];
}
export function nativeSpellingGap(keyword: string): any {
    return spellingReaders.gaps?.[keyword.replace(/^\*/, '')];
}
