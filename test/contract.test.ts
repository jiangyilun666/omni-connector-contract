import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONNECTOR_ERROR_CODES,
  ConnectorRegistry,
  MAX_ERROR_TEXT,
  boundedErrorText,
  classifyStatus,
  failureResult,
  okResult,
} from '../src/index.ts';
import type {
  ConnectorAdapter,
  ConnectorContext,
  ConnectorRequest,
  ConnectorResult,
} from '../src/index.ts';

interface TestTransport {
  calls: string[];
}

type TestContext = ConnectorContext<TestTransport>;

function makeRequest(service: string, action: string, params: Record<string, unknown> = {}): ConnectorRequest {
  return { service, action, resource: `${service}:resource`, params };
}

/** An adapter that records each routed call on the context transport. */
function testAdapter(service: string, actions: readonly string[]): ConnectorAdapter<TestContext> {
  return {
    service,
    supports: (action) => actions.includes(action),
    async execute(request, context) {
      context.transport?.calls.push(`${service}:${request.action}`);
      return okResult({ action: request.action, tokenRef: context.tokenRef ?? null });
    },
  };
}

test('classifyStatus and vocabulary: 2xx is success, each failure class maps to its code, ten codes exist', () => {
  for (const status of [200, 201, 204, 299]) assert.equal(classifyStatus(status), null, String(status));
  assert.equal(classifyStatus(401), 'CONN_TOKEN_EXPIRED');
  assert.equal(classifyStatus(403), 'CONN_FORBIDDEN');
  assert.equal(classifyStatus(404), 'CONN_NOT_FOUND');
  assert.equal(classifyStatus(429), 'CONN_LIMIT_REACHED');
  for (const status of [500, 502, 503, 599]) assert.equal(classifyStatus(status), 'NET_ERROR', String(status));
  for (const status of [0, 100, 300, 304, 400, 409, 418, 422, 499, Number.NaN]) {
    assert.equal(classifyStatus(status), 'CONN_BAD_RESPONSE', String(status));
  }
  for (const status of [401, 403, 404, 409, 429, 500, 503, 0, Number.NaN]) {
    const code = classifyStatus(status);
    if (code !== null) assert.ok((CONNECTOR_ERROR_CODES as readonly string[]).includes(code));
  }

  assert.equal(CONNECTOR_ERROR_CODES.length, 10);
  assert.equal(new Set(CONNECTOR_ERROR_CODES).size, 10);
  assert.deepEqual([...CONNECTOR_ERROR_CODES].sort(), [
    'CONN_BAD_RESPONSE',
    'CONN_FORBIDDEN',
    'CONN_LIMIT_REACHED',
    'CONN_NOT_CONNECTED',
    'CONN_NOT_FOUND',
    'CONN_TOKEN_EXPIRED',
    'NET_ERROR',
    'NET_OFFLINE',
    'NET_TIMEOUT',
    'SSRF_BLOCKED',
  ]);
});

test('result helpers: ok and failure shapes omit unset optional fields', () => {
  const ok = okResult({ id: 1 });
  assert.deepEqual(ok, { ok: true, data: { id: 1 } });
  assert.equal('status' in ok, false);
  assert.equal('summary' in ok, false);
  assert.equal('errorCode' in ok, false);

  assert.deepEqual(okResult({ id: 2 }, { status: 201, summary: { action: 'repo.read' } }), {
    ok: true,
    data: { id: 2 },
    status: 201,
    summary: { action: 'repo.read' },
  });
  assert.deepEqual(okResult(undefined), { ok: true, data: undefined });

  assert.deepEqual(
    failureResult('CONN_LIMIT_REACHED', { status: 429, retryAfterMs: 30_000, summary: { reason: 'rate-limited' } }),
    { ok: false, errorCode: 'CONN_LIMIT_REACHED', status: 429, retryAfterMs: 30_000, summary: { reason: 'rate-limited' } },
  );
  assert.deepEqual(failureResult('CONN_NOT_FOUND'), { ok: false, errorCode: 'CONN_NOT_FOUND' });
  assert.equal('status' in failureResult('CONN_FORBIDDEN'), false);
  assert.equal('data' in failureResult('CONN_FORBIDDEN'), false);
});

test('boundedErrorText: trims, caps with a marker, and ignores non-strings', () => {
  assert.equal(boundedErrorText('  boom  '), 'boom');
  assert.equal(boundedErrorText(''), undefined);
  assert.equal(boundedErrorText('   '), undefined);
  assert.equal(boundedErrorText(42), undefined);
  assert.equal(boundedErrorText(null), undefined);
  assert.equal(boundedErrorText(new Error('boom')), undefined);

  const long = 'x'.repeat(500);
  const capped = boundedErrorText(long);
  assert.equal(capped?.length, MAX_ERROR_TEXT);
  assert.equal(capped, `${'x'.repeat(MAX_ERROR_TEXT - 3)}...`);

  assert.equal(boundedErrorText('abcdef', 4), 'a...');
  assert.equal(boundedErrorText('abcdef', 3), 'abc');
  assert.equal(boundedErrorText('abcdef', 2), 'ab');
  assert.equal(boundedErrorText('abc', 3), 'abc');
  assert.equal(boundedErrorText(long, Number.NaN)?.length, MAX_ERROR_TEXT);
});

