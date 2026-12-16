import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  ApprovalMismatchError,
  approvalFingerprint,
  approvalMatches,
  assertApprovalMatches,
  canonicalJson,
  fingerprint,
  sha256Bytes,
  sha256Hex,
  shortHash,
  toHex,
  utf8Bytes,
} from '../src/index.ts';
import type { ApprovalParams } from '../src/index.ts';

test('canonicalJson: sorted keys, preserved array order, defined-only object fields', () => {
  assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
  assert.equal(
    canonicalJson({ nested: { z: 1, a: [{ y: 2, x: 1 }] }, a: true }),
    '{"a":true,"nested":{"a":[{"x":1,"y":2}],"z":1}}',
  );
  assert.equal(canonicalJson([3, 1, 2]), '[3,1,2]');
  assert.equal(canonicalJson({ a: undefined, b: 1 }), '{"b":1}');
  assert.equal(canonicalJson([undefined, 1]), '[null,1]');
  assert.equal(canonicalJson(undefined), 'null');
  assert.equal(canonicalJson(null), 'null');
  assert.equal(canonicalJson('x'), '"x"');
  assert.equal(canonicalJson(1.5), '1.5');
  assert.equal(canonicalJson(true), 'true');
  assert.equal(canonicalJson({ 2: 'two', 10: 'ten', 1: 'one' }), '{"1":"one","10":"ten","2":"two"}');
});

test('fingerprint: stable across key order and equal to SHA-256 of canonical JSON', () => {
  const approved = { repo: 'acme/web', number: 73, options: { draft: true, labels: ['risk', 'approval'] } };
  const reordered = { options: { labels: ['risk', 'approval'], draft: true }, number: 73, repo: 'acme/web' };
  const fp = approvalFingerprint(approved);

  assert.equal(fp, approvalFingerprint(reordered));
  assert.equal(fingerprint(approved), fp);
  assert.equal(fp, sha256Hex(canonicalJson(approved)));
  assert.match(fp, /^[0-9a-f]{64}$/);
  assert.equal(shortHash(fp), fp.slice(0, 8));
  assert.equal(shortHash(fp, 12), fp.slice(0, 12));
});

test('fingerprint: changes when any parameter changes', () => {
  const base: ApprovalParams = {
    repo: 'acme/web',
    number: 73,
    body: 'looks good',
    options: { draft: true, labels: ['risk'] },
    approved: true,
  };
  const baseHash = approvalFingerprint(base);
  const withoutBody: ApprovalParams = { repo: base.repo, number: base.number, options: base.options, approved: base.approved };
  const variants: ApprovalParams[] = [
    { ...base, number: 74 },
    { ...base, number: '73' },
    { ...base, body: 'looks good.' },
    { ...base, body: 'looks good ' },
    { ...base, repo: 'acme/other' },
    { ...base, approved: false },
    { ...base, extra: null },
    withoutBody,
    { ...base, options: { draft: false, labels: ['risk'] } },
    { ...base, options: { draft: true, labels: ['risk', 'approval'] } },
    { ...base, options: { draft: true, labels: [] } },
  ];

  const seen = new Set<string>([baseHash]);
  for (const variant of variants) {
    const hash = approvalFingerprint(variant);
    assert.notEqual(hash, baseHash, JSON.stringify(variant));
    assert.equal(seen.has(hash), false, `unexpected collision for ${JSON.stringify(variant)}`);
    seen.add(hash);
  }
});

test('fingerprint: array order matters while object key order inside arrays does not', () => {
  const first = { items: [{ id: 1, name: 'a' }, { id: 2, name: 'b' }] };
  const sameKeysReordered = { items: [{ name: 'a', id: 1 }, { name: 'b', id: 2 }] };
  const swapped = { items: [{ id: 2, name: 'b' }, { id: 1, name: 'a' }] };
  const tagged = { items: [{ id: 1, name: 'a' }, { id: 2, name: 'b', tag: 'x' }] };

  assert.equal(approvalFingerprint(first), approvalFingerprint(sameKeysReordered));
  assert.notEqual(approvalFingerprint(first), approvalFingerprint(swapped));
  assert.notEqual(approvalFingerprint(first), approvalFingerprint(tagged));
  assert.notEqual(fingerprint([1, 2]), fingerprint([2, 1]));
  assert.notEqual(fingerprint([1, 2]), fingerprint(['1', '2']));
});

test('sha256Hex: known vectors and raw-byte helpers agree', () => {
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256Hex('hello'), '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
  assert.equal(
    sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
  );
  assert.equal(toHex(sha256Bytes(utf8Bytes('abc'))), sha256Hex('abc'));
});

test('sha256Hex: matches node:crypto across padding boundaries and unicode', () => {
  const inputs = [
    '',
    'a',
    'abc',
    'a'.repeat(55),
    'a'.repeat(56),
    'a'.repeat(57),
    'a'.repeat(63),
    'a'.repeat(64),
    'a'.repeat(65),
    'a'.repeat(1000),
    '审批 ✓ 邮件 — ünïcode 🚀',
    '\u0000\u0001\u007f',
    '{"repo":"acme/web","n":73}',
  ];
  for (const input of inputs) {
    const expected = createHash('sha256').update(input, 'utf8').digest('hex');
    assert.equal(sha256Hex(input), expected, `sha256Hex mismatch for length ${input.length}`);
    assert.equal(toHex(sha256Bytes(utf8Bytes(input))), expected, `byte-level mismatch for length ${input.length}`);
  }
});

