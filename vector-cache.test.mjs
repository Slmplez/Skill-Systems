import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash,hash} from 'node:crypto';
import {copyFile,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {openVectorCache} from './vector-cache.mjs';

async function fixture(t) {
  const directory=await mkdtemp(path.join(tmpdir(),'vector-cache-'));
  const file=path.join(directory,'vectors.sqlite');
  const handles=[];
  t.after(async()=>{
    for(const handle of handles)if(handle.isOpen!==false)handle.close();
    await rm(directory,{recursive:true,force:true});
  });
  function open(kind='edge') {
    const cache=openVectorCache(directory,kind);
    handles.push(cache);
    return cache;
  }
  function inspect() {
    const db=new DatabaseSync(file);
    handles.push(db);
    return db;
  }
  return {directory,file,open,inspect};
}

function basis(index=0,dimensions=384) {
  const vector=new Float32Array(dimensions);
  vector[index]=1;
  return vector;
}

test('a subarray survives restart, isolated by model and document digest, without plaintext keys',async t=>{
  const {directory,file,open}=await fixture(t);
  const first=open();
  const key=hash('sha256',JSON.stringify(['identical metadata','digest-1']));
  const next=hash('sha256',JSON.stringify(['identical metadata','digest-2']));
  const batch=basis(391,768);
  first.put(key,batch.subarray(384));
  batch.fill(0);
  first.close();
  first.close();
  assert.ok(!(await readFile(file)).includes(key));
  const edge=open();
  assert.deepEqual(edge.get(key),basis(7));
  edge.get(key).fill(0);
  assert.deepEqual(edge.get(key),basis(7));
  assert.equal(edge.get(next),undefined);
  const gpu=open('skillret');
  assert.equal(gpu.get(key),undefined);
  gpu.put(key,basis(987,1024));
  assert.deepEqual(gpu.get(key),basis(987,1024));
  assert.deepEqual(edge.get(key),basis(7));
  assert.throws(()=>openVectorCache(directory,'e5'),/Unsupported/);
});

test('a worker or model pin change invalidates old vectors',async t=>{
  const {directory}=await fixture(t);
  const module=path.join(directory,'vector-cache.mjs');
  await copyFile(new URL('./vector-cache.mjs',import.meta.url),module);
  const worker=path.join(directory,'encode.py');
  const config=path.join(directory,'setup-embeddings.py');
  await writeFile(worker,'first encoder');
  await writeFile(config,'first checkpoint');
  const {openVectorCache}=await import(pathToFileURL(module));
  for(const change of [null,worker,config]){
    if(change)await writeFile(change,'new version');
    const cache=openVectorCache(directory,'edge');
    try{
      assert.equal(cache.get('id'),undefined);
      cache.put('id',basis());
      assert.deepEqual(cache.get('id'),basis());
    }finally{cache.close();}
  }
});

test('damaged records miss and are replaceable; bad writes preserve the last good record',async t=>{
  const {open,inspect}=await fixture(t);
  const cache=open();
  cache.put('k',basis());
  const db=inspect();
  const {id}=db.prepare('SELECT id FROM vectors').get();
  const damage=db.prepare('UPDATE vectors SET bytes=?,checksum=? WHERE id=?');
  const checksum=bytes=>createHash('sha256').update(id).update(bytes).digest();
  const corruptions=[
    {broken:basis(1),digest:Buffer.alloc(32)},
    {broken:basis(0,3)},
    {broken:new Float32Array(384)},
    {broken:basis().fill(NaN)},
    {broken:basis().fill(Infinity)}
  ];
  for(const {broken,digest} of corruptions){
    const bytes=Buffer.from(broken.buffer);
    damage.run(bytes,digest??checksum(bytes),id);
    assert.equal(cache.get('k'),undefined);
    cache.put('k',basis());
    assert.deepEqual(cache.get('k'),basis());
  }
  for(const invalid of [new Float64Array(384),basis(1,1024),new Float32Array(384),basis().fill(NaN)]){
    assert.throws(()=>cache.put('k',invalid),TypeError);
    assert.deepEqual(cache.get('k'),basis());
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM vectors').get().count,1);
});

test('concurrent processes can create and update one WAL cache without partial reads',async t=>{
  const {directory,open,inspect}=await fixture(t);
  const module=new URL('./vector-cache.mjs',import.meta.url).href;
  const program=`
    import {openVectorCache} from '${module}';
    const [dir,label]=process.argv.slice(1);
    const cache=openVectorCache(dir,'edge');
    const v=new Float32Array(384);
    v[Number(label)]=1;
    try{
      for(let i=0;i<80;i++){
        cache.put(label,v);
        cache.put('shared',v);
        if(!cache.get('shared')||cache.get(label)[Number(label)]!==1)throw Error('Invalid read');
      }
    }finally{cache.close();}
  `;
  const labels=['1','2','3','4'];
  const runs=await Promise.allSettled(labels.map(label=>promisify(execFile)(process.execPath,
    ['--input-type=module','-e',program,directory,label],{windowsHide:true,timeout:20000})));
  for(const run of runs)if(run.status==='rejected')throw run.reason;
  const cache=open();
  for(const label of labels)assert.deepEqual(cache.get(label),basis(Number(label)));
  assert.ok(labels.some(label=>cache.get('shared')[Number(label)]===1));
  assert.equal(inspect().prepare('PRAGMA journal_mode').get().journal_mode,'wal');
});
