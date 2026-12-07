'use strict';

// Version 1. The descriptor code describes native input. The engineering type
// belongs to the field in this spelling and layout. Never cache it by name.
const version = 1;
const inputTypes = new Map([[-2, 'string'], [-1, 'integer'], [0, 'string'], [1, 'integer'], [2, 'real']]);

function nativeInputType(code) {
    return inputTypes.get(typeof code === 'string' && /^-?\d+$/.test(code) ? Number(code) : code);
}

function placeholder(name) {
    return !name?.trim() || /^(?:[-_]+|UNUSED|BLANK|NOT USED|RESERVED|N\/A)$/i.test(name.trim());
}

function matchDeclarations(cards, fields) {
    if (!cards?.length || !fields.length) return;
    const matches = cards.filter(card => card.length === fields.length && card.every((f, i) =>
        (f.n === fields[i].name || placeholder(f.n) && placeholder(fields[i].name)) &&
        f.p === fields[i].position && f.w === fields[i].width));
    if (matches.length === 1) return matches[0];
    const candidates = (matches.length ? matches : cards).flat();
    return fields.map(source => {
        const same = candidates.filter(f => f.n === source.name && f.p === source.position && f.w === source.width);
        return same.length && same.every(f => f.t === same[0].t) ? same[0] : undefined;
    });
}

function fieldDefinition(field, declaration, reviewed) {
    const code = typeof field.type === 'string' && /^-?\d+$/.test(field.type) ? Number(field.type) : field.type;
    const nativeTypeCode = Number.isInteger(code) ? code : null;
    if (placeholder(field.n ?? field.name)) return { nativeTypeCode, engineeringType: '', source: 'placeholder' };
    const format = nativeTypeCode === null ? field.t || field.type : nativeInputType(nativeTypeCode);
    for (const [source, type] of [['pdf', reviewed], ['schema', declaration?.t], ['input-format', format]]) {
        if (typeof type === 'string' && /^(real|float|double|integer|string|bool)(\/(real|float|double|integer|string|bool))*$/.test(type))
            return { nativeTypeCode, engineeringType: type, source };
    }
    // An unrecognized descriptor remains available verbatim. Editing can still display a text field.
    return { nativeTypeCode, engineeringType: 'string', source: 'automatic' };
}

function visitFieldRows(node, visit, route = []) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.fields) && node.fields.length && node.fields.every(f =>
        typeof f?.name === 'string' && Number.isInteger(f.position) && Number.isInteger(f.width)))
        visit(node, route);
    for (const [key, value] of Object.entries(node))
        if (key !== 'fields' && value && typeof value === 'object') visitFieldRows(value, visit, [...route, key]);
}

module.exports = { version, nativeInputType, placeholder, fieldDefinition, matchDeclarations, visitFieldRows };
