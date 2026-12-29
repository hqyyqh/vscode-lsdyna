'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { saveRenameBatch } = require('../../../out/core/edit/renameBatch');

const guard = { check() {}, async validate() {} };
const row = (n, before = '&old', after = '&value') => [n, { before, after }];

describe('Direct parameter rename', function () {
    let dir, a, b, batch;
    beforeEach(async () => {
        dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'dynasense-rename-test-'));
        a = path.join(dir, 'main.key');
        b = path.join(dir, 'mesh.key');
        for (const file of [a, b]) await fs.writeFile(file, '&old\n');
        batch = new Map([a, b].map(file => [file, new Map([row(0)])]));
    });
    afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

    it('preserves the BOM, mixed newlines, a split UTF-8 row and end of file without a newline', async () => {
        const head = '\uFEFFRold,2\r\n';
        const filler = '$'.repeat(1048576 - Buffer.byteLength(head) - 2) + '\n';
        const data = name => '\uFEFFR' + name + ',2\r\n' + filler + '表&' + name + '\r\n&' + name + '\n&' + name;
        await fs.writeFile(b, data('old'));
        batch.set(b, new Map([row(4), row(0, 'Rold,2', 'Rvalue,2'), row(2, '表&old', '表&value'), row(3)]));
        const undo = await saveRenameBatch(batch, guard);
        assert.equal(await fs.readFile(b, 'utf8'), data('value'));
        assert.equal(await fs.readFile(a, 'utf8'), '&value\n');
        await saveRenameBatch(undo.rows, guard, undo.hashes);
        assert.equal(await fs.readFile(b, 'utf8'), data('old'));
        assert.equal(await fs.readFile(a, 'utf8'), '&old\n');
        assert.deepEqual((await fs.readdir(dir)).sort(), ['main.key', 'mesh.key']);
    });
    it('rejects a stale row and an external change before installing any file', async () => {
        batch.get(b).set(...row(4));
        await assert.rejects(saveRenameBatch(batch, guard), /renameChanged/);
        batch.get(b).delete(4);
        await assert.rejects(saveRenameBatch(batch, { ...guard, validate: () => fs.writeFile(a, 'external') }), /renameChanged/);
        assert.equal(await fs.readFile(a, 'utf8'), 'external');
        assert.equal(await fs.readFile(b, 'utf8'), '&old\n');
    });
    it('rolls back the first file if the operation is cancelled during the second replacement', async () => {
        let publishing = false;
        await assert.rejects(saveRenameBatch(batch, {
            async validate() { publishing = true; },
            check(file) { if (publishing && file === b) throw Error('cancelled'); },
        }), /cancelled/);
        for (const file of [a, b]) assert.equal(await fs.readFile(file, 'utf8'), '&old\n');
        assert.equal((await fs.readdir(dir)).length, 2);
    });
    it('does not overwrite an external edit on rollback and reports its retained backup', async () => {
        let publishing = false;
        const conflict = await saveRenameBatch(batch, {
            async validate() { publishing = true; },
            check(file) {
                if (publishing && file === b) {
                    require('node:fs').writeFileSync(a, 'external');
                    throw Error('cancelled');
                }
            },
        }).catch(error => error);
        assert.equal(conflict.reason, 'renameRecovery');
        assert.equal(await fs.readFile(conflict.file, 'utf8'), '&old\n');
        assert.equal(await fs.readFile(a, 'utf8'), 'external');
    });
    it('refuses undo after an unrelated edit, even if target rows still match', async () => {
        const undo = await saveRenameBatch(batch, guard);
        await fs.appendFile(b, 'external');
        await assert.rejects(saveRenameBatch(undo.rows, guard, undo.hashes), /renameChanged/);
        assert.equal(await fs.readFile(a, 'utf8'), '&value\n');
        assert.equal(await fs.readFile(b, 'utf8'), '&value\nexternal');
    });
    it('never breaks pre-existing hard links', async () => {
        await fs.link(b, path.join(dir, 'alias.key'));
        await assert.rejects(saveRenameBatch(batch, guard), /renameReadOnly/);
        assert.equal(await fs.readFile(a, 'utf8'), '&old\n');
    });
});
