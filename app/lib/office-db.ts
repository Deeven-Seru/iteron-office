import type { MongoClient, Db } from 'mongodb';

let clientPromise: Promise<MongoClient> | null = null;
let cachedDb: Db | null = null;

export async function getDb(): Promise<Db> {
  if (cachedDb) return cachedDb;
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI required');
  if (!clientPromise) {
    const { MongoClient } = await import('mongodb');
    const client = new MongoClient(uri);
    clientPromise = client.connect();
  }
  const client = await clientPromise;
  cachedDb = client.db(process.env.MONGODB_DB || 'iteron');
  return cachedDb;
}

export async function ensureIndexes(): Promise<void> {
  const db = await getDb();
  await db.collection('files').createIndex({ fileId: 1 }, { unique: true });
  await db.collection('files').createIndex({ ownerId: 1, updatedAt: -1 });
  await db.collection('files').createIndex({ tenantId: 1, updatedAt: -1 });
  await db.collection('files').createIndex({ name: 'text' });
  await db.collection('shares').createIndex({ shareId: 1 }, { unique: true });
  await db.collection('shares').createIndex({ fileId: 1, granteeType: 1, granteeId: 1, role: 1 });
  await db.collection('shares').createIndex({ granteeType: 1, granteeId: 1, fileId: 1 });
  await db.collection('shares').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await db.collection('auditLog').createIndex({ at: 1 });
  await db.collection('auditLog').createIndex({ fileId: 1, at: -1 });
}
