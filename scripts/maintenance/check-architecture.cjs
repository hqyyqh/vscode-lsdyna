'use strict';

const path = require('node:path');
const ts = require('typescript');
const { collectFiles, decodeUtf8Strict } = require('./contract-files.cjs');

const entry = 'src/extension.ts';
const activation = 'src/client/runtime/activation.ts';
const internal = 'src/client/runtime/internalApi.ts';

function fileLimit(file) {
    if (file === entry) return 300;
    if (file === activation) return 500;
    if (!file.startsWith('src/')) return 1000;
    return file.startsWith('src/core/') ? 800 : 600;
}

function reference(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const clause = node.importClause;
        const bindings = clause?.namedBindings ?? node.exportClause;
        const types = node.isTypeOnly || clause?.isTypeOnly ||
            (!clause?.name && bindings?.elements?.length && bindings.elements.every(item => item.isTypeOnly));
        return [node.moduleSpecifier, types];
    }
    if (ts.isExternalModuleReference(node)) return [node.expression, node.parent.isTypeOnly];
    if (ts.isImportTypeNode(node)) return [node.argument.literal, true];
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) return [node.arguments[0], false];
    return [];
}

function restrictedTestCall(call) {
    const callee = call.expression;
    if (ts.isIdentifier(callee)) return ['xit', 'xdescribe', 'xcontext', 'xspecify'].includes(callee.text);
    if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return false;
    const method = callee.name ?? callee.argumentExpression;
    if (!callee.name && !ts.isStringLiteralLike(method)) return false;
    return ts.isIdentifier(callee.expression) &&
        ['it', 'describe', 'test', 'suite', 'context', 'specify'].includes(callee.expression.text) &&
        ['only', 'skip'].includes(method.text);
}

function usesTestApi(node) {
    if (ts.isPropertyAccessExpression(node)) return node.name.text === '_internals';
    if (ts.isElementAccessExpression(node))
        return ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === '_internals';
    if (ts.isBindingElement(node) || ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) {
        const key = node.propertyName ?? node.name;
        return (ts.isComputedPropertyName(key) ? key.expression : key).text === '_internals';
    }
    return false;
}

function checkEntry(source, errors) {
    const expected = new Map([
        ['activate', './client/runtime/activation'],
        ['deactivate', './client/runtime/activation'],
        ['_internals', './client/runtime/internalApi'],
    ]);
    for (const node of source.statements) {
        if (!ts.isExportDeclaration(node) || node.isTypeOnly || !node.exportClause ||
            !ts.isNamedExports(node.exportClause) || !node.exportClause.elements.length) {
            errors.push(entry + ' must contain only lifecycle and test re-exports');
            continue;
        }
        for (const item of node.exportClause.elements) {
            if (item.isTypeOnly || item.propertyName || !node.moduleSpecifier ||
                expected.get(item.name.text) !== node.moduleSpecifier.text)
                errors.push(entry + ' unexpected export ' + item.name.text);
            else expected.delete(item.name.text);
        }
    }
    if (expected.size) errors.push(entry + ' missing exports ' + [...expected.keys()].join(', '));
}

function checkArchitecture(sources, baseline = {}) {
    const errors = [];
    const sizes = {};
    const graph = new Map();
    const paths = new Map([...sources.keys()].map(file => [file.toLowerCase(), file]));
    const host = { fileExists: candidate => paths.has(candidate.toLowerCase()), readFile: candidate => sources.get(candidate) };
    const options = { moduleResolution: ts.ModuleResolutionKind.Node10, allowJs: true };
    for (const [file, text] of sources) {
        const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
        const production = file.startsWith('src/');
        const edges = new Set();
        if (production) graph.set(file, edges);
        const line = pos => source.getLineAndCharacterOfPosition(pos).line + 1;
        function measure(key, count, limit, start) {
            if (count <= limit) return;
            const record = sizes[file] ??= {};
            const index = (record[key] ??= []).push(count) - 1;
            const counts = baseline[file]?.[key];
            const allowed = Array.isArray(counts) && Number.isSafeInteger(counts[index]) ? counts[index] : limit;
            if (count > allowed) errors.push(file + ':' + start + ' ' + key + ' has ' + count +
                ' lines (review above ' + limit + ', baseline ' + allowed + ')');
        }
        measure('<file>', line(Math.max(0, text.length - 1)), fileLimit(file), 1);
        if (file === entry) checkEntry(source, errors);

        function visit(node) {
            if (file.startsWith('test/') && ts.isCallExpression(node) && restrictedTestCall(node))
                errors.push(file + ':' + line(node.getStart(source)) + ' remove ' + node.expression.getText(source));
            if (ts.isFunctionLike(node) && node.body) {
                const start = line(node.getStart(source));
                const name = node.name ?? node.parent.name;
                const title = ts.isCallExpression(node.parent) && node.parent.arguments[0];
                const key = name?.getText(source) || (title && ts.isStringLiteralLike(title) && title.text) || '<callback>';
                measure('function ' + key, line(node.end) - start + 1, 100, start);
            }
            if (production) {
                const [spec, typeOnly] = reference(node);
                if (spec && ts.isStringLiteralLike(spec) && spec.text.startsWith('.')) {
                    const resolved = ts.resolveModuleName(spec.text, file, options, host).resolvedModule?.resolvedFileName;
                    const target = resolved && (sources.has(resolved) ? resolved : paths.get(resolved.toLowerCase()));
                    if (target) {
                        if (target !== resolved) errors.push(file + ' import case mismatch: ' + resolved + ' vs ' + target);
                        if (file.startsWith('src/core/') && (target.startsWith('src/client/') || target === entry))
                            errors.push(file + ' core cannot depend on ' + target);
                        if (target === internal && file !== entry)
                            errors.push(file + ' cannot import the test API');
                        if (!typeOnly) edges.add(target);
                    }
                }
                if (file !== internal && file !== entry && usesTestApi(node))
                    errors.push(file + ':' + line(node.getStart(source)) + ' production use of _internals');
            }
            ts.forEachChild(node, visit);
        }
        visit(source);
    }
    const active = new Set();
    const done = new Set();
    function visitModule(file) {
        if (active.has(file)) {
            const chain = [...active];
            errors.push('Runtime cycle: ' + chain.slice(chain.indexOf(file)).concat(file).join(' -> '));
            return;
        }
        if (done.has(file)) return;
        active.add(file);
        for (const target of graph.get(file) ?? []) visitModule(target);
        active.delete(file);
        done.add(file);
    }
    for (const file of graph.keys()) visitModule(file);
    return { errors, sizes };
}

function projectSources(root) {
    const sources = new Map();
    for (const dir of ['src', 'test', 'scripts']) {
        for (const file of collectFiles(path.join(root, dir), name => /\.[cm]?[jt]sx?$/.test(name)))
            sources.set(path.relative(root, file).split(path.sep).join('/'), decodeUtf8Strict(file));
    }
    return sources;
}

module.exports = { checkArchitecture, projectSources };

if (require.main === module) {
    const sources = projectSources(path.resolve(__dirname, '../..'));
    if (!sources.has(entry) || !sources.has(activation)) throw Error('Missing extension or activation source');
    const { errors } = checkArchitecture(sources, require('./architecture-baseline.json'));
    for (const error of errors) console.error(error);
    if (errors.length) process.exitCode = 1;
    else console.log('Architecture checks passed for ' + sources.size + ' files.');
}
