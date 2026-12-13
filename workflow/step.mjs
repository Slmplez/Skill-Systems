import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {connectAdapter,firstNeed} from './adapter.mjs';
const [modulePath,configPath,crash,expectedRevision]=process.argv.slice(2);
const config={...JSON.parse(await readFile(configPath,'utf8')),crash};
const {advance}=await import(pathToFileURL(modulePath));
const adapter=await connectAdapter(config);
try{
  const view=await advance(config.runDir,firstNeed,adapter,expectedRevision?Number(expectedRevision):undefined);
  if(crash==='after-commit')process.exit(72);
  console.log(JSON.stringify(view));
}finally{await adapter.close();}
