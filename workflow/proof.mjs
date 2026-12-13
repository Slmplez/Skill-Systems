import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cp,mkdir,mkdtemp,readFile,rename,unlink,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {serve} from '../serve.mjs';
import {digest,documents} from './adapter.mjs';

const local=fileURLToPath(new URL('.',import.meta.url));
const engine=path.resolve(process.argv[2]??path.join(local,'engine.mjs'));
const root=await mkdtemp(path.join(os.tmpdir(),'workflow-proof-'));
const catalog=path.join(root,'catalog');
await cp(path.join(local,'guides'),catalog,{recursive:true});
documents({op:'make',root});
const pdf=path.join(root,'invoices.pdf');
const sourceDigest=digest(await readFile(pdf));
const wire=path.join(root,'wire.jsonl');
const app=await serve({root:catalog,prefix:'proof',trace:wire});
const results={sourceDigest,scenarios:[]};

async function step(configFile,crash,expectedExit=0,revision=''){
  const child=spawn(process.execPath,[path.join(local,'step.mjs'),engine,configFile,crash??'',String(revision)],
    {stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';
  child.stdout.on('data',c=>{stdout+=c;});
  child.stderr.on('data',c=>{stderr+=c;});
  const status=await new Promise((ok,fail)=>child.once('error',fail).once('close',ok));
  assert.equal(status,expectedExit,stderr);
  if(!status)return JSON.parse(stdout);
}
async function scenario(changed){
  const name=changed?'delta':'clean', dir=path.join(root,name);
  await mkdir(dir);
  const events=path.join(dir,'events.jsonl');
  const config={runDir:path.join(dir,'state'),ledger:{'INV-01':1234,'INV-02':changed?7600:7650},
    pdf,sourceDigest,url:app.url+'/tagged/'+name,events};
  const configFile=path.join(dir,'config.json');
  await writeFile(configFile,JSON.stringify(config));
  const advance=(crash,code,revision)=>step(configFile,crash,code,revision);
  let view;
  if(changed){
    await advance('after-commit',72,0);
    const beforeReplay=await readFile(events,'utf8');
    const replay=await advance('',0,0);
    assert.equal(replay.revision,1);
    assert.equal(await readFile(events,'utf8'),beforeReplay);
    await advance('in-execute',71);
    // Simulate a catalog update while the selected reconciliation guide is pinned.
    const guide=path.join(catalog,'reconciliation','SKILL.md');
    const prev=await readFile(guide,'utf8');
    await writeFile(guide,prev.replace('const ledger =','throw Error("unexpected rebind"); const ledger ='));
    await app.reload();
    view=await advance();
    assert.equal(view.status,'need');
    // Withdraw the writing capability, then republish it under another valid skill name.
    const old=path.join(catalog,'correspondence'),hidden=path.join(root,'withheld');
    await rename(old,hidden);
    await app.reload();
    view=await advance();
    assert.equal(view.status,'noMatch');
    assert.ok(view.files['summary.xlsx']);
    assert.equal(view.files['explanation.docx'],undefined);
    const body=(await readFile(path.join(hidden,'SKILL.md'),'utf8')).replace('name: correspondence','name: quill');
    await writeFile(path.join(hidden,'SKILL.md'),body);
    await rename(hidden,path.join(catalog,'quill'));
    await app.reload();
    view=await advance();
  }else{
    assert.equal((await advance()).status,'need');
    view=await advance();
  }
  assert.equal(view.status,'done');
  const committed=await readFile(events,'utf8');
  const workbookBefore=digest(await readFile(view.files['summary.xlsx']));
  await unlink(view.files['summary.xlsx']);
  assert.deepEqual(await advance(),view);
  assert.equal(digest(await readFile(view.files['summary.xlsx'])),workbookBefore);
  assert.equal(await readFile(events,'utf8'),committed);
  const calls=committed.trim().split('\n').map(line=>JSON.parse(line));
  const ran=calls.filter(v=>v.action==='execute');
  const label=r=>r.uri.split('/').at(-2);
  assert.deepEqual(ran.map(label),changed?['extraction','reconciliation','reconciliation','quill']:
    ['extraction','reconciliation']);
  const searches=calls.filter(v=>v.action==='search');
  assert.equal(searches.filter(v=>v.goal.includes('spreadsheet')).length,1);
  assert.equal(searches.filter(v=>v.goal.includes('letter')).length,changed?2:0);
  if(changed)assert.equal(ran[1].sha256,ran[2].sha256);

  const readback=documents({op:'inspect',xlsx:view.files['summary.xlsx'],docx:view.files['explanation.docx']});
  assert.deepEqual(readback.rows,[['invoice','invoice_cents','ledger_cents','delta_cents','page','pdf_sha256'],
    ['INV-01',1234,1234,0,1,sourceDigest],['INV-02',7650,changed?7600:7650,changed?50:0,2,sourceDigest]]);
  assert.deepEqual(readback.paragraphs,changed?['INV-02: discrepancy 50 cents; page 2; source '+sourceDigest]:[]);
  results.scenarios.push({name,status:view.status,files:Object.keys(view.files).sort(),actions:calls,readback});
  return view.files;
}
try{
  const clean=await scenario(false),delta=await scenario(true);
  const records=(await readFile(wire,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.ok(records.every(row=>row.version==='2026-07-28' && row.rpcVersion===row.version && !row.error));
  results.protocol=records.filter(row=>row.method==='resources/read').map(({run,uri,version})=>({run,uri,version}));
  assert.deepEqual(results.protocol.map(row=>row.uri.split('/').at(-2)),['extraction','reconciliation','extraction','reconciliation','quill']);
  await writeFile(path.join(root,'proof.json'),JSON.stringify(results,null,2));
  console.log(JSON.stringify({root,clean,delta},null,2));
}finally{await app.close();}
