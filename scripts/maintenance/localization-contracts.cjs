'use strict';

const fs = require('fs');
const path = require('path');
const ts = require('typescript');
const { decodeUtf8Strict, collectFiles, setDifference } = require('./contract-files.cjs');

function flatJsonKeysWithoutDuplicates(filePath) {
    const text = decodeUtf8Strict(filePath);
    const keys = [...text.matchAll(/^\s*"([^"]+)"\s*:/gm)].map(match => match[1]);
    const seen = new Set();
    const duplicates = new Set();
    for (const key of keys) {
        if (seen.has(key)) duplicates.add(key);
        seen.add(key);
    }
    return { text, values: JSON.parse(text), keys: seen, duplicates: [...duplicates].sort() };
}

function propertyName(node, sourceFile) {
    if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node)) return node.text;
    return node.getText(sourceFile);
}

function unwrapExpression(node) {
    let current = node;
    while (
        current && (
            ts.isAsExpression(current) ||
            ts.isTypeAssertionExpression(current) ||
            ts.isParenthesizedExpression(current) ||
            (typeof ts.isSatisfiesExpression === 'function' && ts.isSatisfiesExpression(current))
        )
    ) {
        current = current.expression;
    }
    return current;
}

function objectEntries(node, sourceFile) {
    const entries = new Map();
    const duplicates = new Set();
    for (const property of node.properties) {
        if (!ts.isPropertyAssignment(property)) continue;
        const key = propertyName(property.name, sourceFile);
        if (entries.has(key)) duplicates.add(key);
        entries.set(key, property.initializer);
    }
    return { entries, duplicates: [...duplicates].sort() };
}

function objectVariable(filePath, variableName) {
    const text = decodeUtf8Strict(filePath);
    const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    let result;
    function visit(node) {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === variableName) {
            const initializer = unwrapExpression(node.initializer);
            if (initializer && ts.isObjectLiteralExpression(initializer)) result = initializer;
        }
        ts.forEachChild(node, visit);
    }
    visit(sourceFile);
    if (!result) throw new Error(`${path.basename(filePath)} is missing object variable ${variableName}`);
    return { text, sourceFile, node: result };
}

function stringObject(node, sourceFile, label, errors) {
    if (!node || !ts.isObjectLiteralExpression(node)) {
        errors.push(`${label} is not an object literal`);
        return new Map();
    }
    const { entries, duplicates } = objectEntries(node, sourceFile);
    for (const key of duplicates) errors.push(`${label} contains duplicate key ${key}`);
    const values = new Map();
    for (const [key, value] of entries) {
        if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) values.set(key, value.text);
        else errors.push(`${label}.${key} must be a static string`);
    }
    return values;
}

function literalObjectEntries(node, sourceFile, label, errors) {
    if (!node || !ts.isObjectLiteralExpression(node)) {
        errors.push(`${label} is not an object literal`);
        return { entries: new Map(), duplicates: [] };
    }
    return objectEntries(node, sourceFile);
}

function placeholderSignature(value) {
    return [...String(value).matchAll(/\{(\d+|[A-Za-z_][A-Za-z0-9_]*)\}/g)]
        .map(match => match[1])
        .sort()
        .join(',');
}

function validateParallelMessages(left, right, leftLabel, rightLabel, errors) {
    for (const key of setDifference(new Set(left.keys()), new Set(right.keys()))) {
        errors.push(`${rightLabel} is missing key ${key}`);
    }
    for (const key of setDifference(new Set(right.keys()), new Set(left.keys()))) {
        errors.push(`${leftLabel} is missing key ${key}`);
    }
    for (const [key, leftValue] of left) {
        if (!right.has(key)) continue;
        const leftSignature = placeholderSignature(leftValue);
        const rightSignature = placeholderSignature(right.get(key));
        if (leftSignature !== rightSignature) {
            errors.push(`${leftLabel}.${key} placeholders (${leftSignature}) differ from ${rightLabel} (${rightSignature})`);
        }
    }
}

