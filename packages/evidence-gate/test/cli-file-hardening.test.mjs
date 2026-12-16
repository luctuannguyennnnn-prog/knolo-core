import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createKnowledgeImageV5 } from '@knolo/core';
import { evidenceSourceDigestV1 } from '../dist/index.js';
import { runEvidenceGate } from '../bin/evidence-gate.mjs';

const encoder = new TextEncoder();

function createFixture(t) {
  const dir = mkdtempSync(
    path.join(tmpdir(), 'knolo-evidence-gate-hardening-')
  );
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const policy = {
    version: 1,
    default: 'deny',
    rules: [{ effect: 'allow', action: 'read', principal: 'support-agent' }],
  };
  const image = createKnowledgeImageV5({
    policy,
    objects: [
      {
        kind: 'chunk',
        bytes: encoder.encode('Refunds are available.'),
        meta: {},
      },
    ],
  });
  const imagePath = path.join(dir, 'knowledge.v5');
  writeFileSync(imagePath, image.bytes);

  const requestObj = {
    principal: 'support-agent',
    policy: {
      knowledge: policy,
      onConflict: 'contested',
      requireEvidenceFor: ['fact'],
    },
    claims: [
      {
        id: 'refunds',
        text: 'Refunds are available.',
        modality: 'fact',
        evidence: [
          {
            objectId: image.objects[0].id,
            sourceDigest: evidenceSourceDigestV1(image, image.objects[0].id),
            start: 0,
            end: image.objects[0].bytes.length,
            relation: 'supports',
          },
        ],
      },
    ],
  };
  const requestPath = path.join(dir, 'request.json');
  writeFileSync(requestPath, JSON.stringify(requestObj));

  const checked = runEvidenceGate([
    'check',
    '--image',
    imagePath,
    '--request',
    requestPath,
  ]);
  const resultPath = path.join(dir, 'result.json');
  writeFileSync(resultPath, JSON.stringify(checked.value));

  return { dir, imagePath, requestPath, resultPath, requestObj, checked };
}

test('evidence-gate CLI rejects invalid UTF-8 bytes in --request and --result', (t) => {
  const { dir, imagePath, requestPath } = createFixture(t);
  const badUtf8Request = path.join(dir, 'bad-request.json');
  writeFileSync(badUtf8Request, Uint8Array.from([0x7b, 0xff, 0x7d]));
  assert.throws(
    () =>
      runEvidenceGate([
        'check',
        '--image',
        imagePath,
        '--request',
        badUtf8Request,
      ]),
    /not valid UTF-8/i
  );

  const badUtf8Result = path.join(dir, 'bad-result.json');
  writeFileSync(badUtf8Result, Uint8Array.from([0x7b, 0xfe, 0x7d]));
  assert.throws(
    () =>
      runEvidenceGate([
        'explain',
        '--image',
        imagePath,
        '--request',
        requestPath,
        '--result',
        badUtf8Result,
      ]),
    /not valid UTF-8/i
  );
});

test('evidence-gate CLI accepts UTF-8 BOM-prefixed request and result JSON', (t) => {
  const { dir, imagePath, requestObj, checked } = createFixture(t);
  const bom = Uint8Array.from([0xef, 0xbb, 0xbf]);
  const bomRequestPath = path.join(dir, 'request-bom.json');
  writeFileSync(
    bomRequestPath,
    Buffer.concat([bom, Buffer.from(JSON.stringify(requestObj), 'utf8')])
  );
  const bomResultPath = path.join(dir, 'result-bom.json');
  writeFileSync(
    bomResultPath,
    Buffer.concat([bom, Buffer.from(JSON.stringify(checked.value), 'utf8')])
  );

  const checkOut = runEvidenceGate([
    'check',
    '--image',
    imagePath,
    '--request',
    bomRequestPath,
  ]);
  assert.equal(checkOut.value.overall, 'supported');

  const explainOut = runEvidenceGate([
    'explain',
    '--image',
    imagePath,
    '--request',
    bomRequestPath,
    '--result',
    bomResultPath,
  ]);
  assert.match(
    explainOut.value.claims[0].evidence[0].text,
    /Refunds are available/
  );
});

test('evidence-gate CLI rejects directories and oversized JSON files before reading', (t) => {
  const { dir, imagePath, requestPath } = createFixture(t);
  const subdir = path.join(dir, 'subdir');
  mkdirSync(subdir);

  for (const args of [
    ['check', '--image', subdir, '--request', requestPath],
    ['check', '--image', imagePath, '--request', subdir],
    [
      'explain',
      '--image',
      imagePath,
      '--request',
      requestPath,
      '--result',
      subdir,
    ],
  ]) {
    assert.throws(() => runEvidenceGate(args), /regular file/i, args.join(' '));
  }

  const hugeRequest = path.join(dir, 'huge-request.json');
  writeFileSync(hugeRequest, '');
  truncateSync(hugeRequest, 16 * 1024 * 1024 + 1);
  assert.throws(
    () =>
      runEvidenceGate([
        'check',
        '--image',
        imagePath,
        '--request',
        hugeRequest,
      ]),
    /exceeds/i
  );

  const hugeResult = path.join(dir, 'huge-result.json');
  writeFileSync(hugeResult, '');
  truncateSync(hugeResult, 16 * 1024 * 1024 + 1);
  assert.throws(
    () =>
      runEvidenceGate([
        'explain',
        '--image',
        imagePath,
        '--request',
        requestPath,
        '--result',
        hugeResult,
      ]),
    /exceeds/i
  );
});

test('evidence-gate CLI rejects whitespace-only valued options', () => {
  for (const flag of ['--image', '--request', '--result', '--out']) {
    for (const blank of ['   ', '\t']) {
      assert.throws(() => runEvidenceGate(['check', flag, blank]), {
        message: `${flag} requires a value.`,
      });
    }
  }
});
