import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {snapshot} from './hub.mjs';
import {openRegistry} from './registry.mjs';
import {denseIndex, hybridIndex, startEncoder} from './semantic.mjs';

function recordingEncoder(vector) {
  const calls=[];
  return {kind:'skillret', dimensions:2, calls, async encode(texts) {
    calls.push(texts);
    return Float32Array.from(texts.flatMap(vector));
  }};
}

test('unit-normalized document fusion uses the published body and refreshes only changed vectors', async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'hub-fusion-'));
  const store=await openRegistry(path.join(dir,'data'));
  t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true});});
  const root=path.join(dir,'skills');
  const skill=path.join(root,'manual');
  await mkdir(skill,{recursive:true});
  const save=body=>writeFile(path.join(skill,'SKILL.md'),'---\nname: manual\ndescription: Guide\n---\n'+body+'\n');
  await save('Blue body');
  const encoder=recordingEncoder(text=>text.includes('Blue body') ? [0,1] : [1,0]);
  const local=await snapshot(root,'local',{}, {encoder,fusion:true});
  const hits=await local.dense('select');
  assert.ok(Math.abs(hits[0].score-Math.SQRT1_2)<1e-6);
  assert.deepEqual(encoder.calls[0],['manual | Guide']);
  assert.match(encoder.calls[1][0],/^manual \| Guide \| ---[\s\S]+Blue body$/);
  assert.match(encoder.calls[2][0],/^Instruct: .+\nQuery: select$/);

  const refresh=()=>snapshot(null,null,{}, {registry:store,encoder,fusion:true});
  const old=await store.importSkill('team',skill);
  const first=await refresh();
  assert.equal(encoder.calls.length,3,'unchanged content under a different URI can reuse a vector');
  await writeFile(path.join(skill,'ref.txt'),'attachment');
  const next=await store.importSkill('team',skill);
  const second=await refresh();
  assert.notEqual(old.uri,next.uri);
  assert.equal(encoder.calls.length,3,'attachment-only edit must not trigger inference');
  await save('New content');
  const last=await store.importSkill('team',skill);
  const third=await refresh();
  assert.equal(encoder.calls.length,5);
  assert.equal((await first.dense('select'))[0].uri,old.uri);
  assert.equal((await second.dense('select'))[0].uri,next.uri);
  const [newest]=await third.dense('select');
  assert.equal(newest.uri,last.uri);
  assert.equal(newest.score,1);
});

test('hybrid voting merges by URI, preserves exact identifiers and can return no candidates', async()=>{
  const hits=Array.from({length:50},(_,i)=>({uri:'skill:'+i,name:'example'+i,score:.4}));
  const dense=async()=>hits;
  const lexical=query=>query==='example9' ? [{...hits[9],score:12}] : [];
  const hybrid=hybridIndex(lexical,dense,'skillret');
  assert.deepEqual(await hybrid('x'),[]);
  const result=await hybrid('example9');
  assert.equal(result[0].uri,hits[9].uri);
  assert.equal(result.length,5);
  assert.equal(new Set(result.map(hit=>hit.uri)).size,5);
  assert.deepEqual(await hybrid('example9',0),[]);
});

test('long fusion uses a third view and cannot reuse a two-view embedding',async()=>{
  const calls=[];
  const encoder={kind:'skillret',dimensions:2,async encode([text],long=false){
    calls.push({text,long});
    return Float32Array.from(long ? [0,1] : [1,0]);
  }};
  const entries=[{uri:'test',frontmatter:{name:'example',description:'guide'},resources:[{uri:'test',digest:'sha256:example'}]}];
  const body=async()=> 'Full body';
  await denseIndex(entries,{},encoder,body);
  const extended=await denseIndex(entries,{},encoder,body,true);
  const [hit]=await extended('demo');
  assert.deepEqual(calls.map(row=>row.long),[false,false,false,false,true,true]);
  assert.equal(calls[4].text,'example | guide | Full body');
  assert.match(calls[5].text,/Query: demo$/);
  assert.ok(Math.abs(hit.score-1/Math.sqrt(5))<1e-6);
});

test('a translated Chinese request uses the English encoder and keeps the original lexical signal',async()=>{
  const requests=[];
  const ranked=query=>query==='计算账款' ? [{uri:'uri1',name:'amount',score:45}] : [{uri:'uri2',name:'total',score:40}];
  const dense=async text=>{requests.push(text);return ranked(text);};
  const search=hybridIndex(ranked,dense,'edge',{translate:async()=> 'calculate totals'});
  const results=await search('计算账款');
  assert.deepEqual(requests,['calculate totals']);
  assert.deepEqual(results.map(hit=>hit.uri),['uri2','uri1']);
});

test('dense search supports empty catalogs, stable ties and a limit',async()=>{
  const encoder=recordingEncoder(()=>[1,0]);
  assert.deepEqual(await (await denseIndex([],{},encoder))('find'),[]);
  const entries=['a','b','c'].map(name=>({uri:name,frontmatter:{name,description:'guide'}}));
  const search=await denseIndex(entries,{},encoder);
  assert.deepEqual((await search('find',2)).map(hit=>hit.uri),['a','b']);
  assert.deepEqual(await search('  '),[]);
});

test('neighbor offsets belong to one snapshot and refresh without re-encoding cached documents',async()=>{
  const encoder=recordingEncoder(()=>[1,0]);
  const sizes=[];
  encoder.offsets=async vectors=>{
    const count=vectors.length/encoder.dimensions;
    sizes.push(count);
    const offsets=new Float32Array(count);
    offsets[count===11?0:1]=0.12;
    return offsets;
  };
  const entries=Array.from({length:12},(_,i)=>({
    uri:String(i),frontmatter:{name:'test'+i,description:'example'}
  }));
  const build=n=>denseIndex(entries.slice(0,n),{},encoder,undefined,false,true);
  await build(10);
  const first=await build(11);
  const next=await build(12);
  const plain=await denseIndex(entries,{},encoder);
  assert.deepEqual(sizes,[11,12]);
  assert.deepEqual(encoder.calls.map(batch=>batch.length),[10,1,1]);
  assert.equal((await first('demo'))[0].uri,'1');
  assert.equal((await next('demo'))[0].uri,'0');
  assert.equal((await plain('demo'))[1].uri,'1');
  encoder.offsets=async()=>new Float32Array(12).fill(NaN);
  await assert.rejects(build(12),/Invalid neighbor offsets/);
});

test('missing encoder startup rejects all pending calls and closes cleanly',async()=>{
  const saved=process.env.SKILLS_HUB_PYTHON;
  process.env.SKILLS_HUB_PYTHON=path.join(tmpdir(),'skills-hub-does-not-exist','python');
  try {
    const worker=startEncoder('.missing','edge');
    try {
      const results=await Promise.allSettled([worker.encode([]),worker.encode(['q'])]);
      assert.ok(results.every(result=>result.status==='rejected'));
      await assert.rejects(worker.encode(['other']));
    } finally {await worker.close();}
  } finally {
    if (saved===undefined) delete process.env.SKILLS_HUB_PYTHON;
    else process.env.SKILLS_HUB_PYTHON=saved;
  }
});
