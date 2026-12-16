import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defineConnectorManifest,
  isActionSupported,
  manifestAction,
  validateConnectorManifest,
} from '../src/index.ts';
import type {
  ConnectorActionDeclaration,
  ConnectorManifest,
  ManifestValidation,
} from '../src/index.ts';

const githubManifest: ConnectorManifest = defineConnectorManifest({
  service: 'github',
  label: 'GitHub',
  auth: 'bearer',
  baseUrl: 'public',
  actions: [
    { id: 'repo.read', type: 'read', riskLevel: 'low', reversibility: 'reversible', egress: false, labelKey: 'action.repoRead' },
    { id: 'pr.comment', type: 'write', riskLevel: 'medium', reversibility: 'compensable', egress: true, labelKey: 'action.prComment' },
    { id: 'pr.merge', type: 'write', riskLevel: 'high', reversibility: 'compensable', egress: false, labelKey: 'action.prMerge' },
  ],
});

const gmailManifest: ConnectorManifest = defineConnectorManifest({
  service: 'gmail',
  label: 'Gmail',
  auth: 'bearer',
  baseUrl: 'public',
  actions: [
    { id: 'mail.list', type: 'read', riskLevel: 'low', reversibility: 'reversible', egress: false },
    { id: 'mail.send', type: 'send', riskLevel: 'high', reversibility: 'irreversible', egress: true, labelKey: 'action.mailSend' },
  ],
});

const localManifest: ConnectorManifest = defineConnectorManifest({
  service: 'local',
  label: 'Local tools',
  auth: 'none',
  baseUrl: 'none',
  actions: [
    { id: 'file.delete', type: 'write', riskLevel: 'high', reversibility: 'irreversible', egress: false, destructive: true },
    { id: 'shell.exec', type: 'execute', riskLevel: 'high', reversibility: 'irreversible', egress: false, destructive: true },
  ],
});

const readAction = {
  id: 'repo.read',
  type: 'read',
  riskLevel: 'low',
  reversibility: 'reversible',
  egress: false,
} as const;

/** A valid manifest around one action whose fields are overridden by the caller. */
function manifestWithAction(overrides: Record<string, unknown>): unknown {
  return {
    service: 'acme',
    label: 'Acme',
    auth: 'bearer',
    baseUrl: 'public',
    actions: [{ ...readAction, ...overrides }],
  };
}

/** A valid manifest with top-level fields overridden by the caller. */
function manifestWithTop(overrides: Record<string, unknown>): unknown {
  return { service: 'acme', label: 'Acme', auth: 'bearer', baseUrl: 'public', actions: [readAction], ...overrides };
}

function codes(result: ManifestValidation): string[] {
  return result.issues.map((issue) => issue.code);
}

test('manifest: well-formed manifests validate cleanly', () => {
  for (const manifest of [githubManifest, gmailManifest, localManifest]) {
    const result = validateConnectorManifest(manifest);
    assert.deepEqual(result, { ok: true, issues: [] }, `unexpected issues for ${manifest.service}`);
  }
});

test('manifest: defineConnectorManifest returns a frozen copy of the declaration', () => {
  const action = { ...readAction };
  const actions: ConnectorActionDeclaration[] = [action];
  const manifest = defineConnectorManifest({
    service: 'github',
    label: 'GitHub',
    auth: 'bearer',
    baseUrl: 'public',
    actions,
  });

  assert.ok(Object.isFrozen(manifest));
  assert.ok(Object.isFrozen(manifest.actions));
  assert.ok(Object.isFrozen(manifest.actions[0]));
  assert.deepEqual(manifest.actions[0], {
    id: 'repo.read',
    type: 'read',
    riskLevel: 'low',
    reversibility: 'reversible',
    egress: false,
  });

  // The defined manifest is a copy: changing the caller's array afterwards changes nothing.
  actions.push({ ...readAction, id: 'pr.list' });
  assert.equal(manifest.actions.length, 1);
  assert.throws(() => {
    (manifest.actions as ConnectorActionDeclaration[]).push({ ...readAction, id: 'pr.list' });
  }, TypeError);
});

test('manifest: top-level fields and service slugs are validated per rule', () => {
  const result = validateConnectorManifest({
    service: 'GitHub!',
    label: '   ',
    auth: 'oauth',
    baseUrl: 'intranet',
    actions: [],
  });
  assert.equal(result.ok, false);
  assert.deepEqual(codes(result).sort(), [
    'ACTIONS_EMPTY',
    'AUTH_INVALID',
    'BASE_URL_INVALID',
    'LABEL_INVALID',
    'SERVICE_INVALID',
  ]);
  assert.equal(result.issues.find((issue) => issue.code === 'SERVICE_INVALID')?.path, '$.service');
  assert.match(result.issues.find((issue) => issue.code === 'SERVICE_INVALID')?.message ?? '', /lowercase slug/);
  assert.ok(result.issues.every((issue) => issue.message.length > 0 && issue.path.startsWith('$')));

  for (const service of ['GitHub', '1acme', 'acme_inc', 'a'.repeat(33), '']) {
    const check = validateConnectorManifest(manifestWithTop({ service }));
    assert.deepEqual(codes(check), ['SERVICE_INVALID'], `service ${JSON.stringify(service)}`);
  }
  for (const service of ['a', 'acme', 'acme-2', 'a'.repeat(32)]) {
    assert.equal(validateConnectorManifest(manifestWithTop({ service })).ok, true, `service ${JSON.stringify(service)}`);
  }
});

