import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {gzipSync, gunzipSync} from 'node:zlib';
import {tmpdir, cpus} from 'node:os';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {SkillsClient} from '@modelcontextprotocol/client/ext/skills';
import {serve} from '../../../serve.mjs';
import {cases, entries, tags, ids, corpusSha256, hash} from './fixtures.mjs';
import {corpus, lock} from '../common.mjs';

const {values:args} = parseArgs({options:{
  model:{type:'string'}, translate:{type:'boolean'}, fusion:{type:'boolean'}, output:{type:'string'}, verify:{type:'string'},
  'vector-cache':{type:'string'},
  long:{type:'boolean'},neighbors:{type:'boolean'},
}});
const bytes = readFileSync(new URL('./holdout.json', import.meta.url));
const holdoutSha256 = hash(bytes);
assert.equal(holdoutSha256,'be26611fe27697b8632c890629b5cae3422130143fbfbd8eb02ee65521656d78');
const test = JSON.parse(bytes);
const dev = cases.map((row,i)=>({...row,id:'dev-'+i,language:/\p{Script=Han}/u.test(row.query)?'zh':'en'}));
assert.equal(new Set(test.map(row=>row.query)).size,76);
assert.equal(new Set(test.map(row=>row.id)).size,76);
const grouped = Map.groupBy(test,row=>row.pair);
assert.equal(grouped.size,38);
const used = new Set(cases.flatMap(row=>row.gold));
for (const pair of grouped.values()) {
  assert.deepEqual(pair.map(row=>row.language).sort(),['en','zh']);
  assert.deepEqual(pair[0].gold,pair[1].gold);
  for (const uri of pair[0].gold) assert.ok(ids.has(uri) && !tags[uri] && !used.has(uri));
}
const rounds = 5;
const percentile = (xs,p) => [...xs].sort((a,b)=>a-b)[Math.ceil(p*xs.length)-1];
const range = xs => ({min:Math.min(...xs),median:percentile(xs,.5),max:Math.max(...xs)});
const rank = (row,hits) => hits.findIndex(uri=>row.gold.includes(uri))+1;
function accuracy(rows,answers) {
  const pos = rows.filter(row=>row.gold.length);
  const neg = rows.filter(row=>!row.gold.length);
  const ranks = pos.map(row=>rank(row,answers[row.id]));
  return {
    positives:pos.length,hit1:ranks.filter(i=>i===1).length,hit5:ranks.filter(Boolean).length,
    mrr5:ranks.reduce((a,r)=>a+(r?1/r:0),0)/pos.length,
    negatives:neg.length,negativeNonempty:neg.filter(row=>answers[row.id].length).length
  };
}

function paired(answers, baseline) {
  const score = (pair,source)=>pair.reduce((a,row)=>a+Number(rank(row,source[row.id])>0),0)/2;
  const pairs=[...grouped.values()].filter(pair=>pair[0].gold.length);
  const deltas=pairs.map(pair=>score(pair,answers)-score(pair,baseline));
  let seed=20261212;
  const samples=Array.from({length:10000},()=>{
    let value=0;
    for (let i=0;i<pairs.length;i++) {
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      value+=deltas[Math.floor(seed*pairs.length/2**32)];
    }
    return value/pairs.length;
  });
  return {pairs:pairs.length,bothHit5:pairs.filter(pair=>score(pair,answers)===1).length,
    deltaHit5VsTagged:deltas.reduce((a,b)=>a+b,0)/pairs.length,
    interval95:[percentile(samples,.025),percentile(samples,.975)]};
}

function summarize({modes,answers,times,reads,wireCalls}) {
  const metrics={};
  for (const mode of modes) {
    const results=answers[mode];
    assert.equal(Object.keys(results).length,dev.length+test.length);
    const expectedReads=new Set();
    for (const row of [...dev,...test]) {
      const hits=results[row.id];
      assert.ok(hits.length<=5 && new Set(hits).size===hits.length && hits.every(uri=>ids.has(uri)));
      const first=rank(row,hits);
      if (first) expectedReads.add(hits[first-1]);
    }
    assert.deepEqual(reads[mode].sort(),[...expectedReads].sort());
    assert.equal(wireCalls[mode],dev.length+rounds*test.length);
    const trials=times[mode];
    assert.equal(trials.length,rounds);
    assert.ok(trials.every(xs=>xs.length===test.length && xs.every(x=>Number.isFinite(x) && x>=0)));
    metrics[mode]={dev:accuracy(dev,results),test:accuracy(test,results),
      zh:accuracy(test.filter(row=>row.language==='zh'),results),
      en:accuracy(test.filter(row=>row.language==='en'),results),paired:paired(results,answers.tagged),
      verifiedDistinctGuides:reads[mode].length,measuredCalls:rounds*test.length,
      p50Ms:range(trials.map(xs=>percentile(xs,.5))),p95Ms:range(trials.map(xs=>percentile(xs,.95)))};
  }
  return metrics;
}

