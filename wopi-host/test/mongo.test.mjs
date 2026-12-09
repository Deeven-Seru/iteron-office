// Real MongoDB repository integration test. Skipped unless TEST_MONGODB_URI is
// set. Uses a throwaway database + collections and drops only what it created.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { MongoRepository } from '../src/mongo.mjs';

const TEST_URI = process.env.TEST_MONGODB_URI || process.env.MONGODB_URI_FOR_TESTS;

test('MongoRepository: files, atomic versions, locks, rename, delete, audit', { skip: !TEST_URI }, async (t) => {
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(TEST_URI);
  await client.connect();
  const dbName = `iteron_adapter_check_${crypto.randomBytes(4).toString('hex')}`;
  t.after(async () => { await client.db(dbName).dropDatabase().catch(()=>{}); await client.close(); });

  const repo = new MongoRepository({ client, dbName });
  await repo.ready();

  const file = await repo.createFile({ tenantId: 't1', ownerId: 'u1', name: 'Q4.xlsx', mime: 'x' });
  assert.ok(file.fileId.startsWith('f_'));
  assert.equal(file.version, 0);
  assert.equal(file.tenantId, 't1');

  assert.equal(await repo.getFile(file.fileId).then(f=>f.name), 'Q4.xlsx');
  assert.equal(await repo.getFile(file.fileId + 'x'), null);
  assert.equal((await repo.listFiles('t1')).length, 1);
  assert.equal((await repo.listFiles('t2')).length, 0);

  const v1 = await repo.commitNewVersion({ fileId: file.fileId, size: 5, updatedBy: 'u1', expectedVersion: 0 });
  assert.ok(v1.file);
  assert.equal(v1.file.version, 1);
  assert.equal(v1.file.size, 5);
  assert.ok(v1.file.storageKey.endsWith('/1'));

  const stale = await repo.commitNewVersion({ fileId: file.fileId, size: 9, expectedVersion: 0 });
  assert.equal(stale.conflict, true);
  assert.equal(stale.version, 1);

  const concurrent = await Promise.all([
    repo.commitNewVersion({ fileId: file.fileId, size: 6, expectedVersion: 1 }),
    repo.commitNewVersion({ fileId: file.fileId, size: 7, expectedVersion: 1 }),
  ]);
  assert.equal(concurrent.filter((r) => r.file).length, 1);
  assert.equal(concurrent.filter((r) => r.conflict).length, 1);
  const current = await repo.getFile(file.fileId);
  assert.equal(current.version, 2);

  // Locks
  let lock = await repo.acquireLock(file.fileId, 'L1', 30_000);
  assert.equal(lock.ok, true);
  lock = await repo.acquireLock(file.fileId, 'L2', 30_000);
  assert.equal(lock.ok, false);
  assert.equal(lock.currentLockId, 'L1');
  assert.equal((await repo.getLock(file.fileId)).lockId, 'L1');
  assert.equal((await repo.refreshLock(file.fileId, 'L1', 30_000)).ok, true);
  // X-WOPI-OldLock hand-off
  lock = await repo.acquireLock(file.fileId, 'L3', 30_000, 'L1');
  assert.equal(lock.ok, true);
  assert.equal((await repo.getLock(file.fileId)).lockId, 'L3');
  assert.equal((await repo.releaseLock(file.fileId, 'L3')).ok, true);
  assert.equal(await repo.getLock(file.fileId), null);

  // Rename + soft delete
  const renamed = await repo.rename({ fileId: file.fileId, tenantId: 't1', requestedName: 'Annual.xlsx' });
  assert.equal(renamed.name, 'Annual.xlsx');
  assert.equal(await repo.rename({ fileId: file.fileId, tenantId: 't2', requestedName: 'x' }), null);
  assert.equal(await repo.softDelete({ fileId: file.fileId, tenantId: 't1' }), true);
  assert.equal(await repo.getFile(file.fileId), null);
  assert.ok(await repo.getFile(file.fileId, { includeDeleted: true }));

  await repo.audit({ type: 'file.put', fileId: file.fileId, userId: 'u1' });
  const auditCount = await repo.auditLog.countDocuments({ fileId: file.fileId });
  assert.ok(auditCount >= 1);
});
