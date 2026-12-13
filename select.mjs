import {adaptiveInput} from './adaptive.mjs';
import {termCounts} from './ranking.mjs';

export const selectInput=adaptiveInput.omit({rerank:true});
const formats=[
  ['pdf',/\bpdfs?\b/i],
  ['docx',/\b(?:docx|ms word|microsoft word|word documents?)\b|\bword\b\s*(?:文档|报告|文件|合同)/i],
  ['xlsx',/\b(?:xlsx?|excel|spreadsheets?)\b|电子表格/i],
  ['pptx',/\b(?:pptx?|powerpoint)\b|演示文稿|幻灯片/i]
];
const formatsIn=text=>formats.filter(([,pattern])=>pattern.test(text)).map(([name])=>name);
const terms=text=>new Set(termCounts(text).frequencies.keys());
const matches=(text,words)=>[...words].some(word=>text.has(word));
const advertised=row=>terms(row.name+' '+row.description);
const aliases=new Map([['ts','typescript'],['js','javascript'],['py','python'],['golang','go'],['dotnet','net']]);
const stackWords=text=>new Set([...terms(text)].map(term=>aliases.get(term)??term));

function ambiguous(reason,rows) {
  return {status:'ambiguous',skill:null,reason,options:rows.slice(0,3).map(({name,uri})=>({name,uri}))};
}
function none(reason) {
  return {status:'no_match',skill:null,reason};
}
function selected({name,uri,description,ranking},reason,explain) {
  return {status:'selected',skill:{name,uri,description},reason,...(explain&&ranking?{ranking}:{})};
}

// A name belongs to a catalog generation. Never collapse duplicate publishers
// or carry a selected URI over to a different snapshot.
export function selector(state) {
  const names=Map.groupBy(state.catalog.entries.map(({uri,frontmatter:{name,description}})=>
    ({uri,name,description})),row=>row.name.toLowerCase());
  const byName=(rows,reason)=>rows.length===1 ? selected(rows[0],reason) : ambiguous('duplicate_name',rows);
  return async function select({query,context,project,explain}) {
    const exact=names.get(query.trim().toLowerCase());
    if(exact)return byName(exact,'exact_name');
    const text=query.normalize('NFKC');
    const exclusions=text.match(/(?:不要|不用|禁止|避免|\b(?:not|without|avoid)\b)[^，。；,;.!?]*/gi)??[];
    const excluded=new Set(exclusions.flatMap(formatsIn));
    const requested=formatsIn(text).filter(key=>!excluded.has(key));
    if(excluded.size && !requested.length)return none('excluded_format');
    if(requested.length && requested.some(key=>names.has(key))){
      const output=text.split(/转(?:换)?[成为]|导出(?:成|为)|做成|生成|另存为|\b(?:into|to|as)\b/i).at(-1);
      const targets=formatsIn(output).filter(key=>!excluded.has(key));
      const keys=targets.length===1 ? targets : requested;
      if(keys.length>1)return ambiguous('multiple_formats',keys.flatMap(k=>names.get(k)??[]));
      const guides=names.get(keys[0]);
      if(!guides)return none('unsupported_format');
      return byName(guides,'document_format');
    }
    const hits=await state.adaptive({query,context,project,explain:true,
      rerank:context && state.contextual?'semantic':'classic'});
    if(!hits.length)return none('no_candidates');
    const required=stackWords(context??'');
    const eligible=context ? hits.filter(hit=>required.size &&
      required.isSubsetOf(stackWords(hit.name+' '+hit.description))) : hits;
    if(!eligible.length)return none('context_mismatch');
    const [top,second]=eligible;
    if(top!==hits[0] && !hits[0].ranking.contextMatch)return none('context_mismatch');
    const task=state.taskText ? await state.taskText(query) : query;
    const words=terms(query+' '+task).difference(required);
    const firstName=terms(top.name);
    const named=matches(words,firstName);
    const tagged=matches(terms(query),terms(state.labels?.[top.uri]??''));
    const overlap=row=>words.intersection(advertised(row)).size;
    const supported=named || tagged || overlap(top)>=2;
    const score=top.ranking.adjusted;
    if(!supported && !(context && overlap(top)>0 && (top.ranking.recovered || top.ranking.similarity>=0.75)))
      return none('weak_task_match');
    if(!context && state.hybrid && !named && !tagged && score<0.35)return none('weak_task_match');
    // A specialized variant should not silently displace an existing general
    // guide if the request never specified its distinguishing qualifier.
    const parts=top.name.toLowerCase().split('-');
    if(parts.length>=3){
      const parent=names.get(parts.slice(0,-1).join('-'));
      const qualifier=stackWords(parts.at(-1));
      const request=stackWords(query+' '+task+' '+(context??''));
      if(parent && qualifier.size && !matches(request,qualifier)
        && parent.some(row=>overlap(row)>=2 || stackWords(row.name).isSubsetOf(request))){
        return ambiguous('specialization_unclear',[top,...parent]);
      }
    }
    if(second){
      if(top.ranking.recovered && !required.isSubsetOf(stackWords(top.name)) &&
         eligible.some(row=>required.isSubsetOf(stackWords(row.name)))){
        return ambiguous('needs_context',eligible);
      }
      const close=second.ranking.adjusted>=score*0.85 && overlap(top)<overlap(second)+2 && !tagged;
      // Two variants of the same guide need a distinguishing constraint.
      const other=terms(second.name);
      const common=firstName.intersection(other);
      const unique=firstName.difference(other);
      const sibling=common.size>=2 && !matches(words,unique) &&
        (!context || top.ranking.contextMatch<=second.ranking.contextMatch);
      if(close || sibling)return ambiguous('needs_context',eligible);
    }
    return selected(top,context?'task_and_context':'task_match',explain);
  };
}