async function run() {
  const directory=mkdtempSync(path.join(tmpdir(),'hub-bench-'));
  const trace=path.join(directory,'wire.jsonl');
  const modes=['keyword','tagged','ranked',...(args.model?['dense','hybrid']:[])];
  const answers={},times={},reads={},clients={},wireCalls={};
  const started=performance.now();
  let app;
  try {
    app=await serve({root:corpus,prefix:lock.prefix,vocabulary:tags,model:args.model,fusion:args.long?'long':args.fusion,trace,
      neighbors:args.neighbors,translateDir:args.translate?'.hub-cache/translate':undefined,vectorCache:args['vector-cache']});
    const startupMs=performance.now()-started;
    for (const mode of modes) {
      const client=new Client({name:'hub-benchmark',version:'1'},{versionNegotiation:{mode:{pin:lock.mcp}}});
      clients[mode]=client;
      await client.connect(new StreamableHTTPClientTransport(new URL(app.url+'/'+mode+'/test')));
      answers[mode]={};
      times[mode]=[];
    }
    const all=(await new SkillsClient(clients.ranked).list()).skills;
    const actual=new Map(all.map(entry=>[entry.uri,entry]));
    assert.equal(all.length,entries.length);
    for (const {uri,resources,frontmatter} of entries) {
      assert.deepEqual(actual.get(uri)?.resources,resources);
      assert.deepEqual(actual.get(uri).frontmatter,frontmatter);
    }
    async function ask(mode,{id,query}) {
      const start=performance.now();
      const reply=await clients[mode].callTool({name:'search_skills',arguments:{query}});
      assert.ok(!reply.isError,reply.content[0].text);
      const hits=JSON.parse(reply.content[0].text).map(item=>item.uri);
      const elapsed=performance.now()-start;
      if (Object.hasOwn(answers[mode],id)) assert.deepEqual(hits,answers[mode][id],'Nonrepeatable result: '+mode+' '+id);
      answers[mode][id]=hits;
      return elapsed;
    }
    for (const mode of modes) for (const row of dev) await ask(mode,row);
    for (let trial=0;trial<rounds;trial++) {
      for (let n=0;n<modes.length;n++) {
        const mode=modes[(n+trial)%modes.length], ms=[];
        for (let i=0;i<test.length;i++) ms.push(await ask(mode,test[(i+trial*17)%test.length]));
        times[mode].push(ms);
      }
    }
    // Oracle readback checks the actual file bytes; it does not measure autonomous choice.
    for (const mode of modes) {
      const skills=new SkillsClient(clients[mode]);
      const verified=new Set();
      for (const row of [...dev,...test]) {
        const hit=answers[mode][row.id].find(uri=>row.gold.includes(uri));
        if (!hit || verified.has(hit)) continue;
        const {skill}=await skills.get(hit);
        assert.deepEqual(skill.resources,actual.get(hit).resources);
        const file=await skills.read(skill,undefined,{cacheMode:'refresh'});
        assert.ok(file.verified && file.text.length);
        verified.add(hit);
      }
      reads[mode]=[...verified];
    }
    const log=readFileSync(trace,'utf8').trimEnd().split('\n').map(JSON.parse);
    for (const mode of modes) {
      const calls=log.filter(row=>row.mode===mode && row.method==='tools/call');
      assert.ok(calls.every(row=>row.status===200 && !row.error && Array.isArray(row.candidates)));
      wireCalls[mode]=calls.length;
    }
    return {startupMs,modes,answers,times,reads,wireCalls};
  } finally {
    await Promise.all(Object.values(clients).map(c=>c.close()));
    await app?.close();
    rmSync(directory,{recursive:true,force:true});
  }
}

let summary;
if (args.verify) {
  summary=JSON.parse(readFileSync(args.verify));
  const data=readFileSync(path.join(path.dirname(args.verify),summary.evidence.file));
  assert.equal(hash(data),summary.evidence.sha256);
  assert.equal(summary.corpusSha256,corpusSha256);
  assert.equal(summary.holdoutSha256,holdoutSha256);
  assert.deepEqual(summarize(JSON.parse(gunzipSync(data))),summary.metrics);
} else {
  if (!args.output) throw Error('Use --output path.json [--model edge|e5|skillret] [--translate] or --verify path.json');
  const result=await run();
  const metrics=summarize(result);
  const data=gzipSync(JSON.stringify(result));
  const file=path.basename(args.output)+'.raw.gz';
  const sources=Object.fromEntries(['hub.mjs','serve.mjs','semantic.mjs','ranking.mjs','encode.py','neighbors.py',
    'translation.mjs','translate.py','query-cache.mjs','vector-cache.mjs','setup-embeddings.py',
    'workflow/benchmark/search-arena/skillret-embed.py','workflow/benchmark/search-arena/hub-bench.mjs']
      .map(name=>[name,hash(readFileSync(name))]));
  summary={model:args.model??null,translation:Boolean(args.translate),fusion:args.long?'long':Boolean(args.fusion),node:process.version,
    platform:process.platform,cpu:cpus()[0].model,corpusSha256,holdoutSha256,sources,
    vectorCache:Boolean(args['vector-cache']),queryCache:false,neighbors:Boolean(args.neighbors),
    startupMs:result.startupMs,rounds,wireCalls:result.wireCalls,metrics,evidence:{file,sha256:hash(data)}};
  mkdirSync(path.dirname(args.output),{recursive:true});
  writeFileSync(path.join(path.dirname(args.output),file),data);
  writeFileSync(args.output,JSON.stringify(summary,null,2)+'\n');
}
console.table(Object.fromEntries(Object.entries(summary.metrics).map(([name,row])=>[name,{
  dev:row.dev.hit5,...row.test,zh:row.zh.hit5,en:row.en.hit5,both:row.paired.bothHit5,
  median:row.p50Ms.median,p95:row.p95Ms.median
}])));
