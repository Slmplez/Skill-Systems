import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {hash,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {gunzipSync} from 'node:zlib';
import {startEncoder} from '../../../semantic.mjs';
import {loadSkillRet} from './skillret.mjs';

const {values:{results}}=parseArgs({options:{results:{type:'string',default:'results/skillret-20261212'}}});
const {entries,queries}=loadSkillRet();
const directory='.hub-cache/edge';
const evaluator=fileURLToPath(new URL('./skillret.mjs',import.meta.url));
const dimensions=384;
const batchSize=512;
const seconds=start=>Math.round(performance.now()-start)/1000;
const sha256=data=>hash('sha256',data);
const run={
  model:'ThakiCloud/SKILLRET-Edge-22M',revision:'f9199106e614b5a86b99be37dbaa36e1f62ae43a',
  modelSha256:sha256(readFileSync(path.join(directory,'model.onnx'))),
  tokenizerSha256:sha256(readFileSync(path.join(directory,'tokenizer.json'))),
  workerSha256:sha256(readFileSync(new URL('../../../encode.py',import.meta.url))),
  device:'CPUExecutionProvider',pooling:'CLS',dimensions,maxTokens:256,batchSize,
  queries:'Unprefixed query text',scoring:'Exhaustive dot product of unit vectors, ties in input order',
  documents:{metadata:'trim(name) | trim(description)',full:'name | description | skill_md'},
  timingsSeconds:{},reports:{}
};

async function encode(encoder,label,texts){
  const start=performance.now();
  const out=new Float32Array(texts.length*dimensions);
  for(let i=0;i<texts.length;i+=batchSize){
    const batch=texts.slice(i,i+batchSize);
    const vectors=await encoder.encode(batch);
    assert.equal(vectors.length,batch.length*dimensions);
    for(let offset=0;offset<vectors.length;offset+=dimensions){
      let norm=0;
      for(let j=offset;j<offset+dimensions;j++)norm+=vectors[j]*vectors[j];
      assert.ok(Math.abs(norm-1)<1e-4,'Expected a finite, normalized vector');
    }
    out.set(vectors,i*dimensions);
    console.log(label,i+batch.length,'/',texts.length,seconds(start)+'s');
  }
  run.timingsSeconds[label]=seconds(start);
  return out;
}

function topTen(docs,vectors,offset){
  const best=[];
  for(let i=0;i<entries.length;i++){
    let score=0;
    const base=i*dimensions;
    for(let j=0;j<dimensions;j++)score+=docs[base+j]*vectors[offset+j];
    if(!Number.isFinite(score)||Math.abs(score)>1.0001)throw Error('Invalid cosine similarity');
    if(best.length===10&&score<=best[9].score)continue;
    let rank=best.length;
    while(rank>0&&best[rank-1].score<score)rank--;
    best.splice(rank,0,{score,id:entries[i].uri});
    if(best.length>10)best.pop();
  }
  return best.map(({id})=>id);
}

function score(label,docs,vectors){
  const start=performance.now();
  const rows=queries.map(({id},i)=>({id,ranking:topTen(docs,vectors,i*dimensions)}));
  run.timingsSeconds[label+'Search']=seconds(start);
  const name='edge-'+label;
  const input=path.join(results,name+'-'+randomUUID()+'.input.json');
  const bytes=JSON.stringify(rows);
  writeFileSync(input,bytes,{flag:'wx'});
  try{
    execFileSync(process.execPath,[evaluator,'--ranker',name,'--input',input,'--results',results],{stdio:'inherit',windowsHide:true});
    const file=name+'.json';
    const report=JSON.parse(readFileSync(path.join(results,file),'utf8'));
    assert.equal(report.metrics.queries,queries.length);
    assert.equal(report.metrics.underfilled10,0);
    assert.equal(report.ranker.inputSha256,sha256(bytes));
    const evidence=readFileSync(path.join(results,report.evidence.file));
    assert.equal(sha256(evidence),report.evidence.sha256);
    const checked=gunzipSync(evidence).toString('utf8').trimEnd().split('\n').map(JSON.parse);
    assert.deepEqual(checked.map(({id,ranking})=>({id,ranking})),rows);
    run.reports[label]={file,sha256:sha256(readFileSync(path.join(results,file)))};
  }finally{
    unlinkSync(input);
  }
}

mkdirSync(results,{recursive:true});
const start=performance.now();
const encoder=startEncoder(directory,'edge');
try{
  const metadata=await encode(encoder,'metadata',entries.map(({frontmatter:f})=>f.name.trim()+' | '+f.description.trim()));
  const vectors=await encode(encoder,'queries',queries.map(row=>row.query));
  score('metadata',metadata,vectors);
  const full=await encode(encoder,'full',entries.map(row=>row.text));
  score('full',full,vectors);
}finally{
  await encoder.close();
}
run.timingsSeconds.total=seconds(start);
writeFileSync(path.join(results,'edge-run.json'),JSON.stringify(run,null,2)+'\n');
console.log(run.timingsSeconds);
