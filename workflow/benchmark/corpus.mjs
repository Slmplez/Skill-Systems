import assert from 'node:assert/strict';
import path from 'node:path';
import {gzipSync} from 'node:zlib';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {cp,mkdir,readFile,writeFile} from 'node:fs/promises';
import {loadSkills} from '@modelcontextprotocol/server/ext/skills/node';
import {lock,corpus,reviewedFolder,sha} from './common.mjs';

const git=async(...args)=>(await promisify(execFile)('git',['-C',lock.checkout,...args],
  {encoding:'utf8',maxBuffer:20*1024*1024,windowsHide:true})).stdout;
const out=path.resolve(process.argv[2]??'results/benchmark');
await mkdir(out,{recursive:true});
assert.equal((await git('rev-parse','HEAD')).trim(),lock.commit);
await git('diff','--quiet','HEAD','--','skills');
const raw=(await git('ls-tree','-r','-z',lock.commit,'--','skills')).split('\0').filter(Boolean).map(line=>{
  const [header,...file]=line.split('\t');
  const [mode,type,blob]=header.split(' ');
  return {path:file.join('\t').slice('skills/'.length),blob,mode,type};
});
const roots=raw.filter(row=>row.mode!=='120000'&&row.path.endsWith('/SKILL.md'));
assert.equal(roots.length,3139,'Locked tree changed');
const rootsByPath=new Map(roots.map(row=>[row.path.slice(0,-'/SKILL.md'.length),row]));
const filesByRoot=new Map(roots.map(row=>[row.path.slice(0,-'/SKILL.md'.length),[]]));
for(const file of raw){
  let folder=path.posix.dirname(file.path);
  while(folder!=='.'){
    if(filesByRoot.has(folder)){filesByRoot.get(folder).push(file);break;}
    folder=path.posix.dirname(folder);
  }
}
await cp(new URL('./skills/',import.meta.url),path.join(corpus,reviewedFolder),{recursive:true});
const started=performance.now();
const loaded=await loadSkills(corpus,{prefix:lock.prefix});
const loadMs=Math.round(performance.now()-started);
const rawEntries=new Map(loaded.entries.map(e=>[decodeURIComponent(e.uri.slice(('skill://'+lock.prefix+'/').length)),e]));
const list=[];
for(const [folder,row] of rootsByPath){
  const entry=rawEntries.get(row.path);
  const body=await readFile(path.join(corpus,row.path));
  list.push({
    source:lock.repo,commit:lock.commit,path:row.path,blob:row.blob,sha256:sha(body),size:body.length,
    sdkLoaded:!!entry,uri:entry?.uri,frontmatter:entry?.frontmatter,resources:entry?.resources,
    trackedAttachments:filesByRoot.get(folder).filter(file=>file.path!==row.path)
  });
}
const reviewed=loaded.entries.filter(e=>e.uri.startsWith('skill://'+lock.prefix+'/'+reviewedFolder+'/'));
assert.equal(reviewed.length,6);
const accepted=list.filter(row=>row.sdkLoaded).length;
const unique=new Set(list.map(row=>row.sha256)).size;
const unexpected=loaded.entries.length-accepted-reviewed.length;
assert.equal(unexpected,0,'Loaded files outside the locked tree and reviewed overlay');
const inventory=Buffer.from([...list,...reviewed.map(e=>({source:'benchmark reviewed overlay',sdkLoaded:true,...e}))]
  .map(row=>JSON.stringify(row)).join('\n')+'\n');
await writeFile(path.join(out,'corpus-files.jsonl.gz'),gzipSync(inventory));
const report={...lock,trackedTreeFiles:raw.length,rawSkillFiles:roots.length,sdkLoaded:accepted,sdkSkipped:roots.length-accepted,
  rawUniqueSha256:unique,exactDuplicateFiles:roots.length-unique,trackedAttachments:list.reduce((n,row)=>n+row.trackedAttachments.length,0),
  attachmentResources:list.reduce((n,row)=>n+Math.max(0,(row.resources?.length??0)-1),0),
  reviewed:reviewed.length,totalIndexed:loaded.entries.length,loadMs,manifestSha256:sha(inventory),
  skipped:list.filter(row=>!row.sdkLoaded).map(row=>row.path)};
await writeFile(path.join(out,'corpus-summary.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({...report,skipped:report.skipped.slice(0,10)}));