test('registry: routes by service, checks support, and passes context through', async () => {
  const transport: TestTransport = { calls: [] };
  const registry = new ConnectorRegistry<TestContext>({
    adapters: [testAdapter('github', ['repo.read', 'pr.comment']), testAdapter('notion', ['notion.search'])],
  });

  assert.equal(registry.has('github'), true);
  assert.equal(registry.has('gmail'), false);
  assert.deepEqual(registry.list(), ['github', 'notion']);
  assert.equal(registry.supports('github', 'repo.read'), true);
  assert.equal(registry.supports('github', 'pr.merge'), false);
  assert.equal(registry.supports('gmail', 'mail.list'), false);
  assert.equal(registry.resolve('github')?.service, 'github');
  assert.equal(registry.resolve('gmail'), undefined);

  const gh = await registry.execute(makeRequest('github', 'repo.read', { repo: 'acme/web' }), {
    transport,
    tokenRef: 'vault:github',
  });
  assert.deepEqual(gh, { ok: true, data: { action: 'repo.read', tokenRef: 'vault:github' } });

  const notion = await registry.execute(makeRequest('notion', 'notion.search'), { transport });
  assert.deepEqual(notion, { ok: true, data: { action: 'notion.search', tokenRef: null } });
  assert.deepEqual(transport.calls, ['github:repo.read', 'notion:notion.search']);

  registry.register(testAdapter('gmail', ['mail.list']));
  assert.deepEqual(registry.list(), ['github', 'notion', 'gmail']);

  // A later registration for the same service replaces the earlier adapter.
  registry.register(testAdapter('github', ['repo.archived']));
  assert.equal(registry.supports('github', 'repo.read'), false);
  assert.equal(registry.supports('github', 'repo.archived'), true);
  assert.equal(registry.list().filter((service) => service === 'github').length, 1);
});

test('registry: an unsupported action fails without calling the adapter', async () => {
  const transport: TestTransport = { calls: [] };
  let executions = 0;
  const adapter: ConnectorAdapter<TestContext> = {
    service: 'github',
    supports: (action) => action === 'repo.read',
    async execute() {
      executions += 1;
      return okResult({});
    },
  };
  const registry = new ConnectorRegistry<TestContext>({ adapters: [adapter] });

  const result = await registry.execute(makeRequest('github', 'pr.merge'), { transport });
  assert.deepEqual(result, {
    ok: false,
    errorCode: 'CONN_BAD_RESPONSE',
    summary: { action: 'pr.merge', resource: 'github:resource', reason: 'unsupported-action' },
  });
  assert.equal(executions, 0);
  assert.deepEqual(transport.calls, []);
});

test('registry: a service with no adapter fails with CONN_NOT_CONNECTED', async () => {
  const registry = new ConnectorRegistry<TestContext>({ adapters: [testAdapter('github', ['repo.read'])] });
  const result = await registry.execute(makeRequest('gmail', 'mail.send'), { transport: { calls: [] } });
  assert.deepEqual(result, {
    ok: false,
    errorCode: 'CONN_NOT_CONNECTED',
    summary: { action: 'mail.send', resource: 'gmail:resource', reason: 'no-adapter' },
  });
  assert.deepEqual(await new ConnectorRegistry<TestContext>().execute(makeRequest('github', 'repo.read'), { transport: { calls: [] } }), {
    ok: false,
    errorCode: 'CONN_NOT_CONNECTED',
    summary: { action: 'repo.read', resource: 'github:resource', reason: 'no-adapter' },
  });
});

test('registry: adapter exceptions become a bounded NET_ERROR failure', async () => {
  const context: TestContext = { transport: { calls: [] } };
  const longMessage = `upstream exploded ${'x'.repeat(300)}`;
  const throwing: ConnectorAdapter<TestContext> = {
    service: 'github',
    supports: () => true,
    async execute() {
      throw new Error(longMessage);
    },
  };
  const result: ConnectorResult = await new ConnectorRegistry<TestContext>({ adapters: [throwing] }).execute(
    makeRequest('github', 'repo.read'),
    context,
  );
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, 'NET_ERROR');
  assert.equal(result.summary?.reason, 'adapter-threw');
  const message = result.summary?.message;
  assert.equal(typeof message, 'string');
  assert.ok((message as string).length <= 120);
  assert.ok((message as string).endsWith('...'));
  assert.ok(longMessage.startsWith((message as string).slice(0, -3)));
  assert.equal('stack' in (result.summary ?? {}), false);

  const nonError: ConnectorAdapter<TestContext> = {
    service: 'github',
    supports: () => true,
    async execute() {
      throw 'plain failure';
    },
  };
  const nonErrorResult = await new ConnectorRegistry<TestContext>({ adapters: [nonError] }).execute(
    makeRequest('github', 'repo.read'),
    context,
  );
  assert.deepEqual(nonErrorResult, {
    ok: false,
    errorCode: 'NET_ERROR',
    summary: { action: 'repo.read', resource: 'github:resource', reason: 'adapter-threw', message: 'plain failure' },
  });
});

test('registry: an adapter failure result is passed through unchanged', async () => {
  const upstream = failureResult('CONN_TOKEN_EXPIRED', { status: 401, summary: { reason: 'token-revoked' } });
  const adapter: ConnectorAdapter<TestContext> = {
    service: 'github',
    supports: () => true,
    async execute() {
      return upstream;
    },
  };
  const result = await new ConnectorRegistry<TestContext>({ adapters: [adapter] }).execute(
    makeRequest('github', 'repo.read'),
    { transport: { calls: [] } },
  );
  assert.equal(result, upstream);
  assert.deepEqual(result, {
    ok: false,
    errorCode: 'CONN_TOKEN_EXPIRED',
    status: 401,
    summary: { reason: 'token-revoked' },
  });
});
