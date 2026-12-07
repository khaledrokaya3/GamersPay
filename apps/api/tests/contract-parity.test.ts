import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function sha256Normalized(content: string): string {
  return createHash('sha256').update(content.replace(/\r\n/g, '\n')).digest('hex');
}

test('contract parity: SHA-256 comparison of entry-mode.ts between API and WEB contracts', () => {
  const apiBuffer = readFileSync(resolve(__dirname, '../src/shared/entry-mode.ts'));
  const webBuffer = readFileSync(resolve(__dirname, '../../web/src/contract/entry-mode.ts'));

  const apiRawHash = sha256Buffer(apiBuffer);
  const webRawHash = sha256Buffer(webBuffer);

  assert.equal(
    apiRawHash,
    webRawHash,
    `entry-mode raw SHA-256 mismatch: API=${apiRawHash} vs WEB=${webRawHash}`,
  );

  const apiNormHash = sha256Normalized(apiBuffer.toString('utf8'));
  const webNormHash = sha256Normalized(webBuffer.toString('utf8'));

  assert.equal(
    apiNormHash,
    webNormHash,
    `entry-mode normalized SHA-256 mismatch: API=${apiNormHash} vs WEB=${webNormHash}`,
  );
  assert.equal(apiNormHash, '93970d21cd81aa0ccc36fa437c54e5e3ec67dcedb9c0dc439cb8eeef33e25528');
});

test('contract parity: SHA-256 comparison of errors.ts between API and WEB contracts', () => {
  const apiBuffer = readFileSync(resolve(__dirname, '../src/shared/errors.ts'));
  const webBuffer = readFileSync(resolve(__dirname, '../../web/src/contract/errors.ts'));

  const apiNormHash = sha256Normalized(apiBuffer.toString('utf8'));
  const webNormHash = sha256Normalized(webBuffer.toString('utf8'));

  assert.equal(
    apiNormHash,
    webNormHash,
    `errors normalized SHA-256 mismatch: API=${apiNormHash} vs WEB=${webNormHash}`,
  );
});
