import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,writeFile,appendFile} from 'node:fs/promises';
import path from 'node:path';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {SkillsClient} from '@modelcontextprotocol/client/ext/skills';
import {serve} from '../../serve.mjs';
import {advance} from '../engine.mjs';
import {prepareCatalog} from '../live/fixtures.mjs';
import {openStore,activeCatalog} from './store.mjs';
import {digest} from './review.mjs';

const sourceDir=path.resolve(process.argv[2]??'results/dream','store');
const output=path.resolve(process.argv[3]??process.argv[2]??'results/dream');
await mkdir(output,{recursive:true});
const source=await openStore(sourceDir);
const row=source.status().reviews.at(-1);
assert.ok(row?.verdict,'Evaluate the staged review before running the version test');
const {report}=source.readReview(row.id);
const productionBefore=source.active();
source.close();

const dir=await mkdtemp(path.join(output,'preview-'));
const storeDir=path.join(dir,'store');
const trace=path.join(dir,'wire.jsonl');
const pdf='skill://library/pdf/SKILL.md';
const attachment='skill://library/pdf/REFERENCE.md';
const need={goal:'Extract invoices from PDF',inputs:[],expected:['proof.json']};
const pending=path.join(dir,'inflight');
const snapshots=[];

async function load(name,expectedDescription,expectedHash){
  const root=await activeCatalog(storeDir);
  const app=await serve({root,prefix:'library',trace});
  const client=new Client({name:'dream-version-proof',version:'1'},
    {versionNegotiation:{mode:{pin:'2026-07-28'}}});
  try{
    await client.connect(new StreamableHTTPClientTransport(new URL(app.url+'/keyword/'+name)));
    const result=await client.callTool({name:'search_skills',arguments:{query:'extract text tables from PDF'}});
    const selected=JSON.parse(result.content[0].text).find(entry=>entry.uri===pdf);
    assert.equal(selected.description,expectedDescription);
    const extension=new SkillsClient(client);
    const {skill}=await extension.get(pdf);
    const main=await extension.read(skill);
    const extra=await extension.read(skill,'REFERENCE.md');
    assert.ok(main.verified&&extra.verified);
    assert.equal(main.uri,pdf);
    assert.equal(extra.uri,attachment);
    assert.equal(digest(main.bytes),expectedHash);
    snapshots.push({name,version:path.basename(root),uri:main.uri,sha256:digest(main.bytes),
      attachment:{uri:extra.uri,sha256:digest(extra.bytes)},description:selected.description});
    return {uri:main.uri,body:main.text,sha256:digest(main.bytes),
      attachments:[{uri:extra.uri,body:extra.text,sha256:digest(extra.bytes)}]};
  }finally{await client.close();await app.close();}
}

const store=await openStore(storeDir,{allowPreview:true});
try{
  const seed=path.join(dir,'catalog');
  await prepareCatalog(seed);
  assert.equal(await store.bootstrap(seed,'isolated lab'),row.parent);
  const candidate=store.propose(report);
  assert.equal(candidate.id,row.id);
  store.evaluate(candidate.id,row.verdict);
  const patch=report.proposal;
  const original=await load('before',patch.from,patch.parentSha256);
  await assert.rejects(()=>advance(pending,need,{
    bind:()=>original,
    execute(){throw Error('stop after pin');}
  },0),/stop after pin/);

  // The normal publish path still applies the evaluation gate in this isolated store.
  if(row.verdict.decision!=='eligible') {
    assert.throws(()=>store.publish(candidate.id,'publication test'),/gate rejected/);
    store.publish(candidate.id,'isolated preview',{preview:true});
  }else store.publish(candidate.id,'isolated publication');

  await load('published',patch.to,patch.childSha256);
  let resumed;
  const finished=await advance(pending,need,{
    bind:()=>{throw Error('Resume requested a new binding');},
    execute(pin){
      assert.deepEqual(pin,original);
      resumed={uri:pin.uri,sha256:pin.sha256,attachmentSha256:pin.attachments[0].sha256};
      return {files:{'proof.json':Buffer.from(JSON.stringify(resumed))},next:null};
    }
  },0);
  assert.equal(finished.status,'done');
  assert.equal(store.rollback(candidate.candidate,'isolated rollback'),candidate.parent);
  await load('rolled-back',patch.from,patch.parentSha256);
  assert.equal(snapshots[0].attachment.sha256,snapshots[2].attachment.sha256);
  assert.equal(snapshots[0].attachment.sha256,snapshots[1].attachment.sha256);
  const check=await openStore(sourceDir);
  try{assert.equal(check.active(),productionBefore);}
  finally{check.close();}
  const evidence={directory:dir,wire:trace,gate:row.verdict.decision,snapshots,resumed,
    resumedRevision:finished.revision,unchangedMainCatalog:productionBefore,publication:store.status().publication};
  await writeFile(path.join(output,'publication-proof.json'),JSON.stringify(evidence,null,2));
  await appendFile(path.join(dir,'status.json'),JSON.stringify(store.status(),null,2));
  console.log(JSON.stringify(evidence,null,2));
}finally{store.close();}
