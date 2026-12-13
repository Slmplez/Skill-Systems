import {hash, randomUUID} from 'node:crypto';
import {z} from 'zod';
import {rankIndex} from './ranking.mjs';

const projectId = z.string().trim().min(1).max(96).regex(/^[\p{L}\p{N}_.-]+$/u);
export const adaptiveInput = z.strictObject({
  query:z.string().trim().min(1).max(4096),
  project:projectId.optional().describe('Stable local project identifier for previously evaluated outcomes.'),
  context:z.string().trim().min(1).max(256).optional().describe('Relevant technology or domain, e.g. React or Azure. Omit private data.'),
  rerank:z.enum(['classic','semantic']).optional().describe('Use semantic with a model and context for a second retrieval pass. Default classic.'),
  explain:z.boolean().optional(),
});
export const receiptSchema = z.strictObject({
  id:z.uuid(),
  project:projectId,
  uri:z.string().startsWith('skill://').endsWith('/SKILL.md').max(4096),
  version:z.string().regex(/^[0-9a-f]{64}$/),
});

// A directory-mode URI can outlive several files. Bind feedback to every
// resource digest, including attachments, just as we do for registry imports.
export function versionOf(entry) {
  const resources = entry.resources.map(({uri,digest})=>[uri,digest])
    .sort(([a],[b])=>a<b?-1:a>b?1:0);
  return hash('sha256',JSON.stringify(resources));
}

export function createReceipt(skill, project) {
  return receiptSchema.parse({id:randomUUID(), project, uri:skill.uri, version:versionOf(skill)});
}

function normalized(rows,floor=0) {
  const span=(rows[0]?.score??0)-floor;
  if (span<=1e-8) return new Map();
  return new Map(rows.map(row=>[row.uri,(row.score-floor)/span]));
}

// The candidate union is bounded by 60. A rank-fusion score, a BM25F score
// and a cosine similarity have different scales, so normalize each separately.
function union(original,{semantic,lexical}) {
  const byUri=new Map(original.map((hit,i)=>[hit.uri,{...hit,baseRank:i+1}]));
  for (const hit of [...semantic.slice(0,20),...lexical.slice(0,20)]) {
    if (!byUri.has(hit.uri)) byUri.set(hit.uri,{...hit,score:0,baseRank:null});
  }
  const prior=normalized(original);
  const cosine=normalized(semantic,Math.max(0,semantic.at(-1)?.score??0));
  const words=normalized(lexical);
  return [...byUri.values()].map(hit=>{
    const similarity=cosine.get(hit.uri)??0;
    const jointLexical=words.get(hit.uri)??0;
    const relevance=0.25*(prior.get(hit.uri)??0)+0.45*similarity+0.30*jointLexical;
    return {...hit,signals:{similarity,jointLexical,relevance}};
  }).filter(hit=>hit.signals.relevance>0);
}

export function adaptiveIndex(state, feedback) {
  const base=state.hybrid ?? state.ranked;
  const entries=new Map(state.catalog.entries.map(entry=>[entry.uri,entry]));
  const versions=new Map();
  return async function search({query,project,context,explain,rerank}) {
    // Apply personalization only after the cached, project-independent search.
    const joint=rerank==='semantic' && Boolean(context);
    if (joint && !state.contextual) throw Error('Semantic reranking requires a configured embedding model');
    let original=await base(query,20);
    const recovery=joint && !original.length && Boolean(state.recover);
    if (recovery) original=await state.recover(JSON.stringify([query,context]));
    if (!original.length) return [];
    const pool=joint && !recovery ? union(original,await state.contextual(JSON.stringify([query,context]))) : original;
    const contextHits=context ? rankIndex(pool.map(hit=>entries.get(hit.uri)))(context,pool.length) : [];
    const best=contextHits[0]?.score ?? 1;
    const matches=new Map(contextHits.map(hit=>[hit.uri,hit.score/best]));
    const candidates=pool.map(({uri,name,description,score,signals,baseRank},i)=>{
      let history=0;
      if (feedback && project) {
        if (!versions.has(uri)) versions.set(uri,versionOf(entries.get(uri)));
        const {passed,failed}=feedback.stats(project,uri,versions.get(uri));
        history=(passed-failed)/(passed+failed+6);
      }
      const match=matches.get(uri) ?? 0;
      const exact=name.toLowerCase()===query.trim().toLowerCase();
      const adjusted=signals ? signals.relevance*(1+match)*(1+0.25*history) : score*(1+0.5*match+0.25*history);
      const result={uri,name,description};
      if (explain) result.ranking={baseRank:joint?(baseRank??null):i+1,baseScore:recovery?0:score,
        ...(recovery?{recovered:true,recoveryScore:score}:{}),contextMatch:match,...signals,history,exact,adjusted};
      return {exact,adjusted,result};
    });
    if (joint || contextHits.length || candidates.some((row,i)=>row.adjusted!==pool[i].score)) {
      candidates.sort((a,b)=>Number(b.exact)-Number(a.exact) || b.adjusted-a.adjusted);
    }
    return candidates.slice(0,5).map(row=>row.result);
  };
}
