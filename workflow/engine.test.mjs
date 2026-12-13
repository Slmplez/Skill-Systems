import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {advance} from './engine.mjs';

test('two producers at revision zero publish one version; a stale retry cannot advance its successor', async t => {
  const dir=await mkdtemp(join(tmpdir(),'workflow-race-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const first={goal:'prepare',inputs:[],expected:['rows.json']};
  const next={goal:'render',inputs:['rows.json'],expected:['result.txt']};
  const body='test guide';
  const pin={uri:'skill://proof/test/SKILL.md',body,sha256:createHash('sha256').update(body).digest('hex')};
  let executions=0, release;
  const overlap=new Promise(resolve=>{release=resolve;});
  const ports={bind:async()=>pin,execute:async()=>{
    const attempt=++executions;
    if(attempt===2)release();
    await overlap;
    return {files:{'rows.json':Buffer.from(String(attempt))},next};
  }};
  const [a,b]=await Promise.all([advance(dir,first,ports,0),advance(dir,first,ports,0)]);
  assert.deepEqual(a,b);
  assert.equal(a.revision,1);
  const bytes=await readFile(a.files['rows.json']);
  assert.ok(['1','2'].includes(bytes.toString()));
  assert.deepEqual(await advance(dir,first,{},0),a);
  const bad={bind:async()=>pin,execute:async()=>({files:{'result.txt':bytes},next:{...next,inputs:['unknown']}})};
  await assert.rejects(advance(dir,first,bad,1),/Unpublished input/);
  const complete=await advance(dir,first,{execute:async(_,need,read)=>{
    assert.deepEqual(need,next);
    await assert.rejects(read('unlisted'),/Undeclared input/);
    return {files:{'result.txt':await read('rows.json')},next:null};
  }},1);
  assert.equal(complete.status,'done');
  assert.equal(complete.revision,2);
  assert.deepEqual(await readFile(complete.files['result.txt']),bytes);
});

function file(name, body) {
  return {uri:'skill://proof/manual/'+name, body, sha256:createHash('sha256').update(body).digest('hex')};
}

test('postcommit routing reads durable products and restores the exact executable and attachments', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'workflow-routing-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const first={goal:'extract',inputs:['invoices.pdf'],expected:['rows.json']};
  const pin={...file('SKILL.md','consult layout'),program:'return read("invoices.pdf")',
    attachments:[file('layout.md','Use whole cents.')]};
  const start=async (binding,ports)=>advance(dir,first,{bind:()=>binding,...ports},0);
  await assert.rejects(start({...pin,attachments:[{...pin.attachments[0],body:'changed'}]},{}),/digest/);
  const child=spawnSync(process.execPath,['--input-type=module','-e',`
    import {advance} from ${JSON.stringify(new URL('./engine.mjs',import.meta.url).href)};
    await advance(${JSON.stringify(dir)},${JSON.stringify(first)},{
      bind:()=>(${JSON.stringify(pin)}),execute:()=>process.exit(72)
    },0);`]);
  assert.equal(child.status,72,String(child.stderr));
  const committed=await advance(dir,null,{execute(binding){
    assert.deepEqual(binding,pin);
    return {files:{'rows.json':Buffer.from('[4]')},next:null,routeAfterCommit:true};
  }},0);
  assert.equal(committed.status,'need');
  assert.deepEqual(await advance(dir,null,{},0),committed);
  const successor={goal:'compare',inputs:['rows.json','ledger.json'],expected:['diff.json']};
  await assert.rejects(advance(dir,null,{route:()=>successor},1),/Unpublished input: ledger.json/);
  await assert.rejects(advance(dir,null,{externalInputs:['ledger.json'],route:()=>({...successor,expected:['ledger.json']})},1),/overwrite/);
  let routes=0;
  const missed=await advance(dir,null,{externalInputs:['ledger.json'],async route({revision,files}){
    assert.equal(revision,1);
    assert.equal(await readFile(files['rows.json'],'utf8'),'[4]');
    routes++;
    return successor;
  },bind:()=>null},1);
  assert.equal(routes,1);
  assert.equal(missed.status,'noMatch');
  const compared=await advance(dir,null,{bind(task){assert.deepEqual(task,successor);return pin;},
    execute:async()=>({files:{'diff.json':Buffer.from('[]')},next:null,routeAfterCommit:true})},1);
  assert.equal(compared.revision,2);
  const done=await advance(dir,null,{route:()=>null},2);
  assert.equal(done.status,'done');
  assert.deepEqual(await advance(dir,null,{},2),done);
});

test('concurrent model proposals persist one successor for the committed revision',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'workflow-route-race-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const pin=file('SKILL.md','manual');
  const base={goal:'copy',inputs:[],expected:['rows.json']};
  await advance(dir,base,{bind:()=>pin,execute:()=>({files:{'rows.json':Buffer.from('[]')},next:null,routeAfterCommit:true})},0);
  let joined=0,release;
  const gate=new Promise(r=>{release=r;});
  const ports={async route(){
    const id=++joined;
    if(id===2)release();
    await gate;
    return {goal:'choice '+id,inputs:['rows.json'],expected:['note.json']};
  },bind:()=>pin,execute:(_,task)=>({files:{'note.json':Buffer.from(task.goal)},next:null})};
  const pair=await Promise.all([advance(dir,null,ports,1),advance(dir,null,ports,1)]);
  assert.equal(pair[0].status,'done');
  assert.deepEqual(pair[0],pair[1]);
  const db=new DatabaseSync(join(dir,'run.sqlite'));
  try {
    const rows=db.prepare('SELECT rev,next FROM routes').all();
    assert.equal(rows.length,1);
    assert.equal(await readFile(pair[0].files['note.json'],'utf8'),JSON.parse(rows[0].next).goal);
  } finally {db.close();}
});