test('manifest: non-object input, non-array actions and non-object actions are rejected', () => {
  for (const input of [null, undefined, 'manifest', 42, []]) {
    const result = validateConnectorManifest(input);
    assert.equal(result.ok, false);
    assert.deepEqual(codes(result), ['MANIFEST_NOT_OBJECT']);
  }

  for (const actions of [{}, undefined, 'repo.read']) {
    const result = validateConnectorManifest(manifestWithTop({ actions }));
    assert.deepEqual(codes(result), ['ACTIONS_NOT_ARRAY']);
  }

  const badActions = validateConnectorManifest(manifestWithTop({ actions: ['repo.read', readAction, null] }));
  assert.deepEqual(codes(badActions), ['ACTION_NOT_OBJECT', 'ACTION_NOT_OBJECT']);
  assert.deepEqual(
    badActions.issues.map((issue) => issue.path),
    ['$.actions[0]', '$.actions[2]'],
  );
});

test('manifest: duplicate action ids are rejected at the second occurrence', () => {
  const write = {
    id: 'pr.comment',
    type: 'write',
    riskLevel: 'medium',
    reversibility: 'compensable',
    egress: true,
  };
  const result = validateConnectorManifest(
    manifestWithTop({ actions: [write, { ...write, riskLevel: 'high' }] }),
  );
  assert.equal(result.ok, false);
  assert.deepEqual(codes(result), ['ACTION_ID_DUPLICATE']);
  assert.equal(result.issues[0]?.path, '$.actions[1].id');
  assert.match(result.issues[0]?.message ?? '', /pr\.comment/);
});

test('manifest: action ids must be domain.verb', () => {
  for (const id of ['repo', 'Repo.read', 'repo.', '.read', 'repo.read.now', 'repo_read', 'repo.read-write', 'repo.1read', '1repo.read', 'repo. read', 42, undefined, '']) {
    const result = validateConnectorManifest(manifestWithAction({ id }));
    assert.equal(result.ok, false, `id ${JSON.stringify(id)} should be rejected`);
    assert.deepEqual(codes(result), ['ACTION_ID_INVALID'], `id ${JSON.stringify(id)}`);
    assert.equal(result.issues[0]?.path, '$.actions[0].id');
  }
  for (const id of ['repo.read', 'pr.review', 'a.b', 'v2.read', 'issue.create']) {
    assert.equal(validateConnectorManifest(manifestWithAction({ id })).ok, true, `id ${id}`);
  }
});

test('manifest: action fields are type-checked: value sets, egress, destructive, labelKey', () => {
  const result = validateConnectorManifest(
    manifestWithAction({ type: 'delete', riskLevel: 'critical', reversibility: 'permanent' }),
  );
  assert.equal(result.ok, false);
  assert.deepEqual(codes(result).sort(), [
    'ACTION_TYPE_INVALID',
    'REVERSIBILITY_INVALID',
    'RISK_LEVEL_INVALID',
  ]);
  const pathOf = (code: string): string | undefined => result.issues.find((issue) => issue.code === code)?.path;
  assert.equal(pathOf('ACTION_TYPE_INVALID'), '$.actions[0].type');
  assert.equal(pathOf('RISK_LEVEL_INVALID'), '$.actions[0].riskLevel');
  assert.equal(pathOf('REVERSIBILITY_INVALID'), '$.actions[0].reversibility');

  assert.deepEqual(codes(validateConnectorManifest(manifestWithAction({ egress: 'no' }))), ['EGRESS_INVALID']);
  assert.deepEqual(codes(validateConnectorManifest(manifestWithAction({ destructive: 'yes' }))), ['DESTRUCTIVE_INVALID']);
  assert.deepEqual(codes(validateConnectorManifest(manifestWithAction({ destructive: 1 }))), ['DESTRUCTIVE_INVALID']);
  assert.deepEqual(codes(validateConnectorManifest(manifestWithAction({ labelKey: '' }))), ['LABEL_KEY_INVALID']);
  assert.deepEqual(codes(validateConnectorManifest(manifestWithAction({ labelKey: 42 }))), ['LABEL_KEY_INVALID']);
  assert.equal(validateConnectorManifest(manifestWithAction({ labelKey: 'action.repoRead', destructive: false })).ok, true);
});

