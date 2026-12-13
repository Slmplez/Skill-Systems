import path from 'node:path';
import {parseArgs} from 'node:util';
import {mkdir,mkdtemp,readFile,writeFile,copyFile,rename,link,unlink} from 'node:fs/promises';
import {appendFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {advance} from '../engine.mjs';
import {digest} from '../adapter.mjs';
import {serve} from '../../serve.mjs';
import {host,decideNeed,selectionPolicy} from './host.mjs';
import {prepareCatalog} from './fixtures.mjs';
import {activeCatalog} from '../dream/store.mjs';
import {writeGuideReceipt} from './receipts.mjs';
import {adaptiveInput} from '../../adaptive.mjs';

const {values:a}=parseArgs({options:{project:{type:'string'},context:{type:'string'},mode:{type:'string'},task:{type:'string'},pdf:{type:'string'},ledger:{type:'string'},catalog:{type:'string'},'skill-store':{type:'string'},out:{type:'string'},until:{type:'string'},'rank-test':{type:'boolean'},'step-only':{type:'boolean'},'summary-only':{type:'boolean'},'capability-aware':{type:'boolean'},interrupt:{type:'boolean'}}});
const discovery=a.project!==undefined || a.context!==undefined
  ? adaptiveInput.pick({project:true,context:true}).parse({project:a.project,context:a.context}) : undefined;
const feedbackDir=discovery?.project?path.resolve(process.env.SKILLS_HUB_FEEDBACK||'.hub-cache/feedback'):undefined;
for(const k of ['task','pdf','ledger'])if(!a[k])throw Error('missing --'+k);
const selection=selectionPolicy({
  summaryOnly:a['summary-only'], stepOnly:a['step-only'], capabilityAware:a['capability-aware']
});
a.mode??='tools';
if(!['tools','code','auto'].includes(a.mode))throw Error('unknown mode');
await mkdir('results',{recursive:true});
a.out??=await mkdtemp(path.resolve('results','invoice-run-'));
const out=path.resolve(a.out),state=path.join(out,'state');
await mkdir(out,{recursive:true});
if(!a.catalog)a['skill-store']??=process.env.SKILLS_HUB_STORE;
if(a.catalog && a['skill-store'])throw Error('Choose one of --catalog and --skill-store');
if(!a['skill-store'])a.catalog??=process.env.SKILLS_HUB_CATALOG;
if(!a.catalog && !a['skill-store']){
  a.catalog=path.join(out,'catalog');
  if(!(await readFile(path.join(out,'request.json'),'utf8').catch(()=>'')))await prepareCatalog(a.catalog);
}
console.log('Run:',out);
const log=row=>appendFileSync(path.join(out,'events.jsonl'),JSON.stringify({at:new Date().toISOString(),...row})+'\n');
const inputs=Object.fromEntries(await Promise.all([['invoices.pdf',a.pdf],['ledger.json',a.ledger]].map(async([key,file])=>[key,{path:path.resolve(file),sha256:digest(await readFile(file))}])));
const catalogSource=a['skill-store']?{skillStore:path.resolve(a['skill-store'])}:{catalog:path.resolve(a.catalog)};
const identity={task:a.task,mode:a.mode,inputs,model:'gpt-6.2-sol',cli:'0.166.0',...catalogSource,discovery,feedbackDir};
const manifest=path.join(out,'request.json');
let request;
try{request=JSON.parse(await readFile(manifest,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
if(request && JSON.stringify(request.identity)!==JSON.stringify(identity))throw Error('Run identity changed; use a new output directory');
if(!request){
  const first=await decideNeed(log,a.task);
  if(!first)throw Error('No initial need');
  request={identity,first};
  const tmp=path.join(out,'request-'+randomUUID()+'.json');
  await writeFile(tmp,JSON.stringify(request,null,2),{flag:'wx'});
  try{await link(tmp,manifest);}catch(e){
    if(e.code!=='EEXIST')throw e;
    request=JSON.parse(await readFile(manifest,'utf8'));
    if(JSON.stringify(request.identity)!==JSON.stringify(identity))throw Error('Conflicting first request');
  }finally{await unlink(tmp);}
}
const root=catalogSource.skillStore?await activeCatalog(catalogSource.skillStore):catalogSource.catalog;
const app=await serve({root,prefix:'library',trace:path.join(out,'wire.jsonl'),feedbackDir});
if(catalogSource.skillStore)log({event:'catalogSnapshot',version:path.basename(root)});
log({event:'session',chooser:selection.chooser,mode:a.mode});
const ports=await host({task:a.task,mode:a.mode,url:app.url+(discovery?'/adaptive/live':'/keyword/live'),inputs,log,discovery,
  onReceipt:(receipt,need)=>writeGuideReceipt(out,log,receipt,need),
  rankTest:a['rank-test'],interrupt:a.interrupt,stepOnly:selection.stepOnly,capabilityAware:selection.capabilityAware});
try{
  for(let i=0;i<8;i++){
    const view=await advance(state,request.first,ports);
    if(view.status==='done'){
      for(const [key,file] of Object.entries(view.files)){
        const tmp=path.join(out,'product-'+randomUUID());
        await copyFile(file,tmp);
        const destination=path.join(out,key);
        try{await link(tmp,destination);}catch(error){
          if(error.code!=='EEXIST')throw error;
          if(digest(await readFile(destination))!==digest(await readFile(file)))throw Error('Output already exists with different contents: '+destination);
        }finally{await unlink(tmp);}
      }
    }
    const evidence=Object.fromEntries(await Promise.all(Object.entries(view.files).map(async([k,p])=>[k,{sha256:digest(await readFile(p)),file:path.basename(p)}])));
    log({event:'checkpoint',status:view.status,revision:view.revision,artifacts:evidence});
    const tmp=path.join(out,'view-'+randomUUID()+'.json');
    await writeFile(tmp,JSON.stringify(view,null,2));
    await rename(tmp,path.join(out,'view.json'));
    console.log(a.mode,view.revision,view.status,Object.keys(view.files).join(','));
    if(view.status!=='need'||view.revision>=Number(a.until??Infinity))break;
    if(i===7)throw Error('Run exceeded step budget');
  }
}finally{await ports.close();await app.close();}
