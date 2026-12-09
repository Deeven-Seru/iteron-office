import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { checkMongoFileAccess, permsForRole } from '../src/sharing.mjs';

test('permsForRole maps viewer/editor/owner', () => {
  assert.deepEqual(permsForRole('viewer'), ['read']);
  assert.ok(permsForRole('editor').includes('write'));
  assert.ok(!permsForRole('editor').includes('delete'));
  assert.ok(permsForRole('owner').includes('delete'));
});

const URI = process.env.TEST_MONGODB_URI;

test('checkMongoFileAccess against real Mongo: owner + user/org shares + role + revoke + expiry', { skip: !URI }, async (t) => {
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(URI); await client.connect();
  const dbName = `iteron_share_check_${crypto.randomBytes(4).toString('hex')}`; const db = client.db(dbName);
  t.after(async () => { await db.dropDatabase().catch(()=>{}); await client.close(); });

  const file = { fileId:'f_1', ownerId:'u_owner', tenantId:'org_1', deletedAt:null };
  await db.collection('files').insertOne(file);
  const claims = { sub:'u_guest', tenant:'org_1' };

  assert.equal(await checkMongoFileAccess(db, { fileId:'f_1', claims:{sub:'u_owner',tenant:'org_1'}, file, requiredPerm:'delete' }), true);
  assert.equal(await checkMongoFileAccess(db, { fileId:'f_1', claims, file, requiredPerm:'read' }), false);

  const share = { shareId:'s_1', fileId:'f_1', granteeType:'user', granteeId:'u_guest', role:'viewer', expiresAt:null };
  await db.collection('shares').insertOne(share);
  assert.equal(await checkMongoFileAccess(db, { fileId:'f_1', claims, file, requiredPerm:'read' }), true);
  assert.equal(await checkMongoFileAccess(db, { fileId:'f_1', claims, file, requiredPerm:'write' }), false);

  await db.collection('shares').updateOne({ shareId:'s_1' }, { $set: { role:'editor' } });
  assert.equal(await checkMongoFileAccess(db, { fileId:'f_1', claims, file, requiredPerm:'write' }), true);
  assert.equal(await checkMongoFileAccess(db, { fileId:'f_1', claims, file, requiredPerm:'rename' }), true);
  assert.equal(await checkMongoFileAccess(db, { fileId:'f_1', claims, file, requiredPerm:'delete' }), false);

  await db.collection('shares').deleteOne({ shareId:'s_1' });
  await db.collection('shares').insertOne({ ...share, shareId:'s_2', granteeType:'organization', granteeId:'org_1', role:'editor' });
  assert.equal(await checkMongoFileAccess(db, { fileId:'f_1', claims, file, requiredPerm:'write' }), true);

  await db.collection('shares').deleteOne({ shareId:'s_2' });
  await db.collection('shares').insertOne({ ...share, shareId:'s_3', expiresAt: new Date(Date.now() - 1000) });
  assert.equal(await checkMongoFileAccess(db, { fileId:'f_1', claims, file, requiredPerm:'read' }), false);   // expired

  await db.collection('shares').deleteMany({});   // revoke
  assert.equal(await checkMongoFileAccess(db, { fileId:'f_1', claims, file, requiredPerm:'read' }), false);
});