function validateRuntimeLocalization(root, errors) {
    const i18nPath = path.join(root, 'src', 'core', 'i18n.ts');
    const runtime = objectVariable(i18nPath, 'LOCALES');
    const runtimeLocales = objectEntries(runtime.node, runtime.sourceFile);
    for (const key of runtimeLocales.duplicates) errors.push(`LOCALES contains duplicate locale ${key}`);
    const domains = fs.readdirSync(path.join(root, 'src/core/i18n')).filter(name => name.endsWith('.ts')).sort();
    const en = new Map(), zh = new Map();
    for (const name of domains) {
        const domain = path.basename(name, '.ts');
        const part = objectVariable(path.join(root, 'src/core/i18n', name), domain);
        const locales = objectEntries(part.node, part.sourceFile);
        for (const key of locales.duplicates) errors.push(`${domain} contains duplicate locale ${key}`);
        for (const [lang, messages] of [['en', en], ['zh-cn', zh]]) {
            const properties = runtimeLocales.entries.get(lang)?.properties || [];
            const spreads = properties.filter(item => ts.isSpreadAssignment(item) &&
                ts.isElementAccessExpression(item.expression) && item.expression.expression.text === domain &&
                item.expression.argumentExpression.text === lang);
            if (spreads.length !== 1 || properties.length !== domains.length) {
                errors.push(`LOCALES.${lang} must include ${domain} exactly once`);
            }
            const values = stringObject(locales.entries.get(lang), part.sourceFile, `${domain}.${lang}`, errors);
            for (const [key, value] of values) {
                if (messages.has(key)) errors.push(`LOCALES.${lang} contains duplicate key ${key}`);
                messages.set(key, value);
            }
        }
    }
    validateParallelMessages(en, zh, 'LOCALES.en', 'LOCALES.zh-cn', errors);

    const referencedKeys = new Set();
    for (const filePath of collectFiles(path.join(root, 'src'), file => file.endsWith('.ts') || file.endsWith('.tsx'))) {
        const text = decodeUtf8Strict(filePath);
        for (const match of text.matchAll(/i18n\.get\(\s*['"]([^'"]+)['"]/g)) referencedKeys.add(match[1]);
    }
    for (const key of referencedKeys) {
        if (!en.has(key)) errors.push(`LOCALES is missing referenced key ${key}`);
    }

    const readerPath = path.join(root, 'webview', 'manual-reader', 'src', 'readerI18n.ts');
    const reader = objectVariable(readerPath, 'messages');
    const readerLocaleObjects = objectEntries(reader.node, reader.sourceFile);
    for (const key of readerLocaleObjects.duplicates) errors.push(`reader messages contains duplicate locale ${key}`);
    const readerLocales = readerLocaleObjects.entries;
    const readerEn = literalObjectEntries(readerLocales.get('en'), reader.sourceFile, 'reader messages.en', errors);
    const readerZh = literalObjectEntries(readerLocales.get('zh'), reader.sourceFile, 'reader messages.zh', errors);
    for (const key of readerEn.duplicates) errors.push(`reader messages.en contains duplicate key ${key}`);
    for (const key of readerZh.duplicates) errors.push(`reader messages.zh contains duplicate key ${key}`);
    for (const key of setDifference(new Set(readerEn.entries.keys()), new Set(readerZh.entries.keys()))) {
        errors.push(`reader messages.zh is missing key ${key}`);
    }
    for (const key of setDifference(new Set(readerZh.entries.keys()), new Set(readerEn.entries.keys()))) {
        errors.push(`reader messages.en is missing key ${key}`);
    }
}

function validateManifestLocalization(manifest, errors) {
    const isLocalized = value => typeof value === 'string' && /^%[^%]+%$/.test(value);
    const requireLocalized = (value, location) => {
        if (!isLocalized(value)) errors.push(`manifest user-facing text is not localized: ${location}`);
    };

    requireLocalized(manifest.description, 'description');
    for (const [index, command] of (manifest.contributes.commands || []).entries()) {
        requireLocalized(command.title, `contributes.commands[${index}].title`);
    }
    for (const [index, container] of (manifest.contributes.viewsContainers?.activitybar || []).entries()) {
        requireLocalized(container.title, `contributes.viewsContainers.activitybar[${index}].title`);
    }
    for (const [viewGroup, views] of Object.entries(manifest.contributes.views || {})) {
        for (const [index, view] of views.entries()) {
            requireLocalized(view.name, `contributes.views.${viewGroup}[${index}].name`);
        }
    }
    for (const [index, welcome] of (manifest.contributes.viewsWelcome || []).entries()) {
        requireLocalized(welcome.contents, `contributes.viewsWelcome[${index}].contents`);
    }
    for (const group of [manifest.contributes.configuration].flat().filter(Boolean)) {
        if (group.title !== undefined) requireLocalized(group.title, 'contributes.configuration.title');
    }
    for (const [name, property] of Object.entries(Object.assign({}, ...[manifest.contributes.configuration].flat().map(group => group?.properties)))) {
        if (property.description !== undefined) requireLocalized(property.description, `${name}.description`);
        if (property.markdownDescription !== undefined) requireLocalized(property.markdownDescription, `${name}.markdownDescription`);
        for (const [index, description] of (property.enumDescriptions || []).entries()) {
            requireLocalized(description, `${name}.enumDescriptions[${index}]`);
        }
    }
    for (const [name, color] of Object.entries(manifest.contributes.colors || {})) {
        requireLocalized(color.description, `contributes.colors.${name}.description`);
    }
    for (const key of ['iconThemes', 'productIconThemes']) {
        for (const [index, theme] of (manifest.contributes[key] || []).entries()) {
            requireLocalized(theme.label, `contributes.${key}[${index}].label`);
        }
    }
}

module.exports = { flatJsonKeysWithoutDuplicates, validateParallelMessages, validateRuntimeLocalization, validateManifestLocalization };
