import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {prepareCatalog} from '../live/fixtures.mjs';
import {openStore} from './store.mjs';
import {evaluation} from './gate.mjs';
import {snapshot} from '../../hub.mjs';

const [command,dir='results/dream/store',value,actor]=process.argv.slice(2);
const store=await openStore(dir);
try{
  let output;
  if(command==='status') output=store.status();
  else if(command==='stage'){
    const report=JSON.parse(await readFile(path.join(value??'results/dream','review.json'),'utf8'));
    if(!store.active()){
      const work=await mkdtemp(path.join(tmpdir(),'skills-dream-base-'));
      try{await prepareCatalog(work);await store.bootstrap(work,'prototype bootstrap');}
      finally{await rm(work,{recursive:true,force:true});}
    }
    const proposal=store.propose(report);
    // Both materialized versions must load through the actual hub parser before evaluation or publication.
    await snapshot(await store.materialize(proposal.candidate),'library');
    output={id:proposal.id,parent:proposal.parent,candidate:proposal.candidate,verdict:proposal.verdict};
  }else if(command==='evaluate'){
    if(!value) throw Error('Pass a review ID');
    const {parent,candidate}=store.readReview(value);
    const parentRoot=await store.materialize(parent);
    output=store.evaluate(value,await evaluation(actor??'results/dream',{parentRoot,parent,candidate})).verdict;
  }else if(command==='publish') output={active:store.publish(value,actor)};
  else if(command==='rollback') output={active:store.rollback(value,actor)};
  else throw Error('Expected stage, evaluate, publish, rollback or status');
  console.log(JSON.stringify(output,null,2));
}finally{store.close();}
