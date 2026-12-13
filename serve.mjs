import http from 'node:http';
import {mkdirSync, appendFileSync, existsSync} from 'node:fs';
import {dirname} from 'node:path';
import {createMcpHandler} from '@modelcontextprotocol/server';
import {toNodeHandler} from '@modelcontextprotocol/node';
import {snapshot,makeServer} from './hub.mjs';
import {startEncoder} from './semantic.mjs';
import {startTranslator} from './translation.mjs';
import {cacheSearch} from './query-cache.mjs';
import {adaptiveIndex} from './adaptive.mjs';
import {selector} from './select.mjs';

const exampleRoot='examples/skills';
export async function serve({root=existsSync('.corpus/skills')?'.corpus/skills':exampleRoot,
  prefix=root===exampleRoot?'demo':'anthropic',port=0,trace='results/wire.jsonl',
  vocabulary,registry:directory,model,modelDir,translateDir,fusion=false,neighbors=false,queryCache=0,vectorCache,feedbackDir}={}) {
  if (neighbors && model!=='skillret') throw Error('Neighbor correction requires the skillret encoder');
  if (vectorCache && !['edge','skillret'].includes(model)) throw Error('Vector caching requires edge or skillret');
  if (fusion && model!=='skillret') throw Error('Document fusion requires the skillret encoder');
  if (translateDir && !model) throw Error('Choose a model to use translation in hybrid search');
  if (trace) mkdirSync(dirname(trace),{recursive:true});
  const registry=directory ? await (await import('./registry.mjs')).openRegistry(directory) : undefined;
  let current,encoder,translator,pending,feedback;
  function reload() {
    if (!pending) pending=snapshot(root,prefix,vocabulary,{registry,encoder,translator,fusion,neighbors})
      .then(next=>{
        for (const name of ['keyword','tagged','ranked','dense','hybrid','contextual','recover']) {
          if (next[name]) next[name]=cacheSearch(next[name],queryCache);
        }
        next.adaptive=adaptiveIndex(next,feedback);
        next.select=selector(next);
        current=next;
      }).finally(()=>{pending=undefined;});
    return pending;
  }
  async function dispose() {
    await pending?.catch(()=>{});
    registry?.close();
    feedback?.close();
    encoder?.cache?.close();
    await Promise.all([encoder?.close(),translator?.close()]);
  }
  try {
    if (feedbackDir) feedback=(await import('./feedback.mjs')).openFeedback(feedbackDir);
    if (model) encoder=startEncoder(modelDir,model);
    if (vectorCache) encoder.cache=(await import('./vector-cache.mjs')).openVectorCache(vectorCache,model);
    if (translateDir) {
      translator=startTranslator(translateDir);
      const translate=translator.translate.bind(translator);
      translator.translate=cacheSearch(translate,queryCache);
      await translator.translate('测试');
    }
    await reload();
  } catch (error) {
    await dispose();
    throw error;
  }
  const modes=['native','literal','keyword','tagged','ranked','adaptive','select',...(encoder?['dense','hybrid']:[])];
  const handlers=Object.fromEntries(modes.map(mode=>[
    mode,createMcpHandler(()=>makeServer(current,mode),{responseMode:'json'})]));
  const listener = http.createServer(toNodeHandler({async fetch(req){
    const [mode,run] = new URL(req.url).pathname.slice(1).split('/');
    if (!Object.hasOwn(handlers,mode)) return new Response('unknown mode',{status:404});
    const observed=registry?.generation();
    if (registry && observed>current.catalog.generation) {
      try {
        // An in-flight build may predate a second publisher already observed by this request.
        while (observed>current.catalog.generation) await reload();
      }
      catch (error) {
        console.error('Skills refresh failed',error);
        return new Response('Catalog refresh failed',{status:503});
      }
    }
    if (!trace) return handlers[mode].fetch(req);
    const msg = await req.clone().json().catch(()=>({})) ?? {};
    const start=performance.now();
    const res=await handlers[mode].fetch(req);
    const json = res.headers.get('content-type')?.includes('application/json')
      ? await res.clone().text() : '';
    const reply=json ? JSON.parse(json) : {};
    const {method,id}=msg;
    const params=msg.params ?? {};
    const privateRequest=mode==='adaptive'||mode==='select';
    const entry={mode,run,id,method,version:req.headers.get('mcp-protocol-version'),
      rpcVersion:params._meta?.['io.modelcontextprotocol/protocolVersion'],client:params._meta?.['io.modelcontextprotocol/clientInfo']?.name,
      name:params.name,uri:params.uri,query:privateRequest?undefined:params.arguments?.query,status:res.status,
      error:privateRequest?reply.error?.code:reply.error,
      resultBytes:Buffer.byteLength(json),elapsedMs:performance.now()-start};
    if (reply.result?.isError) entry.toolError=true;
    if (method==='tools/call' && !reply.result?.isError && reply.result?.content?.[0]?.text) {
      const value=JSON.parse(reply.result.content[0].text);
      entry.candidates=mode==='select'?(value.skill?[value.skill.uri]:[]):value.map(x=>x.uri);
      if(mode==='select')entry.selection=value.status;
    }
    if (method==='skills/list') entry.candidates=reply.result?.skills?.map(x=>x.uri);
    if (method==='resources/read') entry.read=reply.result?.contents?.map(x=>x.uri);
    appendFileSync(trace,JSON.stringify(entry)+'\n');
    return res;
  }}));
  async function close() {
    const stopped=new Promise(resolve=>listener.close(resolve));
    try {await Promise.all(Object.values(handlers).map(h=>h.close()));}
    finally {await stopped; await dispose();}
  }
  try {
    await new Promise((resolve,reject)=>listener.once('error',reject).listen(port,'127.0.0.1',resolve));
  } catch (error) {
    await close();
    throw error;
  }
  return {url:'http://127.0.0.1:'+listener.address().port,reload,close};
}
if (process.argv[1] && import.meta.url===(await import('node:url')).pathToFileURL(process.argv[1]).href) {
  const store=process.env.SKILLS_HUB_STORE;
  const registry=process.env.SKILLS_HUB_REGISTRY;
  const directory=process.env.SKILLS_HUB_ROOT;
  if ([store,registry,directory].filter(Boolean).length>1) throw Error('Choose one of SKILLS_HUB_STORE, SKILLS_HUB_REGISTRY and SKILLS_HUB_ROOT');
  const root=store?await (await import('./workflow/dream/store.mjs')).activeCatalog(store):directory || undefined;
  const trace=process.env.SKILLS_HUB_TRACE;
  const fusion=process.env.SKILLS_HUB_FUSION;
  const app=await serve({root,registry,model:process.env.SKILLS_HUB_MODEL,modelDir:process.env.SKILLS_HUB_MODEL_DIR,
    prefix:process.env.SKILLS_HUB_PREFIX||undefined,vocabulary:directory?{}:undefined,
    translateDir:process.env.SKILLS_HUB_TRANSLATE,fusion:fusion==='long'?'long':fusion==='1',
    queryCache:Number(process.env.SKILLS_HUB_QUERY_CACHE??0),trace:trace==='0'?null:trace,
    vectorCache:process.env.SKILLS_HUB_VECTOR_CACHE,
    neighbors:process.env.SKILLS_HUB_NEIGHBORS==='1',
    feedbackDir:process.env.SKILLS_HUB_FEEDBACK||'.hub-cache/feedback',
    port:Number(process.argv[2]??7319)});
  console.log(app.url);
  console.log('MCP search',app.url+(process.env.SKILLS_HUB_MODEL?'/hybrid':'/ranked'));
  console.log('MCP adaptive',app.url+'/adaptive');
  console.log('MCP select',app.url+'/select');
}
