import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir, mkdtemp, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {Client, InMemoryTransport} from '@modelcontextprotocol/client';
import {SkillsClient} from '@modelcontextprotocol/client/ext/skills';
import {McpServer} from '@modelcontextprotocol/server';
import {openRegistry} from './registry.mjs';

const guide = description => `---\nname: manual\ndescription: ${description}\n---\nRead the reference.\n`;
const attachment = 'references/数据 + guide.bin';

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'hub-registry-'));
  const store = path.join(directory, 'registry');
  const skill = path.join(directory, 'manual');
  await mkdir(path.join(skill, 'references'), {recursive:true});
  await writeFile(path.join(skill, 'SKILL.md'), guide('Original'));
  await writeFile(path.join(skill, attachment), Buffer.from([0, 255, 3]));
  const handles = [];
  async function connect() {
    const registry = await openRegistry(store);
    handles.push(registry);
    return registry;
  }
  t.after(async () => {
    for (const registry of handles) registry.close();
    await rm(directory, {recursive:true, force:true});
  });
  return {store, skill, connect};
}

async function withClient(registry, verify) {
  const server = new McpServer({name:'registry-test', version:'1'});
  const client = new Client({name:'reader', version:'1'});
  const [reader, publisher] = InMemoryTransport.createLinkedPair();
  (await registry.catalog()).attach(server);
  try {
    await server.connect(publisher);
    await client.connect(reader);
    await verify(new SkillsClient(client), client);
  } finally {
    await client.close();
    await server.close();
  }
}

test('reimport is idempotent and history is readable after attachment-only updates and restart', async t => {
  const {skill, connect} = await fixture(t);
  const registry = await connect();
  assert.deepEqual((await registry.catalog()).entries, []);
  const first = await registry.importSkill('team', skill);
  const generation = registry.generation();
  assert.match(first.revision, /^[a-f0-9]{64}$/);
  assert.deepEqual(await registry.importSkill('team', skill), first);
  assert.equal(registry.generation(), generation);

  await writeFile(path.join(skill, attachment), 'Updated attachment');
  const second = await registry.importSkill('team', skill);
  assert.notEqual(first.uri, second.uri);
  assert.notEqual(first.revision, second.revision);
  assert.ok(registry.generation() > generation);
  await writeFile(path.join(skill, 'SKILL.md'), guide('New description'));
  const third = await registry.importSkill('team', skill);
  assert.notEqual(second.uri, third.uri);
  await rm(skill, {recursive:true});
  registry.close();

  const reopened = await connect();
  await withClient(reopened, async (skills, client) => {
    assert.deepEqual((await skills.list()).skills.map(item => item.uri), [third.uri]);
    assert.deepEqual((await client.listResources()).resources.map(item => item.uri), [third.uri]);
    const original = (await skills.get(first.uri)).skill;
    const oldFile = await skills.read(original, attachment);
    assert.equal(oldFile.verified, true);
    assert.deepEqual(Buffer.from(oldFile.bytes), Buffer.from([0, 255, 3]));
    assert.equal((await skills.read(original)).text, guide('Original'));
    const updated = (await skills.get(second.uri)).skill;
    assert.equal((await skills.read(updated, attachment)).text, 'Updated attachment');
    assert.equal((await skills.read((await skills.get(third.uri)).skill)).text, guide('New description'));
    await assert.rejects(() => skills.get(first.uri.replace(first.revision, '0'.repeat(64))));
    await assert.rejects(() => client.readResource({uri:first.uri.replace('SKILL.md','unused.txt')}));
  });
});

test('concurrent CLI publishers preserve both sources and coalesce identical imports', async t => {
  const {store, skill, connect} = await fixture(t);
  const registry = await connect();
  const script = fileURLToPath(new URL('./registry.mjs', import.meta.url));
  const calls = ['north', 'south', 'north'].map(async source => {
    const {stdout} = await promisify(execFile)(process.execPath, [script, 'import', store, source, skill]);
    return JSON.parse(stdout);
  });
  const [north, south, repeated] = await Promise.all(calls);
  assert.deepEqual(repeated, north);
  assert.equal(north.revision, south.revision);
  assert.notEqual(north.uri, south.uri);
  const catalog = await registry.catalog();
  assert.equal(catalog.generation, 2);
  assert.equal(catalog.generation, registry.generation());
  assert.deepEqual(catalog.entries.map(item => item.uri), [north.uri, south.uri]);
});

test('a historical URI can become active again without reimport or changes to other sources',async t=>{
  const {skill,connect}=await fixture(t);
  const registry=await connect();
  const old=await registry.importSkill('north',skill);
  const other=await registry.importSkill('south',skill);
  await writeFile(path.join(skill,'SKILL.md'),guide('New'));
  const latest=await registry.importSkill('north',skill);
  await rm(skill,{recursive:true});
  assert.deepEqual(registry.history(),[{...latest,active:true},{...other,active:true},{...old,active:false}]);
  assert.throws(()=>registry.activate(old.uri.replace('north','missing')),/Unknown revision/);
  assert.throws(()=>registry.activate('file:///tmp/SKILL.md'),/versioned/);
  assert.deepEqual(registry.activate(old.uri),old);
  assert.deepEqual(registry.activate(old.uri),old);
  assert.equal(registry.generation(),4);
  assert.deepEqual((await registry.catalog()).entries.map(e=>e.uri),[old.uri,other.uri]);
  assert.deepEqual(registry.history(),[{...latest,active:false},{...other,active:true},{...old,active:true}]);
});

test('invalid metadata, nested skills, links and unsafe source names leave the published entry intact', async t => {
  const {skill, store, connect} = await fixture(t);
  const registry = await connect();
  const stable = await registry.importSkill('team', skill);
  for (const source of ['../escape', 'x/y', 'team?query', '']) {
    await assert.rejects(() => registry.importSkill(source, skill), /source/i);
  }
  const nested = path.join(skill, 'references', 'SKILL.md');
  await writeFile(nested, guide('Nested'));
  await assert.rejects(() => registry.importSkill('team', skill), /nested/i);
  await rm(nested);
  await writeFile(path.join(skill, 'SKILL.md'), 'invalid');
  await assert.rejects(() => registry.importSkill('team', skill), /frontmatter/i);
  await writeFile(path.join(skill, 'SKILL.md'), guide('New'));
  await symlink(store, path.join(skill, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(() => registry.importSkill('team', skill), /link|unsupported/i);
  assert.equal(registry.generation(), 1);
  assert.deepEqual((await registry.catalog()).entries.map(item => item.uri), [stable.uri]);
});
