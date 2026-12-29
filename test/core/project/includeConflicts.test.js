'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { checkIncludes, sameBytes } = require('../../../out/core/project/includeConflicts');
const { buildProjectIndex } = require('../../../out/core/project/projectIndexer');

function makeModel(temporary) {
    const dir = temporary(path.join(require('os').tmpdir(), 'include-matches-'));
    const [a,b,c] = ['当前', '版本 B', 'C'].map(name => {
        fs.mkdirSync(path.join(dir, name));
        return path.join(dir, name, 'wall.key');
    });
    fs.writeFileSync(a, '*KEYWORD\n*END\n');
    const main = path.join(path.dirname(a), 'main.k');
    const row = { fromFile: main, fileName: 'wall.key', filePath: a, lineIndex: 4 };
    return {a,b,c,main,row};
}

describe('Include file conflicts', function () {
    this.timeout(30000);
    const temporary = require('../../support/tempDirectories').trackTempDirectories();
    let a, b, c, main, row;
    beforeEach(() => {
        ({a,b,c,main,row} = makeModel(temporary));
    });
    const run = (files = [a,b,c], rows = [row], current, stat) => checkIncludes(rows,
        new Map([[main, files.map(file => path.dirname(file))]]), current, stat);
    it('never reads a single target or absolute path', async () => {
        let count = 0;
        const probe = () => { count++; };
        await run([a], [row], undefined, probe);
        await run(undefined, [{...row,fileName:a}], undefined, probe);
        assert.equal(count, 0);
    });
    it('keeps independent copies, search order and the actual chosen file', async () => {
        fs.copyFileSync(a, b); fs.copyFileSync(a, c);
        const result = await run([a,c,b,b]);
        assert.deepEqual(result.conflicts[0].alternatives, [c,b]);
        assert.equal(result.conflicts[0].filePath, a);
    });
    it('ignores aliases and detects a new file without changing the first hit', async () => {
        fs.linkSync(a,b);
        assert.equal((await run()).conflicts.length, 0);
        fs.copyFileSync(a,c);
        assert.deepEqual((await run()).conflicts[0].alternatives,[c]);
        fs.unlinkSync(c);
        assert.equal((await run()).conflicts.length,0);
    });
    it('keeps other parents separate, probes repeated transform targets once', async () => {
        fs.copyFileSync(a,b);
        const reads = [];
        const result = await run([a,b], [row,{...row,lineIndex:6,keyword:'*INCLUDE_TRANSFORM'},{...row,fromFile:b}],
            undefined, (...args) => { reads.push(args[0]); return fs.promises.stat(...args); });
        assert.equal(result.conflicts.length,2);
        assert.deepEqual(reads,[b,a]);
    });
    it('deduplicates unreachable directories, ignores missing files and stops scheduling after cancellation', async () => {
        const fail = async () => { throw Object.assign(new Error(),{code:'EACCES'}); };
        const res = await run(undefined,[row,row],undefined,fail);
        assert.equal(res.conflicts.length,0); assert.equal(res.unavailable.size,2);
        assert.equal((await run()).unavailable.size,0);
        let n=0;
        await run(undefined,[row],()=>n===0,async()=> {n++;return fail();});
        assert.equal(n,1);
    });
    it('ignores repeated paths and aliases reached through a junction', async () => {
        const alias = path.join(path.dirname(c),'link');
        fs.symlinkSync(path.dirname(a),alias,process.platform === 'win32' ? 'junction' : 'dir');
        try {
            const files = [a,a,path.join(alias,'wall.key')];
            if (process.platform === 'win32') files.push(a.toUpperCase());
            assert.equal((await run(files)).conflicts.length,0);
        } finally { fs.unlinkSync(alias); }
    });
    it('does not scan unrelated basenames or a directory named like a deck',async()=>{
        fs.mkdirSync(b);
        fs.mkdirSync(path.join(path.dirname(c),'rear'));
        fs.copyFileSync(a,path.join(path.dirname(c),'rear','wall.key'));
        assert.equal((await run()).conflicts.length,0);
    });
    it('keeps the selected parent scope and the first existing target after a miss',async()=>{
        fs.unlinkSync(a); fs.writeFileSync(b,'b'); fs.writeFileSync(c,'c');
        const selected = {...row,filePath:b};
        assert.deepEqual((await run([a,b,c],[selected])).conflicts[0].alternatives,[c]);
        assert.equal((await run([a,b],[selected])).conflicts.length,0);
    });
    it('bounds simultaneous requests for 800 occurrences and caches missing paths per scan',async()=>{
        const rows = Array.from({length:800},(_,lineIndex)=>({...row,lineIndex}));
        let busy=0,peak=0,calls=0;
        const probe = async(...args)=>{
            calls++; peak=Math.max(peak,++busy);
            try { await new Promise(resolve=>setTimeout(resolve,10));return await fs.promises.stat(...args); }
            finally { busy--; }
        };
        fs.copyFileSync(a,c);
        const {conflicts}=await run([a,b,c],rows,undefined,probe);
        assert.equal(conflicts.length,800);assert.equal(calls,3);assert.ok(peak<=2);
    });
    it('compares bytes across chunk boundaries, including whitespace', async () => {
        fs.writeFileSync(a,'1'.repeat(65536)+' ');
        fs.copyFileSync(a,b);
        assert.equal(await sameBytes(a,b,()=>true),true);
        assert.equal(await sameBytes(a,b,()=>false),false);
        fs.writeFileSync(b,'1'.repeat(65536)+'\t');
        assert.equal(await sameBytes(a,b,()=>true),false);
        fs.writeFileSync(b,'1');
        assert.equal(await sameBytes(a,b,()=>true),false);
    });
    it('uses effective paths of the main deck and does not index the backup', async () => {
        fs.writeFileSync(b,'*KEYWORD\n*INCLUDE\nunknown.key\n*END');
        fs.writeFileSync(main,'*KEYWORD\n*INCLUDE_PATH_RELATIVE\n../版本 B\n*INCLUDE\nwall.key\n*END\n');
        const snapshot=await buildProjectIndex(main,{includeGraphOnly:true});
        assert.equal(snapshot.files.includes(b),false);
        assert.equal(snapshot.missingFiles.length,0);
        const result=await checkIncludes(snapshot.graph.includeOccurrences,snapshot.effectiveSearchPathsByFile);
        assert.deepEqual(result.conflicts[0].alternatives,[b]);
    });
});
