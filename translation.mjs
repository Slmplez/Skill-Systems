import {spawn} from 'node:child_process';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath,pathToFileURL} from 'node:url';

export function startTranslator(directory='.hub-cache/translate'){
  const python=path.join(directory,'venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  const script=fileURLToPath(new URL('./translate.py',import.meta.url));
  const worker=spawn(python,['-I','-X','utf8','-u',script,directory],{windowsHide:true});
  const pending=[];
  let stderr='',failure,closing=false;
  const stopped=new Promise(resolve=>worker.once('close',resolve));
  function fail(error){
    failure??=error;
    for(const job of pending.splice(0))job.reject(failure);
  }
  worker.stderr.setEncoding('utf8').on('data',text=>{stderr=(stderr+text).slice(-1200);});
  worker.on('error',fail);
  worker.stdin.on('error',fail);
  worker.once('close',code=>{
    if(!closing||code!==0||pending.length)fail(Error('Local translation process stopped ('+code+'). '+stderr));
  });
  createInterface({input:worker.stdout}).on('line',line=>{
    const job=pending.shift();
    if(!job)return;
    try{
      const reply=JSON.parse(line);
      if(typeof reply.text!=='string')throw Error(reply.error||'Missing translation');
      job.resolve(reply.text);
    }catch(error){job.reject(error);}
  });
  return {
    async translate(query){
      if(typeof query!=='string')throw TypeError('Expected a string query');
      if(closing)throw Error('Translator is closed');
      if(!/\p{Script=Han}/u.test(query))return query;
      if(failure)throw failure;
      if(pending.length>=128)throw Error('Translation worker busy, retry later');
      return new Promise((resolve,reject)=>{
        pending.push({resolve,reject});
        worker.stdin.write(JSON.stringify({query})+'\n');
      });
    },
    close(){
      if(!closing)worker.stdin.end();
      closing=true;
      return stopped;
    }
  };
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const {cases,entries,tags}=await import('./workflow/benchmark/search-arena/fixtures.mjs');
  const {rankIndex}=await import('./ranking.mjs');
  const rank=rankIndex(entries,tags);
  const dev=cases.filter(row=>row.group==='transfer'&&/\p{Script=Han}/u.test(row.query));
  const translator=startTranslator(process.argv[2]);
  try{
    const results=[];
    for(const {task,query,gold} of dev){
      const position=text=>rank(text,entries.length).findIndex(hit=>gold.includes(hit.uri))+1||null;
      const text=await translator.translate(query);
      results.push({task,query,text,original:position(query),translated:position(text)});
    }
    const hits=key=>results.filter(row=>row[key]&&row[key]<=5).length;
    console.log(JSON.stringify({scope:'Chinese transfer development queries',total:dev.length,
      originalHitsAt5:hits('original'),translatedHitsAt5:hits('translated'),results},null,2));
  }finally{
    await translator.close();
  }
}
