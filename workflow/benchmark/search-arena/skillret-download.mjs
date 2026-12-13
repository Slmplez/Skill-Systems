import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {createReadStream, createWriteStream, existsSync} from 'node:fs';
import {mkdir, rename, rm, stat} from 'node:fs/promises';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {pathToFileURL} from 'node:url';

// Pinned test split. Do not substitute the larger v1.0 test or the full skill library.
export const revision = '2952a620e1ed7cd7037934d96ac918f44da03e1e';
export const repository = 'anonymous-ed-benchmark/SKILLRET';
export const cacheDir = '.hub-cache/skillret';
export const files = {
  skills: {count: 6006, bytes: 117606037, sha256: '1960453e422e4ba01977197580934ca3c02b2ac302dfa9c0d074707d961b7c81'},
  queries: {count: 4392, bytes: 6053507, sha256: '4d07a35f40e597f8468c6dab480c95a1f9b40ecbde80274081ba2e7c643d0f6d'},
  qrels: {count: 7187, bytes: 661204, sha256: 'edbfae0b8109de460d54e27e6235b1b47316f34956744db0571ad1b4ddb860af'},
};

async function verify(file, expected) {
  assert.equal((await stat(file)).size, expected.bytes, 'Wrong byte count: ' + file);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  assert.equal(hash.digest('hex'), expected.sha256, 'Wrong SHA-256: ' + file);
}

export async function downloadSkillRet(directory = cacheDir) {
  const endpoint = process.env.HF_ENDPOINT || 'https://huggingface.co';
  await mkdir(directory, {recursive: true});
  for (const [name, expected] of Object.entries(files)) {
    const target = path.join(directory, name + '.jsonl');
    if (existsSync(target)) {
      await verify(target, expected);
      console.log('Verified', target);
      continue;
    }
    const source = new URL(`/datasets/${repository}/resolve/${revision}/data/${name}/test.jsonl`, endpoint);
    const temporary = target + '.' + randomUUID() + '.part';
    const signal = AbortSignal.timeout(300_000);
    try {
      const response = await fetch(source, {signal});
      if (!response.ok) throw Error(`${source}: HTTP ${response.status}`);
      await pipeline(response.body, createWriteStream(temporary, {flags: 'wx'}), {signal});
      await verify(temporary, expected);
      await rename(temporary, target);
      console.log('Downloaded and verified', target);
    } finally {
      await rm(temporary, {force: true});
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await downloadSkillRet(process.argv[2]);
}
