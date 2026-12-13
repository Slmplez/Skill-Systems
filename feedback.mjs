import {hash} from 'node:crypto';
import {mkdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {receiptSchema} from './adaptive.mjs';

const keyFor=(project,uri,version)=>hash('sha256',JSON.stringify([project,uri,version]));

export function openFeedback(directory) {
  mkdirSync(directory,{recursive:true});
  const db=new DatabaseSync(path.join(directory,'feedback.sqlite'));
  try {
    db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS outcomes(
        seq INTEGER PRIMARY KEY,
        event TEXT UNIQUE NOT NULL,
        scope TEXT NOT NULL,
        passed INTEGER NOT NULL CHECK(passed IN (0,1))
      ) STRICT;
      CREATE INDEX IF NOT EXISTS outcomes_by_scope ON outcomes(scope,seq DESC);
    `);
    const add=db.prepare('INSERT INTO outcomes(event,scope,passed) VALUES(?,?,?) ON CONFLICT(event) DO NOTHING');
    const prior=db.prepare('SELECT scope,passed FROM outcomes WHERE event=?');
    const count=db.prepare(`SELECT COALESCE(SUM(passed),0) passed, COUNT(*)-COALESCE(SUM(passed),0) failed
      FROM (SELECT passed FROM outcomes WHERE scope=? ORDER BY seq DESC LIMIT 50)`);
    return {
      record(receipt,outcome) {
        const {id,project,uri,version}=receiptSchema.parse(receipt);
        if (!['pass','fail'].includes(outcome)) throw Error('Expected pass or fail');
        const scope=keyFor(project,uri,version);
        const passed=Number(outcome==='pass');
        const added=add.run(id,scope,passed).changes===1;
        if (!added) {
          const existing=prior.get(id);
          if (existing.scope!==scope || existing.passed!==passed) throw Error('Conflicting outcome for the same receipt');
        }
        return {added,...count.get(scope)};
      },
      stats(project,uri,version) { return {...count.get(keyFor(project,uri,version))}; },
      close() { if(db.isOpen)db.close(); }
    };
  } catch(error) {
    db.close();
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const [file,outcome]=process.argv.slice(2);
  if (!file || !outcome || process.argv.length!==4) throw Error('Usage: node feedback.mjs <receipt.json> pass|fail');
  const receipt=JSON.parse(readFileSync(file,'utf8'));
  const feedback=openFeedback(process.env.SKILLS_HUB_FEEDBACK||'.hub-cache/feedback');
  try { console.log(JSON.stringify(feedback.record(receipt,outcome))); }
  finally {feedback.close();}
}
