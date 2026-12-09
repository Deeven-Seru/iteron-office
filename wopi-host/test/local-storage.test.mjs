import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { LocalFileStorage } from '../src/local-storage.mjs';

async function tmp() { return fs.mkdtemp(path.join(os.tmpdir(), 'iteron-storage-')); }

test('LocalFileStorage writes immutable version keys + reads; rejects escaping keys', async (t) => {
  const dir = await tmp(); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const s = new LocalFileStorage(dir);

  await s.writeVersion('t1', 'f1', 1, Buffer.from('hello'));
  await s.writeVersion('t1', 'f1', 1, Buffer.from('hello'));    // idempotent rewrite of own test key
  await s.writeVersion('t1', 'f1', 2, Buffer.from('world'));
  assert.equal((await s.readVersion('t1', 'f1', 1)).toString(), 'hello');
  assert.equal((await s.readVersion('t1', 'f1', 2)).toString(), 'world');
  assert.equal((await s.readVersion('t1', 'f1', 0)).length, 0);
  assert.equal((await s.read('tenants/t1/files/f1/1')).toString(), 'hello');

  for (const bad of ['/etc/passwd', '../x', 'a/../x', 'a//x', 'a/./x', 'a\\x', 'a/..', 'a/']) {
    await assert.rejects(() => s.write(bad, Buffer.from('x')), /rejected|unsafe|escape/);
  }
});

test('LocalFileStorage version 0 + version writes land under tenants/<t>/files/<f>/<v>', async (t) => {
  const dir = await tmp(); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const s = new LocalFileStorage(dir);
  await s.writeVersion('t_abc', 'f_1', 3, Buffer.from('x'));
  const p = path.join(dir, 'tenants', 't_abc', 'files', 'f_1', '3');
  assert.equal((await fs.readFile(p)).toString(), 'x');
});
