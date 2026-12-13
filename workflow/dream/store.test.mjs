import assert from 'node:assert/strict';
import {test} from 'node:test';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {openStore,activeCatalog,catalogFingerprint} from './store.mjs';
import {changeDescription,digest,description} from './review.mjs';

test('an evaluated immutable catalog survives reopen, enforces the release gate and rolls back by expected head',async t=>{
  const temp=await mkdtemp(path.join(tmpdir(),'skill-release-'));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const seed=path.join(temp,'seed');
  const directory=path.join(temp,'store');
  const file='pdf/SKILL.md';
  const base='---\nname: pdf\ndescription: Read PDFs\n---\n# PDF\n';
  await mkdir(path.join(seed,'pdf'),{recursive:true});
  await writeFile(path.join(seed,file),base);
  await writeFile(path.join(seed,'pdf/REFERENCE.md'),'Use source text.');
  let store=await openStore(directory);
  try{
    const parent=await store.bootstrap(seed,'test fixture');
    const proposal=(id,from,to,source)=>{
      const candidate=changeDescription(source,from,to);
      return {
        evidence:{id},
        proposal:{file,operation:'replace-description',from,to,parentSha256:digest(source),childSha256:digest(candidate)}
      };
    };
    const report=proposal('evidence A','Read PDFs','Extract tables from PDFs',base);
    const rejected=store.propose(report);
    assert.equal(store.propose(report).id,rejected.id);
    assert.throws(()=>store.publish(rejected.id,'test reviewer'),/no evaluation/);
    store.evaluate(rejected.id,{decision:'reject'});
    assert.throws(()=>store.publish(rejected.id,'test reviewer'),/gate rejected/);
    assert.throws(()=>store.publish(rejected.id,'test reviewer',{preview:true}),/isolated/);
    assert.equal(store.active(),parent);

    const ready=store.propose(proposal('evidence B','Read PDFs','Extract structured tables',base));
    store.evaluate(ready.id,{decision:'eligible'});
    store.close();
    store=await openStore(directory);
    assert.equal(store.readReview(ready.id).verdict.decision,'eligible');
    assert.equal(store.publish(ready.id,'test reviewer'),ready.candidate);
    assert.throws(()=>store.publish(ready.id,'test reviewer'),/no longer matches/);
    assert.throws(()=>store.rollback(parent,'test reviewer'),/moved/);
    const active=await activeCatalog(directory);
    assert.equal(await catalogFingerprint(active),ready.candidate);
    const published=await readFile(path.join(active,file),'utf8');
    assert.equal(description(published),'Extract structured tables');
    const next=store.propose(proposal('evidence C',description(published),'Read forms',published));
    assert.equal(next.parent,ready.candidate);
    assert.equal(store.rollback(ready.candidate,'test reviewer'),parent);
    assert.equal(await readFile(path.join(await activeCatalog(directory),file),'utf8'),base);
    assert.equal(await readFile(path.join(active,file),'utf8'),published);
    assert.deepEqual(store.status().publication.map(event=>event.action),['bootstrap','publish','rollback']);
  }finally{store.close();}
});
