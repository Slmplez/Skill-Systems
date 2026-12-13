import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {readFile, writeFile, mkdtemp, rm} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {advance} from '../engine.mjs';
import {digest} from '../adapter.mjs';
import {validateExtractedLines} from './host.mjs';
import {makeIO} from './io.mjs';

const [run='results/live-fix/code-delta/run', out='results/live-fix/guard-replay.json']=process.argv.slice(2);
const events=(await readFile(path.join(run,'events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
const program=events.find(row=>row.stage==='generate').answer.source;
const pdf=events.find(row=>row.event==='operation' && row.op==='read' && row.key==='invoices.pdf').value;
const chosen=events.find(row=>row.stage==='choose').answer.uri;
const step={goal:'extract invoice records',inputs:['invoices.pdf'],expected:['lines.json']};
const dir=await mkdtemp(path.join(tmpdir(),'invoice-guard-'));
const values={'invoices.pdf':pdf};
let rejection, emitted;
try{
  await assert.rejects(advance(dir,step,{
    externalInputs:step.inputs,
    bind:()=>({uri:chosen,body:'Replay recorded code',sha256:digest('Replay recorded code'),program}),
    async execute(binding){
      const io=makeIO({values,expected:step.expected});
      await io.runCode(binding.program);
      const files=io.outputs();
      emitted=JSON.parse(files['lines.json']);
      validateExtractedLines(files,values);
      return {files,next:null};
    }
  },0),error=>{rejection=error.message;return /No usable/.test(rejection);});
  const db=new DatabaseSync(path.join(dir,'run.sqlite'));
  let stored;
  try{
    stored=db.prepare('SELECT (SELECT COUNT(*) FROM artifacts) AS artifacts, MAX(rev) AS revision FROM commits').get();
  }finally{db.close();}
  assert.deepEqual(emitted,[]);
  assert.equal(stored.artifacts,0);
  assert.equal(stored.revision,0);
  await writeFile(out,JSON.stringify({chosen,programSha256:digest(program),inputSha256:pdf.sha256,emitted,rejection,...stored},null,2));
}finally{await rm(dir,{recursive:true,force:true});}
