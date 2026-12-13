import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdir, readdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {digest,changeDescription} from './review.mjs';

const encode=JSON.stringify;
const decode=JSON.parse;
async function inventory(root, relative='', files=new Map()) {
  const entries=await readdir(path.join(root,relative),{withFileTypes:true});
  entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  for(const entry of entries){
    const member=path.posix.join(relative,entry.name);
    if(entry.isDirectory()) await inventory(root,member,files);
    else if(entry.isFile()) files.set(member,await readFile(path.join(root,member)));
    else throw Error('Catalog members must be ordinary files: '+member);
  }
  return files;
}
const manifestFor = files => Array.from(files,([file,bytes])=>[file,digest(bytes)]);
export async function catalogFingerprint(root,{withoutPdf=false}={}){
  const manifest=manifestFor(await inventory(root));
  return digest(encode(withoutPdf?manifest.filter(([file])=>!file.startsWith('pdf/')):manifest));
}

export async function openStore(directory,{allowPreview=false}={}){
  const root=path.resolve(directory);
  await mkdir(root,{recursive:true});
  const db=new DatabaseSync(path.join(root,'skills.sqlite'));
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS blobs(hash TEXT PRIMARY KEY, content BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS versions(id TEXT PRIMARY KEY, parent TEXT REFERENCES versions(id), manifest TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS head(singleton INTEGER PRIMARY KEY CHECK(singleton=1), version TEXT NOT NULL REFERENCES versions(id));
    CREATE TABLE IF NOT EXISTS reviews(
      id TEXT PRIMARY KEY, parent TEXT NOT NULL REFERENCES versions(id), candidate TEXT NOT NULL REFERENCES versions(id),
      report TEXT NOT NULL, verdict TEXT, evaluated_at TEXT);
    CREATE TABLE IF NOT EXISTS publication(
      seq INTEGER PRIMARY KEY, at TEXT NOT NULL, action TEXT NOT NULL, from_version TEXT,
      to_version TEXT NOT NULL, actor TEXT NOT NULL, review TEXT REFERENCES reviews(id));
  `);

  function transaction(action){
    db.exec('BEGIN IMMEDIATE');
    try{
      const value=action();
      db.exec('COMMIT');
      return value;
    }catch(error){db.exec('ROLLBACK');throw error;}
  }
  const active=()=>db.prepare('SELECT version FROM head WHERE singleton=1').get()?.version;
  function version(id){
    const row=db.prepare('SELECT * FROM versions WHERE id=?').get(id);
    if(!row) throw Error('Unknown catalog version: '+id);
    return {...row,manifest:decode(row.manifest)};
  }
  function bytes(hash){
    const data=Buffer.from(db.prepare('SELECT content FROM blobs WHERE hash=?').get(hash).content);
    if(digest(data)!==hash) throw Error('Corrupt version object: '+hash);
    return data;
  }
  function saveVersion(files,parent){
    const manifest=manifestFor(files);
    const id=digest(encode(manifest));
    const add=db.prepare('INSERT OR IGNORE INTO blobs VALUES(?,?)');
    for(const [file,hash] of manifest) add.run(hash,files.get(file));
    db.prepare('INSERT OR IGNORE INTO versions VALUES(?,?,?)').run(id,parent,encode(manifest));
    return id;
  }
  function event(action,previous,next,actor,review=null){
    db.prepare('INSERT INTO publication(at,action,from_version,to_version,actor,review) VALUES(?,?,?,?,?,?)')
      .run(new Date().toISOString(),action,previous,next,actor,review);
  }
  const readReview = id => {
    const row=db.prepare('SELECT * FROM reviews WHERE id=?').get(id);
    if(!row) throw Error('Unknown review: '+id);
    return {...row,report:decode(row.report),verdict:row.verdict && decode(row.verdict)};
  };
  async function materialize(id=active()){
    const {manifest}=version(id);
    const snapshots=path.join(root,'snapshots');
    const dir=path.join(snapshots,id);
    await mkdir(snapshots,{recursive:true});
    const matches=async()=>{
      try{return encode(manifestFor(await inventory(dir)))===encode(manifest);}
      catch(error){if(error.code==='ENOENT')return false;throw error;}
    };
    if(await matches()) return dir;
    const staging=path.join(snapshots,'.stage-'+randomUUID());
    try{
      for(const [file,hash] of manifest){
        const destination=path.join(staging,file);
        await mkdir(path.dirname(destination),{recursive:true});
        await writeFile(destination,bytes(hash),{flag:'wx'});
      }
      try { await rename(staging,dir); }
      catch(error){
        if(await matches()) return dir;
        throw Error('Existing catalog materialization differs from its immutable version: '+dir,{cause:error});
      }
      return dir;
    }finally{await rm(staging,{recursive:true,force:true});}
  }
  return {
    active,
    close:()=>db.close(),
    async bootstrap(catalog,actor){
      const files=await inventory(catalog);
      if(!files.size) throw Error('Catalog is empty');
      return transaction(()=>{
        const existing=active();
        if(existing) return existing;
        const id=saveVersion(files,null);
        db.prepare('INSERT INTO head VALUES(1,?)').run(id);
        event('bootstrap',null,id,actor);
        return id;
      });
    },
    materialize,
    propose(report,parent=active()){
      return transaction(()=>{
        const patch=report.proposal;
        if(patch.operation!=='replace-description' || patch.file!=='pdf/SKILL.md') throw Error('Unsupported patch scope');
        const existing=db.prepare('SELECT id FROM reviews WHERE parent=? AND report=?').get(parent,encode(report));
        if(existing) return readReview(existing.id);
        const files=new Map(version(parent).manifest.map(([file,hash])=>[file,bytes(hash)]));
        const original=files.get(patch.file);
        if(digest(original)!==patch.parentSha256) throw Error('Proposal is stale');
        const updated=changeDescription(original.toString('utf8'),patch.from,patch.to);
        if(digest(updated)!==patch.childSha256) throw Error('Proposal content hash differs');
        files.set(patch.file,Buffer.from(updated));
        const candidate=saveVersion(files,parent);
        const id=digest(encode([parent,candidate,report.evidence]));
        db.prepare('INSERT INTO reviews(id,parent,candidate,report) VALUES(?,?,?,?)').run(id,parent,candidate,encode(report));
        return readReview(id);
      });
    },
    evaluate(id,verdict){
      return transaction(()=>{
        const review=readReview(id);
        if(review.verdict){
          if(encode(review.verdict)!==encode(verdict))throw Error('Review already has a different evaluation');
          return review;
        }
        db.prepare('UPDATE reviews SET verdict=?,evaluated_at=? WHERE id=?').run(encode(verdict),new Date().toISOString(),id);
        return readReview(id);
      });
    },
    publish(id,actor,{preview=false}={}){
      if(!actor?.trim()) throw Error('Reviewer label required');
      if(preview && !allowPreview) throw Error('Preview requires an isolated demonstration store');
      return transaction(()=>{
        const review=readReview(id);
        if(!review.verdict) throw Error('Review has no evaluation');
        if(!preview && review.verdict.decision!=='eligible') throw Error('Evaluation gate rejected publication');
        if(active()!==review.parent) throw Error('Active version no longer matches the review parent');
        db.prepare('UPDATE head SET version=? WHERE singleton=1').run(review.candidate);
        event(preview?'preview':'publish',review.parent,review.candidate,actor,id);
        return review.candidate;
      });
    },
    rollback(expected,actor){
      if(!actor?.trim()) throw Error('Reviewer label required');
      return transaction(()=>{
        if(active()!==expected) throw Error('Active catalog moved; reload before rollback');
        const release=db.prepare("SELECT * FROM publication WHERE to_version=? AND action IN ('publish','preview') ORDER BY seq DESC LIMIT 1").get(expected);
        if(!release) throw Error('Version has no prior release');
        db.prepare('UPDATE head SET version=? WHERE singleton=1').run(release.from_version);
        event('rollback',expected,release.from_version,actor,release.review);
        return release.from_version;
      });
    },
    readReview,
    status(){
      return {active:active(),reviews:db.prepare('SELECT id,parent,candidate,evaluated_at,verdict FROM reviews').all()
        .map(row=>({...row,verdict:row.verdict && decode(row.verdict)})),
        publication:db.prepare('SELECT * FROM publication ORDER BY seq').all()};
    }
  };
}

export async function activeCatalog(directory) {
  const store=await openStore(directory);
  try{return await store.materialize();}
  finally{store.close();}
}
