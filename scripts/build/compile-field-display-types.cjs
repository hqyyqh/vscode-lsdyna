'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { createHash } = require('node:crypto');
const gzip = require('./deterministic-gzip.cjs');
const sha = data => createHash('sha256').update(data).digest('hex');
const { fieldDefinition, matchDeclarations, visitFieldRows } = require("../../src/shared/catalogFieldTypeContract.js");
function schemaFieldsForDisplay(lookup, fields) {
    if (!lookup) return;
    const { getRenderedCards } = require('../../out/core/keywordSchema');
    return matchDeclarations(getRenderedCards(lookup.entry, lookup.activeOptions), fields);
}

// Rule slots in a spelling's registration survive release projection of the native IDs.
// Intern identical plans so aliases share bytes without sharing their type decisions.
function compile(directory, manualTypes, observe) {
    const { lookupKeywordSchema } = require('../../out/core/keywordSchema');
    const { fieldTypeLabel } = require('../../out/shared/fieldDisplayType');
    const input = path.join(directory, 'keywords/runtime/input-form');
    const manifestBytes = fs.readFileSync(path.join(input, 'manifest.json'));
    const schemaBytes = fs.readFileSync(path.join(directory, 'keywords/runtime/schema/field_data.json'));
    const schema = JSON.parse(schemaBytes), rules = {}, registrations = {};
    const catalog = { version: 1, schemaSha256: sha(schemaBytes), formSha256: sha(manifestBytes),
        supplemental: {}, schemaVariants: {}, registrations: {}, plans: [], rows: [] };
    function pool(collection) {
        const ids = new Map();
        return value => {
            const key = JSON.stringify(value);
            if (!ids.has(key)) { ids.set(key, collection.length); collection.push(value); }
            return ids.get(key);
        };
    }
    const rowId = pool(catalog.rows), planId = pool(catalog.plans);
    const shards = JSON.parse(manifestBytes).shards;
    for (const id of Object.keys(shards).sort()) {
        assert.match(id, /^[a-f0-9]{64}$/);
        const bytes = fs.readFileSync(path.join(input, id + '.json.gz'));
        assert.equal(sha(bytes), shards[id].sha256);
        const shard = JSON.parse(zlib.gunzipSync(bytes));
        Object.assign(registrations, shard.keywords);
        Object.assign(rules, shard.rules);
    }
    function types(key, spelling, ordinal, fields, declared) {
        const manual = manualTypes?.(spelling, ordinal, fields);
        const definitions = fields.map((f, i) => fieldDefinition(f, declared?.[i], manual?.[i]));
        const types = definitions.map(d => d.engineeringType);
        const statuses = definitions.map(({source, engineeringType}, i) => {
            if (source === 'placeholder') return source;
            assert.ok(fieldTypeLabel(engineeringType, false), 'Missing display type at ' + key + '/' + i);
            return source + ':' + engineeringType;
        });
        if (observe) observe(key, statuses, fields, declared, manual);
        return types;
    }
    for (const keyword of Object.keys(schema).sort()) {
        const lookup = lookupKeywordSchema(keyword, schema);
        if (!lookup) continue;
        const visit = (cards, role, spelling) => (cards || []).forEach((card,i) => {
            const key = role + '/' + (i+1);
            const row = types(keyword + '/' + key, spelling, i+1, card, card);
            (catalog.schemaVariants[keyword] ??= {})[key] = rowId(row);
        });
        visit(lookup.entry.c, 'base', keyword);
        for (const option of lookup.entry.o || []) visit(option.c, 'option:' + option.n, keyword + '_' + option.n);
        for (const text of lookup.entry.tc || []) visit([text.f], 'text:' + text.name, keyword);
    }
    const runtime = path.join(directory, 'keywords/runtime');
    const aliases = new Map();
    const read = name => JSON.parse(fs.readFileSync(path.join(runtime, name)));
    function supplemental(keyword, key, ordinal, fields, declared) {
        const typesRow = types([keyword, 'supplemental', key].join('/'), keyword, ordinal, fields, declared);
        const entries = catalog.supplemental[keyword] ??= {};
        const id = rowId(typesRow);
        if (Object.hasOwn(entries, key)) assert.equal(entries[key], id, keyword + '/' + key);
        entries[key] = id;
    }
    function readerCard(keyword, card, group) {
        const lookup = lookupKeywordSchema(keyword, schema);
        supplemental(keyword, group + '/' + card.cardIndex, card.cardIndex, card.fields,
            schemaFieldsForDisplay(lookup, card.fields));
    }
    for (const file of ['spelling-file', 'contact-id-mpp-fixed', 'contact-mpp-tail', 'batch-fixed', 'suffix-fixed', 'node']) {
        const readers = read('native-readers/lspp-' + file + '-readers.json');
        for (const [keyword, binding] of Object.entries(readers.bindings || {})) {
            const base = binding.baseKeyword || binding.catalogKeyword || binding.aliasOf;
            if (base) aliases.set(keyword + '/' + base, [keyword, base]);
            if (binding.referenceKeyword) aliases.set(keyword + '/' + binding.referenceKeyword, [keyword, binding.referenceKeyword]);
            for (const group of ['prefixCard', 'extraCards', 'fileCards']) {
                for (const card of [].concat(binding[group] || [])) {
                    readerCard(keyword, card, group);
                    if (group === 'fileCards') readerCard(base, card, group);
                }
            }
        }
    }
    const auxiliary = read('references/field_reference_index.json').nativeAuxiliaryReferenceFields;
    for (const binding of auxiliary?.contactOptionalBindings || []) {
        for (const card of [...binding.optionalCards, ...(binding.cardOverrides || [])]) readerCard(binding.keyword, card, 'contact');
    }
    const thermal = read('engineering/contactThermal.json');
    for (const [keyword, binding] of Object.entries(thermal.spellings)) {
        aliases.set(keyword + '/' + binding.baseKeyword, [keyword, binding.baseKeyword]);
        [...thermal.cards, thermal.parameterCard].forEach((fields, i) =>
            supplemental(keyword, 'thermal/' + i, undefined, fields, fields));
    }
    const options = path.join(runtime, 'semantic-v2/options');
    for (const name of fs.readdirSync(options).filter(n => n.endsWith('.json.gz')).sort()) {
        const {records} = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(options, name))));
        for (const grammar of records) for (const target of grammar.targets || []) {
            const keyword = target.spelling.replace(/^\*/, '').toUpperCase();
            for (const {layout} of target.layouts || []) (layout?.records || []).forEach((record, i) => {
                const declared = record.fields.map(f => ({t: f.type}));
                supplemental(keyword, 'grammar/' + record.recordMigrationId, i + 1, record.fields, declared);
            });
        }
    }
    const dispatches = [...Object.keys(registrations).map(keyword => [keyword, keyword]),
        ...[...aliases.values()].filter(([keyword, base]) => keyword !== base && registrations[base])];
    for (const [keyword, base] of dispatches) {
        const dispatch = keyword === base ? keyword : keyword + '/' + base;
        const refs = registrations[base];
        const lookup = lookupKeywordSchema(keyword, schema);
        const slots = {};
        for (const [family, ids] of Object.entries(refs)) {
            if (!Array.isArray(ids)) continue;
            ids.forEach((id, slot) => {
                if (!Object.hasOwn(rules,id)) return;
                const plan = [];
                visitFieldRows(rules[id], (node, route) => {
                    const declared = schemaFieldsForDisplay(lookup, node.fields);
                    const row = types([dispatch,id,...route].join('/'), keyword, node.cardIndex, node.fields, declared);
                    plan.push([route, rowId(row), rowId(node.fields.map(f => fieldDefinition(f).engineeringType))]);
                });
                if (plan.length) slots[family + '/' + slot] = planId(plan);
            });
        }
        if (Object.keys(slots).length) catalog.registrations[dispatch] = slots;
    }
    return gzip(Buffer.from(JSON.stringify(catalog)), {level: 9});
}
module.exports = { compile, sha, schemaFieldsForDisplay, displayTypeOf: (field, type) => fieldDefinition(field, {t: type}).engineeringType };
