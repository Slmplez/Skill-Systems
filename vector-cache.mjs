import {createHash,hash} from 'node:crypto';
import {mkdirSync,readFileSync} from 'node:fs';
import {endianness} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';

function modelScope(kind) {
  const sources=['./encode.py','./setup-embeddings.py'];
  if(kind==='skillret')sources.push('./workflow/benchmark/search-arena/skillret-embed.py');
  const digests=sources.map(source=>hash('sha256',readFileSync(new URL(source,import.meta.url))));
  return hash('sha256',JSON.stringify([kind,endianness(),...digests]));
}

function unit(vector) {
  let norm=0;
  for(let i=0;i<vector.length;i++)norm+=vector[i]*vector[i];
  return Math.abs(norm-1)<=1e-4;
}

// Bind the checksum to both the scoped input and vector, so swapped rows miss too.
const checksum=(id,bytes)=>createHash('sha256').update(id).update(bytes).digest();

export function openVectorCache(directory,kind) {
  if(kind!=='edge' && kind!=='skillret')throw Error('Unsupported vector cache model: '+kind);
  const dimensions=kind==='edge'?384:1024;
  const scope=modelScope(kind);
  function identify(key) {
    if(typeof key!=='string'||!key.length)throw TypeError('Expected a nonempty embedding key');
    return hash('sha256',scope+key,'buffer');
  }
  mkdirSync(directory,{recursive:true});
  const db=new DatabaseSync(path.join(directory,'vectors.sqlite'));
  try {
    db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS vectors(
        id BLOB PRIMARY KEY, bytes BLOB NOT NULL, checksum BLOB NOT NULL
      ) STRICT, WITHOUT ROWID;
    `);
    const read=db.prepare('SELECT bytes,checksum FROM vectors WHERE id=?');
    const write=db.prepare(`
      INSERT INTO vectors(id,bytes,checksum) VALUES(?,?,?)
      ON CONFLICT(id) DO UPDATE SET bytes=excluded.bytes, checksum=excluded.checksum
    `);
    return {
      get(key) {
        const id=identify(key);
        const row=read.get(id);
        if(!row || row.bytes.byteLength!==dimensions*4 || !checksum(id,row.bytes).equals(row.checksum))return;
        const vector=new Float32Array(dimensions);
        new Uint8Array(vector.buffer).set(row.bytes);
        if(unit(vector))return vector;
      },
      put(key,vector) {
        const id=identify(key);
        if(!(vector instanceof Float32Array)||vector.length!==dimensions||!unit(vector)){
          throw TypeError('Expected a finite, normalized Float32Array of length '+dimensions);
        }
        const bytes=Buffer.from(vector.buffer,vector.byteOffset,vector.byteLength);
        write.run(id,bytes,checksum(id,bytes));
      },
      close(){if(db.isOpen)db.close();}
    };
  }catch(error) {
    db.close();
    throw error;
  }
}
