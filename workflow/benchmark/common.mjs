import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';

export const json=async file=>JSON.parse(await readFile(file,'utf8'));
export const lock=await json(new URL('./corpus.json',import.meta.url));
export const corpus=path.resolve(lock.checkout,'skills');
export const reviewedFolder='skill-systems-reviewed';
export const sha=data=>createHash('sha256').update(data).digest('hex');
export const reviewedUri=id=>'skill://'+lock.prefix+'/'+reviewedFolder+'/'+id+'/SKILL.md';
export const aasUri=id=>'skill://'+lock.prefix+'/'+id+'/SKILL.md';
