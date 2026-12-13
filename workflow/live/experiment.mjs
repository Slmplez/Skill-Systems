import path from 'node:path';
import {mkdir,readFile,writeFile,copyFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {prepareFixtures,withdrawLetter,restoreRenamedLetter,verifyFiles} from './fixtures.mjs';
const local=path.dirname(fileURLToPath(import.meta.url));
const started=performance.now();
const [mode,arm,rootArg]=process.argv.slice(2);
assert.ok(['tools','code','auto'].includes(mode)&&['clean','delta'].includes(arm));
const root=path.resolve(rootArg??'results/live'),dir=path.join(root,mode+'-'+arm);
await mkdir(root,{recursive:true});
const resume=process.argv.includes('--resume');
await mkdir(dir,{recursive:resume});
const fixture=path.join(dir,'fixture');
const fix=resume?{pdf:path.join(fixture,'invoices.pdf'),ledger:path.join(fixture,'ledger.json'),catalog:path.join(fixture,'catalog')}:await prepareFixtures(fixture,{delta:arm==='delta'});
const out=path.join(dir,'run');
const task='Reconcile the attached invoice PDF against the supplied accounting ledger. Deliver the finance team’s standard settlement workbook. Only if a discrepancy exists, also provide a Word letter that states each signed difference in cents, its invoice identifier, the original PDF page number and full source digest.';
async function invoke(flags=[],exit=0){
  const chooserFlags=[];
  if(process.argv.includes('--step-only'))chooserFlags.push('--step-only');
  if(process.argv.includes('--aware'))chooserFlags.push('--capability-aware');
  if(!chooserFlags.length)chooserFlags.push('--summary-only');
  const args=[path.join(local,'run.mjs'),'--task',task,'--mode',mode,'--out',out,'--pdf',fix.pdf,'--ledger',fix.ledger,'--catalog',fix.catalog,'--rank-test',...chooserFlags,...flags];
  const proc=spawn(process.execPath,args,{stdio:['ignore','inherit','inherit']});
  assert.equal(await new Promise((ok,fail)=>proc.once('error',fail).once('close',ok)),exit);
}
const events=async()=>(await readFile(path.join(out,'events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
const previous=existsSync(path.join(out,'view.json'))?JSON.parse(await readFile(path.join(out,'view.json'))):{};
if(mode==='code' && arm==='delta' && (!resume||!(await events()).some(r=>r.event==='exitAfterPin')))await invoke(['--interrupt'],73);
if(arm==='delta' && !existsSync(path.join(fix.catalog,'quill'))){
  if(!(previous.revision>=2))await invoke(['--until','2']);
  const held=JSON.parse(await readFile(path.join(out,'view.json')));
  assert.equal(held.revision,2,'reconciliation must commit before withdrawing letter capability');
  if(existsSync(path.join(fix.catalog,'docx')))await withdrawLetter(fix.catalog);
  await invoke();
  assert.equal(JSON.parse(await readFile(path.join(out,'view.json'))).status,'noMatch');
  await restoreRenamedLetter(fix.catalog);
}
if(previous.status!=='done')await invoke();
const view=JSON.parse(await readFile(path.join(out,'view.json')));
assert.equal(view.status,'done');
const readback=await verifyFiles(view.files,fix);
const audit=await events();
const wire=(await readFile(path.join(out,'wire.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
assert.ok(wire.every(r=>r.version==='2026-07-28' && r.rpcVersion===r.version && !r.error));
assert.ok(wire.some(r=>r.read?.some(u=>u.endsWith('/references/columns.md'))));
const candidates=audit.find(r=>r.event==='candidates');
assert.ok(candidates.presented[1]?.endsWith('/pdf/SKILL.md'),'target was not presented second');
const selections=audit.filter(r=>r.stage==='choose'&&r.answer).map(r=>r.answer.uri);
assert.equal(selections[0],candidates.presented[1]);
if(arm==='delta'){
  assert.ok(selections.includes('') && selections.at(-1).endsWith('/quill/SKILL.md'));
  if(mode==='code'){
    const crash=audit.findIndex(r=>r.event==='exitAfterPin');
    assert.ok(crash>=0);
    const resumed=audit.slice(crash+1).find(r=>r.event==='executing');
    assert.equal(resumed.programHash,audit[crash].program);
    assert.equal(audit.slice(crash+1,audit.indexOf(resumed)).filter(r=>r.event==='model').length,0);
  }
}
const calls=audit.filter(x=>x.event==='model');
const metrics={mode,arm,elapsedSeconds:resume?null:Math.round(performance.now()-started)/1000,turns:calls.length,input:calls.reduce((s,x)=>s+x.usage.input_tokens,0),cached:calls.reduce((s,x)=>s+x.usage.cached_input_tokens,0),
  modelSeconds:Math.round(calls.reduce((s,x)=>s+x.ms,0))/1000,operations:audit.filter(x=>x.event==='operation').length,selections,
  phases:Object.fromEntries([...new Set(calls.map(x=>x.stage))].map(s=>[s,calls.filter(x=>x.stage===s).length]))};
for(const k of ['lines.json','differences.json','summary.xlsx','explanation.docx'])if(view.files[k])await copyFile(view.files[k],path.join(dir,k));
await writeFile(path.join(dir,'verified.json'),JSON.stringify({metrics,readback},null,2));
console.log(JSON.stringify(metrics));
