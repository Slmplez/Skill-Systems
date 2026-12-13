import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {readFile,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {sha} from './common.mjs';

const key='node-regression';
function database(dir){
  const db=new DatabaseSync(path.join(dir,'jobs.sqlite'));
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,status TEXT NOT NULL,starts INTEGER NOT NULL,result TEXT);
  `);
  return db;
}
export async function runTests(dir, log, interrupt){
  const db=database(dir);
  try{
    const inserted=db.prepare("INSERT OR IGNORE INTO jobs VALUES (?,'queued',0,NULL)").run(key).changes;
    log({event:inserted?'jobSubmitted':'jobResumed',job:key});
    if(db.prepare('SELECT status FROM jobs WHERE id=?').get(key).status==='queued'){
      spawn(process.execPath,[fileURLToPath(import.meta.url),dir],{windowsHide:true,detached:true,stdio:'ignore'}).unref();
    }
    const deadline=Date.now()+45000;
    while(Date.now()<deadline){
      const job=db.prepare('SELECT status,result FROM jobs WHERE id=?').get(key);
      if(inserted&&interrupt&&job.status==='running'){
        log({event:'processExit',after:'worker claimed durable job',status:job.status,code:73});
        process.exit(73);
      }
      if(job.status==='done')return JSON.parse(job.result);
      await delay(100);
    }
    throw Error('Background test job timed out');
  }finally{db.close();}
}
export function jobStats(dir){
  const db=database(dir);
  try{return db.prepare('SELECT id,status,starts FROM jobs').all();}
  finally{db.close();}
}
export async function finishWhileHostIsDown(dir){
  const deadline=Date.now()+45000;
  while(Date.now()<deadline){
    const [job]=jobStats(dir);
    if(job?.status==='done')return job;
    await delay(100);
  }
  throw Error('The detached worker did not finish while the host was down');
}
export async function testFiles(){
  const fixed=['workflow/engine.test.mjs','workflow/live/io.test.mjs','workflow/dream/store.test.mjs'];
  return Promise.all(fixed.map(async file=>({file,sha256:sha(await readFile(file))})));
}
async function work(dir){
  const db=database(dir);
  try{
    const claimed=db.prepare("UPDATE jobs SET status='running', starts=starts+1 WHERE id=? AND status='queued'").run(key);
    if(!claimed.changes)return;
    const tests=await testFiles();
    const proc=spawn(process.execPath,['--test',...tests.map(test=>test.file)],{windowsHide:true});
    let stdout='',stderr='';
    proc.stdout.setEncoding('utf8').on('data',chunk=>{stdout+=chunk;});
    proc.stderr.setEncoding('utf8').on('data',chunk=>{stderr+=chunk;});
    const exitCode=await new Promise((resolve,reject)=>proc.once('error',reject).once('close',resolve));
    const evidence=stdout+'\n'+stderr;
    await writeFile(path.join(dir,'worker-node-tests.txt'),evidence);
    const result={job:key,exitCode,checks:Number(/^ℹ tests (\d+)/m.exec(stdout)?.[1]??0),stdoutSha256:sha(evidence),tests};
    db.prepare("UPDATE jobs SET status='done', result=? WHERE id=?").run(JSON.stringify(result),key);
  }finally{db.close();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await work(process.argv[2]);
