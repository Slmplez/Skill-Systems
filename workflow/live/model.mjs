import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {digest} from '../adapter.mjs';

export const string={type:'string'};
export const strings={type:'array',items:string};
export function shape(properties){
  return {type:'object',properties,required:Object.keys(properties),additionalProperties:false};
}
export async function ask(log,stage,instruction,context,schema){
  const prompt=instruction+'\n'+JSON.stringify(context);
  const proc=spawn('python',[fileURLToPath(new URL('./model.py',import.meta.url))],
    {stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONUTF8:'1'}});
  const start=performance.now();
  let stdout='',stderr='';
  proc.stdout.setEncoding('utf8').on('data',s=>{stdout+=s;});
  proc.stderr.setEncoding('utf8').on('data',s=>{stderr+=s;});
  const exit=new Promise((ok,fail)=>proc.once('error',fail).once('close',ok));
  proc.stdin.end(JSON.stringify({prompt,schema}));
  if(await exit!==0){
    log({event:'modelFailure',stage,promptSha256:digest(prompt),ms:Math.round(performance.now()-start)});
    throw Error(stderr.slice(-750));
  }
  const {answer,usage}=JSON.parse(stdout);
  log({event:'model',stage,promptSha256:digest(prompt),answer,usage,ms:Math.round(performance.now()-start)});
  return answer;
}