test('approvalMatches: same payload true; mutated, extended or removed parameters false', () => {
  const approved: ApprovalParams = { number: 73, repo: 'acme/web', comment: 'lgtm' };
  const hash = approvalFingerprint(approved);

  assert.equal(approvalMatches(hash, { comment: 'lgtm', repo: 'acme/web', number: 73 }), true);
  assert.equal(approvalMatches(hash, approved), true);

  const mutations: ApprovalParams[] = [
    { ...approved, number: 74 },
    { ...approved, comment: 'lgtm!' },
    { ...approved, extra: true },
    { number: 73, repo: 'acme/web' },
  ];
  for (const mutated of mutations) assert.equal(approvalMatches(hash, mutated), false, JSON.stringify(mutated));

  assert.equal(approvalMatches(hash.slice(0, 63), approved), false);
  assert.equal(approvalMatches('', approved), false);
  assert.equal(approvalMatches(hash.toUpperCase(), approved), false);
  assert.equal(approvalMatches(` ${hash}`, approved), false);
});

test('approvalMatches: nested objects and array order/contents are part of the binding', () => {
  const approved: ApprovalParams = {
    target: { repo: 'acme/web', labels: ['bug', 'risk'] },
    recipients: ['ada@example.com'],
    dryRun: true,
  };
  const hash = approvalFingerprint(approved);

  assert.equal(
    approvalMatches(hash, {
      dryRun: true,
      recipients: ['ada@example.com'],
      target: { labels: ['bug', 'risk'], repo: 'acme/web' },
    }),
    true,
  );

  const mutated: ApprovalParams[] = [
    { ...approved, target: { repo: 'acme/web', labels: ['risk', 'bug'] } },
    { ...approved, target: { repo: 'acme/web', labels: ['bug', 'risk', 'risk'] } },
    { ...approved, target: { repo: 'acme/other', labels: ['bug', 'risk'] } },
    { ...approved, recipients: ['ada@example.com', 'mallory@example.com'] },
    { ...approved, recipients: [] },
    { ...approved, dryRun: false },
  ];
  for (const candidate of mutated) assert.equal(approvalMatches(hash, candidate), false);

  // Adding a nested field is also a change.
  assert.equal(
    approvalMatches(hash, {
      ...approved,
      target: { repo: 'acme/web', labels: ['bug', 'risk'], issue: 42 },
    }),
    false,
  );
});

test('assertApprovalMatches: quiet for the approved payload, ApprovalMismatchError with APPR_SNAPSHOT_EXPIRED on a change', () => {
  const approved: ApprovalParams = { repo: 'acme/web', number: 73 };
  const hash = approvalFingerprint(approved);

  // Same payload, different key order: accepted.
  assert.doesNotThrow(() => assertApprovalMatches(hash, { number: 73, repo: 'acme/web' }));
  assert.equal(assertApprovalMatches(hash, { repo: 'acme/web', number: 73 }), undefined);

  const mutated: ApprovalParams = { ...approved, number: 74 };
  let caught: unknown;
  try {
    assertApprovalMatches(hash, mutated);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof ApprovalMismatchError);
  assert.ok(caught instanceof Error);
  assert.equal(caught.name, 'ApprovalMismatchError');
  assert.equal(caught.code, 'APPR_SNAPSHOT_EXPIRED');
  assert.equal(caught.snapshotHash, hash);
  assert.equal(caught.currentHash, approvalFingerprint(mutated));
  assert.notEqual(caught.currentHash, hash);
  assert.match(caught.message, /APPR_SNAPSHOT_EXPIRED/);

  assert.throws(() => assertApprovalMatches(hash, { ...approved, extra: 'added' }), ApprovalMismatchError);
});

test('TOCTOU: an approval bound to one payload cannot be replayed after a nested parameter changes', () => {
  // What the human saw and approved (Omni: snapshot.dryRunParams, hashed into snapshot.hash).
  const shown: ApprovalParams = { repo: 'acme/web', issue: 42, labels: ['bug'], close: false };
  const snapshotHash = approvalFingerprint(shown);

  // Between approval and execution the payload is altered, including a nested array element.
  const atExecution: ApprovalParams = { repo: 'acme/web', issue: 42, labels: ['bug', 'security'], close: true };
  assert.equal(approvalMatches(snapshotHash, atExecution), false);
  assert.throws(
    () => assertApprovalMatches(snapshotHash, atExecution),
    (error: unknown) => error instanceof ApprovalMismatchError && error.code === 'APPR_SNAPSHOT_EXPIRED',
  );

  // Re-approving the new payload produces a different fingerprint, and that one matches.
  const reapprovedHash = approvalFingerprint(atExecution);
  assert.notEqual(reapprovedHash, snapshotHash);
  assert.equal(approvalMatches(reapprovedHash, atExecution), true);
  assert.doesNotThrow(() => assertApprovalMatches(reapprovedHash, { ...atExecution }));
});
