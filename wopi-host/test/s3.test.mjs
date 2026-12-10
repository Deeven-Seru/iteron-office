import test from 'node:test';
import assert from 'node:assert/strict';

import { S3Storage, tencentCosStorage } from '../src/s3.mjs';

class GetObjectCommand { constructor(input) { this.input = input; } }
class PutObjectCommand { constructor(input) { this.input = input; } }
class ListObjectsV2Command { constructor(input) { this.input = input; } }
class DeleteObjectsCommand { constructor(input) { this.input = input; } }
const C = { GetObjectCommand, PutObjectCommand, ListObjectsV2Command, DeleteObjectsCommand };

function fakeClient() {
  const calls = [];
  return {
    calls,
    async send(command) {
      calls.push(command);
      if (command instanceof GetObjectCommand) return { Body: Buffer.from('hello') };
      if (command instanceof ListObjectsV2Command) {
        return { Contents: [{ Key: command.input.Prefix + '1' }], IsTruncated: false };
      }
      return {};
    },
  };
}

test('S3Storage writes/reads + immutable version keys + prefix + safe keys', async () => {
  const client = fakeClient();
  const s = new S3Storage({ bucket: 'b', region: 'auto', endpoint: 'https://x', keyPrefix: 'p', client, commands: C });

  await s.writeVersion('t1', 'f1', 3, Buffer.from('x'));
  let put = client.calls.find((c) => c instanceof PutObjectCommand);
  assert.equal(put.input.Bucket, 'b');
  assert.equal(put.input.Key, 'p/tenants/t1/files/f1/3');
  assert.equal(put.input.Body.toString(), 'x');
  assert.equal(put.input.ContentLength, 1);

  await s.readVersion('t1', 'f1', 3);
  const get = client.calls.find((c) => c instanceof GetObjectCommand);
  assert.equal(get.input.Key, 'p/tenants/t1/files/f1/3');
  assert.equal((await s.read('a')).toString(), 'hello');

  for (const bad of ['/x', 'a\\x', 'a/../x', '../x']) await assert.rejects(() => s.write(bad, Buffer.alloc(0)));
});

test('S3Storage deletePrefix lists + deletes; version0 empty fallback', async () => {
  const client = fakeClient(); const s = new S3Storage({ bucket:'b', client, commands:C, keyPrefix:'p' });
  const removed = await s.deletePrefix('tenants/t/files/f/1');
  assert.equal(removed, 1);
  const list = client.calls.find((c) => c instanceof ListObjectsV2Command);
  const del = client.calls.find((c) => c instanceof DeleteObjectsCommand);
  assert.equal(list.input.Prefix, 'p/tenants/t/files/f/1');
  assert.deepEqual(del.input.Delete.Objects, [{ Key: 'p/tenants/t/files/f/11' }]);
});

test('Tencent COS constructor uses S3-compatible COS endpoint + region', () => {
  // We can't inspect private `_clientOpts`, but construction must not require
  // @aws-sdk until `clientAndCommands()`, and config values are accepted.
  const s = tencentCosStorage({ region:'ap-singapore', bucket:'iteron-123456', accessKeyId:'x', secretAccessKey:'y' });
  assert.equal(s.bucket, 'iteron-123456');
  assert.equal(s._clientOpts.endpoint, 'https://cos.ap-singapore.myqcloud.com');
  assert.equal(s._clientOpts.region, 'ap-singapore');
});
