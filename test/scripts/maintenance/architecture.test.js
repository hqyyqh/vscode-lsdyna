'use strict';

const assert = require('node:assert/strict');
const { checkArchitecture } = require('../../../scripts/maintenance/check-architecture.cjs');
const { scripts } = require('../../../package.json');

function check(files, baseline) {
    return checkArchitecture(new Map(Object.entries(files)), baseline);
}

describe('architecture checks', () => {
    it('keeps the shared CI contracts command fail-fast', () => {
        assert.match(scripts['check:contracts'], /^npm run check:architecture && node scripts\/(maintenance\/validate-project-contracts|release\/validate-public-source-contracts)\.cjs$/);
        assert.equal(scripts['check:architecture'], 'node scripts/maintenance/check-architecture.cjs');
    });

    it('rejects focused and disabled suites without flagging comments or conditional skips', () => {
        const errors = code => check({ 'test/x.js': code }).errors;
        for (const call of ['describe.only', 'it.skip', 'xit', 'xcontext', 'xdescribe', 'xspecify', 'test["only"]', "suite['skip']"])
            assert.equal(errors(call + '("x", fn);').length, 1, call);
        assert.deepEqual(errors('// test.only()\nthis.skip(); obj.skip(); it[method]();'), []);
    });

    it('allows only the lifecycle and test re-exports at the entry', () => {
        const entry = "export {activate, deactivate} from './client/runtime/activation';\n" +
            "export {_internals} from './client/runtime/internalApi';";
        const errors = text => check({ 'src/extension.ts': text }).errors;
        assert.deepEqual(errors(entry), []);
        assert.ok(errors(entry + '\nstart();').length);
        assert.ok(errors(entry.replace('activate,', 'other as activate,')).length);
        assert.ok(errors(entry.replace('deactivate', '')).length);
        assert.ok(errors(entry + '\nexport * from "./other";').length);
    });

    it('detects type-only core back edges, test imports and bracket access', () => {
        const result = check({
            'src/core/a.ts': "import type {A} from '../client/a.js';",
            'src/client/a.ts': "const api = require('./runtime/internalApi'); api['_internals'];",
            'src/client/runtime/internalApi.ts': 'export const _internals = {};',
        });
        assert.equal(result.errors.length, 3);
        assert.match(result.errors.join('\n'), /core cannot depend/);
        const errors = code => check({ 'src/core/x.ts': code }).errors;
        assert.deepEqual(errors('// _internals\nconst metadata = {_internals: "_internals"};'), []);
        for (const code of ["const {'_internals': api} = ext;", "const {['_internals']: api} = ext;",
            'ext?._internals;', 'import {_internals as api} from "../extension";'])
            assert.equal(errors(code).length, 1, code);
    });

    it('follows local runtime edges while ignoring explicit type imports and exports', () => {
        const errors = code => check({
            'src/a.ts': code,
            'src/b/index.ts': "export * from '../c';",
            'src/c.js': "require('./a.js');",
        }).errors;
        for (const code of ["import './b';", "import('./b');", "import {type X, y} from './b';"])
            assert.match(errors(code).join('\n'), /Runtime cycle: src\/a.ts -> src\/b\/index.ts -> src\/c.js -> src\/a.ts/);
        for (const code of ["import {type X} from './b';", "export type {X} from './b';", "type X = import('./b').X;"])
            assert.deepEqual(errors(code), []);
    });

    it('does not lose Windows references that would fail on a case-sensitive runner', () => {
        const { errors } = check({ 'src/core/a.ts': "require('../Client/API')", 'src/client/api.ts': '' });
        assert.match(errors.join('\n'), /import case mismatch/);
        assert.match(errors.join('\n'), /core cannot depend/);
    });

    it('counts physical lines consistently at each review threshold', () => {
        for (const [file, limit] of Object.entries({
            'src/client/runtime/activation.ts': 500, 'src/core/x.ts': 800,
            'src/client/x.ts': 600, 'test/x.js': 1000, 'scripts/x.cjs': 1000,
        })) {
            const text = '// x\r\n'.repeat(limit);
            assert.deepEqual(check({ [file]: text }).errors, []);
            assert.equal(check({ [file]: text + '// extra' }).errors.length, 1);
        }
    });

    it('blocks growth and new long functions even in an existing oversized file', () => {
        const fn = (name, lines) => 'function ' + name + '(){\n' + '// x\n'.repeat(lines - 2) + '}\n';
        const files = (lines, extra = '') => ({ 'src/x.ts': '// x\n'.repeat(510) + fn('old', lines) + extra });
        const { sizes } = check(files(105));
        assert.equal(check(files(106), { 'src/x.ts': { 'function old': ['invalid'] } }).errors.length, 2);
        assert.deepEqual(check(files(104), sizes).errors, []);
        assert.equal(check(files(106), sizes).errors.length, 2);
        assert.equal(check(files(105, fn('newFn', 101)), sizes).errors.length, 2);
        assert.deepEqual(check({ 'src/x.ts': fn('small', 100) }).errors, []);
    });
});
