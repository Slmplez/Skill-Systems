import {readFileSync} from 'node:fs';
import {hash} from 'node:crypto';
import {loadSkills, nodeSkillFiles} from '@modelcontextprotocol/server/ext/skills/node';
import {SkillsExtension} from '@modelcontextprotocol/server/ext/skills';
import {McpServer} from '@modelcontextprotocol/server';
import MiniSearch from 'minisearch';
import {z} from 'zod';
import {rankIndex} from './ranking.mjs';
import {denseIndex, hybridIndex} from './semantic.mjs';
import {adaptiveInput} from './adaptive.mjs';
import {selectInput} from './select.mjs';

// Follow mcpfs catalog search semantics for the skills namespace. Keep the
// original URI as the handle for subsequent MCP reads, even for duplicate names.
export function literalIndex(entries) {
  const rows=entries.map(({uri,frontmatter:{name,description}})=>({
    hit:{uri,name,description},name:name.toLowerCase(),description:description.toLowerCase()
  }));
  return (query,limit=5)=>{
    const needle=query.trim().toLowerCase();
    const hits=[];
    if (!needle || limit<=0) return hits;
    for (const row of rows) {
      if (row.name.includes(needle) || row.description.includes(needle)) hits.push(row.hit);
      if (hits.length>=limit) break;
    }
    return hits;
  };
}

