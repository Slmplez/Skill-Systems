import {json,reviewedUri,aasUri} from './common.mjs';
export const tasks=await json(new URL('./tasks.json',import.meta.url));
export const specs=await json(new URL('./tools.json',import.meta.url));
const labels=await json(new URL('./tags.json',import.meta.url));
export const tags=Object.fromEntries(Object.entries(labels).map(([name,words])=>
  [Object.values(specs).some(spec=>spec.skill===name)?reviewedUri(name):aasUri(name),words]));
export const externalProbes=[
  {query:'Set up an isolated git working tree for a branch before editing',gold:[aasUri('using-git-worktrees')]},
  {query:'给新分支建一个独立的 Git 工作树，同时保留当前检出',gold:[aasUri('using-git-worktrees')]},
  {query:'Use Obsidian Markdown with embedded notes and wikilinks',gold:[aasUri('obsidian-markdown')]},
  {query:'写一份 Obsidian 笔记，嵌入另一篇笔记并使用双链',gold:[aasUri('obsidian-markdown')]},
  {query:'Route a PDF conversion request based on the target format',gold:[aasUri('pdf-conversion-router')]},
  {query:'根据目标格式选择 PDF 转换流程',gold:[aasUri('pdf-conversion-router')]}
];
export const probes=task=>task.probes.map(([op,query])=>({op,query,gold:op?[reviewedUri(specs[op].skill)]:[]}));
