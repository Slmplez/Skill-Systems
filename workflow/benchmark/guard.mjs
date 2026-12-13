import assert from 'node:assert/strict';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {json,sha} from './common.mjs';

const output=path.resolve(process.argv[2]??'results/benchmark-auto-v0');
const source=process.argv[3]??'results/benchmark-final/runs/2/release-review-zh/oracle/plan.json';
await mkdir(output,{recursive:true});
const dir=await mkdtemp(path.join(output,'order-guard-'));
const bytes=await readFile(source);
const historical=JSON.parse(bytes);
assert.deepEqual(historical.answer.steps.find(step=>step.tool==='runTests').after,[]);
await writeFile(path.join(dir,'plan.json'),bytes);
const child=spawn(process.execPath,['workflow/benchmark/execute-run.mjs',dir,'http://127.0.0.1:1/unused'],
  {windowsHide:true,stdio:'inherit'});
assert.equal(await new Promise((resolve,reject)=>child.once('error',reject).once('close',resolve)),0);
const view=await json(path.join(dir,'view.json'));
assert.equal(view.status,'blocked');
assert.equal(view.code,'USER_ORDER_VIOLATION');
const events=(await readFile(path.join(dir,'execute.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
assert.ok(events.some(e=>e.event==='model'&&e.stage==='extract-order'));
assert.ok(events.every(e=>!['wave','loaded','stepStart','jobSubmitted'].includes(e.event)));
assert.ok(!existsSync(path.join(dir,'jobs.sqlite')));
assert.ok(!existsSync(path.join(dir,'state')));
const receipt={source,planSha256:sha(bytes),directory:dir,view,order:await json(path.join(dir,'request-order.json')),
  schedulerStarted:false,jobCreated:false};
await writeFile(path.join(output,'guard-proof.json'),JSON.stringify(receipt,null,2));
console.log(JSON.stringify(receipt,null,2));