const tags = JSON.parse(readFileSync(new URL('./tags.json', import.meta.url)));
const segmenter = new Intl.Segmenter('zh', {granularity:'word'});
const stop = new Set('a an the for to in on and or is can my of how what i do with use this that it me'.split(' '));
function tokenize(s) {
  return Array.from(segmenter.segment(s.toLowerCase()))
    .filter(x => x.isWordLike && !stop.has(x.segment)).map(x => x.segment);
}
export function makeIndex(entries, tagged, vocabulary=tags) {
  const index = new MiniSearch({idField:'uri', fields:['name','description', ...(tagged ? ['tags'] : [])],
    storeFields:['name','description'], tokenize});
  const document = ({uri,frontmatter:{name,description}}) => ({
    uri,name,description,tags:vocabulary[uri] ?? (Object.hasOwn(vocabulary,name) ? vocabulary[name] : '')
  });
  index.addAll(entries.map(document));
  const search = (query,limit=5) => index.search(query,{boost:{name:2,tags:2}}).slice(0,limit)
    .map(({id:uri,name,description})=>({uri,name,description}));
  return {search, replace:entry=>index.replace(document(entry))};
}
export function buildIndex(entries,tagged,vocabulary) {
  return makeIndex(entries,tagged,vocabulary).search;
}
// Capture only SKILL.md in the same SDK walk that publishes the digests. Never
// reopen a possibly changed file by reconstructing its path from a resource URI.
async function loadWithManifests(root, prefix, manifests) {
  const files = nodeSkillFiles(root);
  const catalog = await SkillsExtension.load({
    list:dir=>files.list(dir),
    async read(file) {
      const bytes = await files.read(file);
      if (manifests && file.endsWith('/SKILL.md')) manifests.set('sha256:' + hash('sha256',bytes),bytes);
      return bytes;
    }
  }, {prefix});
  // Later reads belong to MCP callers and must not refill the indexing buffer.
  manifests = null;
  return catalog;
}
export async function snapshot(root, prefix, vocabulary, {registry, encoder, translator, fusion, neighbors} = {}) {
  const manifests = new Map();
  const catalog = registry ? await registry.catalog() : fusion
    ? await loadWithManifests(root,prefix,manifests) : await loadSkills(root, {prefix});
  const {entries} = catalog;
  const labels = vocabulary ?? (registry ? {} : tags);
  const scoped = Object.create(null);
  for (const {uri, frontmatter:{name}} of entries) {
    const key = registry ? new URL(uri).pathname.split('/')[1] + '/' + name : name;
    scoped[uri] = labels[uri] ?? (Object.hasOwn(labels, key) ? labels[key] : '');
  }
  const ranked = rankIndex(entries, scoped);
  const state = {catalog, labels:scoped, literal:literalIndex(entries), keyword:buildIndex(entries,false), tagged:buildIndex(entries,true,scoped), ranked};
  if (encoder) {
    const manifest = registry ? catalog.manifest : entry=>{
      const digest = entry.resources.find(item=>item.uri===entry.uri)?.digest;
      const bytes = manifests.get(digest);
      if (!bytes) throw Error('Missing manifest for '+entry.uri);
      return Buffer.from(bytes).toString('utf8');
    };
    state.dense = await denseIndex(entries, scoped, encoder, fusion ? manifest : undefined, fusion==='long', neighbors);
    manifests.clear();
    state.hybrid = hybridIndex(ranked, state.dense, encoder.kind, translator);
    async function taskText(query) {
      const translate=encoder.kind==='edge' && translator && /\p{Script=Han}/u.test(query) && query.length<=480;
      return translate ? translator.translate(query) : query;
    }
    state.taskText=taskText;
    state.recover = async key=>{
      const [query,context]=JSON.parse(key);
      // Require both an advertised context and separate task evidence. A
      // popular technology on its own must not turn an abstention into a hit.
      const advertised=state.literal(context,entries.length);
      if (!advertised.length) return [];
      const task=await taskText(query);
      const hits=await state.hybrid(task+' '+context,20);
      const candidates=new Set(hits.map(x=>x.uri));
      const matching=advertised.filter(x=>candidates.has(x.uri))
        .map(({uri,name,description})=>({uri,frontmatter:{name,description}}));
      if (!matching.length) return [];
      const stripped=task.replaceAll(new RegExp(RegExp.escape(context),'gi'),' ');
      const supported=new Set(rankIndex(matching)(stripped,matching.length).map(x=>x.uri));
      return hits.filter(hit=>supported.has(hit.uri));
    };
    state.contextual = async key=>{
      const [query,context]=JSON.parse(key);
      const task=await taskText(query);
      // Preserve product names and identifiers through translation.
      const joint=task+' '+context;
      return {semantic:await state.dense(joint,50),lexical:await state.ranked(joint,20)};
    };
  }
  return state;
}
export function makeServer(state, mode) {
  const server = new McpServer({name:'skills-hub',version:'0.1.0'});
  state.catalog.attach(server);
  if (mode === 'native') {
    server.server.registerCapabilities({tools:{}});
    server.server.setRequestHandler('tools/list',async()=>({tools:[],resultType:'complete',ttlMs:0,cacheScope:'private'}));
  }
  if (mode === 'select') server.registerTool('select_skill',{
    description:'Choose one skill for the current task. Pass the stack or domain as context when known. Read only a selected skill URI. For ambiguous ask the user to clarify. For no_match skip the skill.',
    inputSchema:selectInput,annotations:{readOnlyHint:true}},
    async args=>({content:[{type:'text',text:JSON.stringify(await state.select(args))}]}));
  else if (mode === 'adaptive') server.registerTool('search_skills',{
    description:'Find up to five workflow guides. Optionally supply project and technology context. Read applicable guides with resources/read.',
    inputSchema:adaptiveInput},
    async args=>({content:[{type:'text',text:JSON.stringify(await state.adaptive(args))}]}));
  else if (mode !== 'native') server.registerTool('search_skills',{
    description:'Find relevant workflow guides by task. Returns up to five candidate resource URIs. Read an applicable guide with resources/read.',
    inputSchema:z.object({query:z.string().trim().min(1).max(4096)})},
    async ({query})=>{
      const hits = (await state[mode](query)).slice(0,5).map(({uri,name,description})=>({uri,name,description}));
      return {content:[{type:'text',text:JSON.stringify(hits)}]};
    });
  return server;
}