test('manifest: a send action must set egress: true', () => {
  const send = { type: 'send', riskLevel: 'high', reversibility: 'irreversible' };
  assert.equal(validateConnectorManifest(manifestWithAction({ ...send, egress: true })).ok, true);

  const withoutEgress = validateConnectorManifest(manifestWithAction({ ...send, egress: false }));
  assert.deepEqual(codes(withoutEgress), ['SEND_WITHOUT_EGRESS']);
  assert.equal(withoutEgress.issues[0]?.path, '$.actions[0].egress');

  // A missing egress is an EGRESS_INVALID and is not reported twice as SEND_WITHOUT_EGRESS.
  const missingEgress = validateConnectorManifest(manifestWithAction({ ...send, egress: undefined }));
  assert.deepEqual(codes(missingEgress), ['EGRESS_INVALID']);

  // Non-send actions may keep content local.
  assert.equal(validateConnectorManifest(manifestWithAction({ egress: false })).ok, true);
});

test('manifest: a read action cannot be destructive and must be reversible', () => {
  const destructiveRead = validateConnectorManifest(
    manifestWithAction({ reversibility: 'compensable', destructive: true }),
  );
  assert.deepEqual(codes(destructiveRead).sort(), [
    'DESTRUCTIVE_MUST_BE_IRREVERSIBLE',
    'READ_CANNOT_BE_DESTRUCTIVE',
    'READ_MUST_BE_REVERSIBLE',
  ]);
  assert.equal(
    destructiveRead.issues.find((issue) => issue.code === 'READ_CANNOT_BE_DESTRUCTIVE')?.path,
    '$.actions[0].destructive',
  );

  for (const reversibility of ['compensable', 'irreversible']) {
    assert.deepEqual(codes(validateConnectorManifest(manifestWithAction({ reversibility }))), ['READ_MUST_BE_REVERSIBLE']);
  }
  assert.equal(validateConnectorManifest(manifestWithAction({ reversibility: 'reversible' })).ok, true);
});

test('manifest: destructive actions must be irreversible', () => {
  const write = { type: 'write', riskLevel: 'high', destructive: true };
  for (const reversibility of ['reversible', 'compensable']) {
    const result = validateConnectorManifest(manifestWithAction({ ...write, reversibility }));
    assert.deepEqual(codes(result), ['DESTRUCTIVE_MUST_BE_IRREVERSIBLE'], reversibility);
    assert.equal(result.issues[0]?.path, '$.actions[0].reversibility');
  }

  for (const type of ['write', 'execute', 'send']) {
    const result = validateConnectorManifest(
      manifestWithAction({ type, riskLevel: 'high', reversibility: 'irreversible', egress: true, destructive: true }),
    );
    assert.equal(result.ok, true, `destructive ${type}`);
  }
  assert.equal(
    validateConnectorManifest(manifestWithAction({ type: 'write', destructive: false, reversibility: 'reversible' })).ok,
    true,
  );
});

test('manifest: auth and baseUrl classes must be consistent', () => {
  for (const auth of ['bearer', 'token']) {
    const result = validateConnectorManifest(manifestWithTop({ auth, baseUrl: 'none' }));
    assert.deepEqual(codes(result), ['AUTH_BASE_URL_CONFLICT'], auth);
    assert.equal(result.issues[0]?.path, '$.baseUrl');
  }
  for (const baseUrl of ['none', 'public', 'configured-base']) {
    assert.equal(validateConnectorManifest(manifestWithTop({ auth: 'none', baseUrl })).ok, true, `none/${baseUrl}`);
  }
  for (const [auth, baseUrl] of [['bearer', 'public'], ['bearer', 'configured-base'], ['token', 'public'], ['token', 'configured-base']]) {
    assert.equal(validateConnectorManifest(manifestWithTop({ auth, baseUrl })).ok, true, `${auth}/${baseUrl}`);
  }
});

test('manifest: manifestAction and isActionSupported resolve declared ids only', () => {
  assert.deepEqual(manifestAction(githubManifest, 'pr.comment'), {
    id: 'pr.comment',
    type: 'write',
    riskLevel: 'medium',
    reversibility: 'compensable',
    egress: true,
    labelKey: 'action.prComment',
  });
  assert.equal(manifestAction(githubManifest, 'pr.merge')?.riskLevel, 'high');
  for (const id of ['pr.delete', 'PR.COMMENT', 'pr.comment ', '', 'comment']) {
    assert.equal(manifestAction(githubManifest, id), undefined, id);
    assert.equal(isActionSupported(githubManifest, id), false, id);
  }
  assert.equal(isActionSupported(githubManifest, 'repo.read'), true);
  assert.equal(isActionSupported(gmailManifest, 'mail.send'), true);
  assert.equal(isActionSupported(gmailManifest, 'repo.read'), false);
});
