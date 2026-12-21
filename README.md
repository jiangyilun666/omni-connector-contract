# omni-connector-contract

[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/jiangyilun666/omni-connector-contract/badge)](https://scorecard.dev/viewer/?uri=github.com/jiangyilun666/omni-connector-contract)


**中文说明：[README.zh-CN.md](README.zh-CN.md)**

**A small contract for AI-agent connectors — plus the approval fingerprint that stops a stale
approval from being replayed against changed parameters.**

- **Zero runtime dependencies** · TypeScript source · Apache-2.0
- **Runs natively on Node ≥ 22.18 / 24** from a checkout (built-in TypeScript type stripping) — no
  build step, no bundler, no `node_modules`
- **30 test cases** via `node --test`
- **Preview (`0.1.x`)**: early API, extracted from Omni and extended here. See
  [Honest scope & limits](#honest-scope--limits).

## Why

An agent that can act on real services needs three things to agree on:

1. **What a connector is allowed to be.** A connector should be a *dumb protocol adapter* — it
   turns one catalogued action and its parameters into a call and classifies the answer. It must
   not decide whether the action may run, and must not reach for credentials it was not handed.
2. **What a connector declares it can do.** Before a host can reason about risk, the connector has
   to publish its actions: what kind, how risky, reversible or not, and whether the action carries
   user content off the machine.
3. **Which exact payload the human approved.** Showing one payload and later executing another is
   a classic TOCTOU hole. The approval must be bound to a fingerprint of the parameters that were
   displayed, and that fingerprint must be re-checked on the execution path.

`omni-connector-contract` packages Omni's connector protocol, its closed error vocabulary and
status mapping, and its approval-snapshot fingerprint as standalone pieces. It adds a validated
manifest format around Omni's action-catalogue shape. It does **not** include a policy engine or
any network code — pair it with [`omni-trust`](https://github.com/jiangyilun666/omni-trust) for
policy, approval rules, audit, URL safety and secrets.

## What is inside

| Module | What it does |
| --- | --- |
| `src/contract.ts` | `ConnectorRequest` / `ConnectorResult` / `ConnectorContext` / `ConnectorAdapter`; ten `ConnectorErrorCode`s; `classifyStatus`; `okResult` / `failureResult` / `boundedErrorText`; manifest declaration + validation + lookup; `ConnectorRegistry` routing |
| `src/fingerprint.ts` | Dependency-free synchronous SHA-256, `canonicalJson`, `fingerprint`, `shortHash`; `approvalFingerprint` / `approvalMatches` / `assertApprovalMatches` / `ApprovalMismatchError` |
| `src/types.ts` | Shared value sets and types: action types, risk levels, reversibilities, auth schemes, base-URL classes, `ApprovalParams` |

The full normative rules are in [`SPEC.md`](SPEC.md).

## Quick start

Node 24 (or ≥ 22.18) runs the TypeScript source directly. From this repository, import
`./src/index.ts`; once published, import `omni-connector-contract`.

### Declare and validate a connector

```ts
import {
  defineConnectorManifest,
  validateConnectorManifest,
  manifestAction,
  isActionSupported,
} from 'omni-connector-contract';

const github = defineConnectorManifest({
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

validateConnectorManifest(github); // { ok: true, issues: [] }
manifestAction(github, 'pr.comment')?.riskLevel; // 'medium'
isActionSupported(github, 'pr.delete'); // false
```

`defineConnectorManifest` is a typed declaration helper returning a frozen copy; it does not
validate. `validateConnectorManifest` accepts untrusted JSON (`unknown`) and reports every problem
with a path and a code:

```ts
validateConnectorManifest({
  service: 'Acme_Inc',
  label: 'Acme',
  auth: 'bearer',
  baseUrl: 'none',
  actions: [{ id: 'files', type: 'send', riskLevel: 'low', reversibility: 'reversible', egress: false }],
});
// ok: false, issues:
//   $.service              SERVICE_INVALID        (not a lowercase slug)
//   $.baseUrl              AUTH_BASE_URL_CONFLICT (authenticated, but no base URL class)
//   $.actions[0].id        ACTION_ID_INVALID      (not domain.verb)
//   $.actions[0].egress    SEND_WITHOUT_EGRESS    (a send must egress)
```

The exact rules, and which consistency checks apply to which action types, are listed in
[`SPEC.md` §5](SPEC.md#5-connector-manifest) and enforced by the tests.

### Bind an approval to the payload the human saw

```ts
import {
  approvalFingerprint,
  approvalMatches,
  assertApprovalMatches,
  ApprovalMismatchError,
} from 'omni-connector-contract';

// Dry-run: the exact parameter payload shown to the human.
const shown = { repo: 'acme/web', number: 73, body: 'looks good' };
const snapshotHash = approvalFingerprint(shown); // store alongside the approval

// Immediately before executing, with the payload that is about to run:
assertApprovalMatches(snapshotHash, { repo: 'acme/web', number: 73, body: 'looks good' }); // ok

try {
  assertApprovalMatches(snapshotHash, { repo: 'acme/web', number: 73, body: 'looks good!' });
} catch (error) {
  if (error instanceof ApprovalMismatchError) {
    error.code; // 'APPR_SNAPSHOT_EXPIRED' — do not execute; require a fresh approval
  }
}

// Non-throwing variant:
approvalMatches(snapshotHash, { number: 73, repo: 'acme/web', body: 'looks good' }); // true (key order irrelevant)
```

A fingerprint is **not a signature**: anyone can recompute it, and it proves nothing about who
approved. It binds the *parameters* — not the action, service, resource or approver identity.
Store the hash in a place you trust, check it immediately before the side effect, and stop on
mismatch. See [`SPEC.md` §8](SPEC.md#8-approval-fingerprint-semantics-toctou).

### Route calls through a registry

```ts
import {
  ConnectorRegistry,
  classifyStatus,
  failureResult,
  okResult,
  type ConnectorAdapter,
  type ConnectorContext,
} from 'omni-connector-contract';

type MyTransport = { request(url: string): Promise<{ status: number; json(): Promise<unknown> }> };
type MyContext = ConnectorContext<MyTransport>;

const github: ConnectorAdapter<MyContext> = {
  service: 'github',
  supports: (action) => action === 'repo.read',
  async execute(request, context) {
    if (!context.transport) return failureResult('NET_OFFLINE', { summary: { reason: 'no-transport' } });
    const response = await context.transport.request(`https://api.github.com/repos/${String(request.params.repo)}`);
    const errorCode = classifyStatus(response.status);
    if (errorCode) return failureResult(errorCode, { status: response.status });
    return okResult(await response.json());
  },
};

// Host-provided, not part of this package:
declare const myTransport: MyTransport;

const registry = new ConnectorRegistry<MyContext>({ adapters: [github] });
const result = await registry.execute(
  { service: 'github', action: 'repo.read', resource: 'acme/web', params: { repo: 'acme/web' } },
  { transport: myTransport },
);
// No adapter for the service → { ok: false, errorCode: 'CONN_NOT_CONNECTED', summary: { ..., reason: 'no-adapter' } }
// Adapter does not support the action → { ok: false, errorCode: 'CONN_BAD_RESPONSE', summary: { ..., reason: 'unsupported-action' } }
```

The registry owns no policy and never simulates: an unsupported call fails, it is not guessed at.

## API

| Export | Kind | What it does |
| --- | --- | --- |
| `classifyStatus(status)` | function | HTTP status → `ConnectorErrorCode \| null` (2xx → null; 401/403/404/429; 5xx → `NET_ERROR`; else `CONN_BAD_RESPONSE`) |
| `CONNECTOR_ERROR_CODES` | constant | The ten-code error vocabulary (same codes as Omni) |
| `okResult(data, { status?, summary? })` | function | Build a success `ConnectorResult`; unset options are omitted |
| `failureResult(errorCode, { status?, retryAfterMs?, summary? })` | function | Build a failure `ConnectorResult` |
| `boundedErrorText(value, maxChars = 200)` | function | Trim and cap error text; `undefined` for non-strings / blank |
| `MAX_ERROR_TEXT` | constant | Default cap, 200 |
| `defineConnectorManifest(manifest)` | function | Typed declaration helper; returns a frozen copy; does not validate |
| `validateConnectorManifest(input)` | function | Validate untrusted input; `{ ok, issues: [{ path, code, message }] }` |
| `manifestAction(manifest, actionId)` | function | The declared action, or `undefined` |
| `isActionSupported(manifest, actionId)` | function | Boolean lookup by exact id |
| `ConnectorRegistry` | class | Register adapters; route by service and support; unsupported/missing calls fail with structured results |
| `fingerprint(value)` | function | `sha256Hex(canonicalJson(value))` |
| `canonicalJson(value)` | function | Deterministic JSON: sorted object keys, array order preserved, `undefined` object fields omitted |
| `sha256Hex(input)` / `sha256Bytes(bytes)` / `utf8Bytes(text)` / `toHex(bytes)` | functions | Dependency-free synchronous SHA-256 primitives |
| `shortHash(hex, length = 8)` | function | Display prefix only — never for security decisions |
| `approvalFingerprint(params)` | function | `fingerprint(params)` — the hash recorded for an approval snapshot |
| `approvalMatches(snapshotHash, currentParams)` | function | Exact-match check of the recomputed fingerprint |
| `assertApprovalMatches(snapshotHash, currentParams)` | function | Same check; throws `ApprovalMismatchError` on mismatch |
| `ApprovalMismatchError` | class | `Error` with `code: 'APPR_SNAPSHOT_EXPIRED'`, `snapshotHash`, `currentHash` |
| Types and vocabulary constants | types / constants | `ConnectorRequest`, `ConnectorResult`, `ConnectorContext<TTransport>`, `ConnectorAdapter<TContext>`, `AbortSignalLike`, `ConnectorErrorCode`, `ConnectorManifest`, `ConnectorActionDeclaration`, `ManifestIssue`, `ManifestIssueCode`, `ManifestValidation`, `ApprovalParams`, and the option types; `ACTION_TYPES`, `RISK_LEVELS`, `REVERSIBILITIES`, `AUTH_SCHEMES`, `BASE_URL_CLASSES` |

## Manifest validation rules (short version)

- `service` is a lowercase slug, 1–32 characters (`a-z`, `0-9`, `-`; starts with a letter);
  `label` is non-blank.
- `auth` is `bearer | token | none`; `baseUrl` is `configured-base | public | none`; an
  authenticated connector (`auth !== 'none'`) may not declare `baseUrl: 'none'`.
- `actions` is a non-empty array of objects.
- Action ids are `domain.verb` (two lowercase alphanumeric segments, one dot) and unique.
- `type`, `riskLevel` and `reversibility` must be known values; `egress` is a boolean;
  `destructive` and `labelKey`, when present, must be a boolean / non-blank string.
- `send` requires `egress: true`; a `read` cannot be destructive and must be `reversible`;
  a destructive action must be `irreversible`.

Rules are structural: passing validation does not make an action safe or auto-approvable. Unknown
extra fields are ignored. All codes and clarifications are in [`SPEC.md` §5](SPEC.md#5-connector-manifest).

## Design rules

1. **Dumb adapter, policy elsewhere.** The contract carries no allow/deny logic. A connector can
   never widen its own authority.
2. **Fail closed and explicitly.** A missing adapter is `CONN_NOT_CONNECTED`; an unsupported action
   is `CONN_BAD_RESPONSE` with `reason: 'unsupported-action'`; an adapter exception becomes a
   bounded `NET_ERROR`; nothing is silently simulated.
3. **Manifests are declarations with one structured report.** Validation returns every issue with
   a path and a code, never just the first problem and never a bare boolean.
4. **Fingerprint the payload that was shown.** Not a summary, not a label — the exact JSON
   parameters. Key order must not matter; array order and nesting must.
5. **A mismatch is a hard stop.** `assertApprovalMatches` throws `APPR_SNAPSHOT_EXPIRED`; callers
   must not execute on failure.
6. **Audit-safe by construction.** Summaries are small and documented as secret-free; adapter
   error text is capped.

## Honest scope & limits

- **Not a policy engine.** No permission checks, auto-approval rules, red lines, egress gating,
  e-stop, approvals workflow or audit log. `omni-trust` covers those.
- **No network code.** There is no HTTP client, no URL/SSRF policy and no retry logic. `transport`
  is whatever the host injects; `classifyStatus` maps a status number and nothing else.
- **No credential handling.** `tokenRef`, `baseUrl` and `readSecret` are seams the host fills in.
  Nothing here resolves, seals or stores secrets.
- **No simulated fallback.** Unlike Omni's registry, a missing adapter is an error
  (`CONN_NOT_CONNECTED`), not a simulated success. Omni's real adapter failure shapes are kept.
- **The fingerprint is not a signature or MAC.** Checksum integrity only. It can be recomputed by
  anyone. Who approved, and when, is not proven; the stored snapshot hash must be protected by the
  host. Payload coverage is exactly the parameters passed to `approvalFingerprint`.
- **Canonical JSON is for JSON-shaped values.** Class instances are not serialized through
  `toJSON`, and cyclic input overflows the stack; normalize payloads with `JSON.parse`/plain
  objects first. SHA-256's collision resistance is assumed, as with any hash-based scheme.
- **Registry summaries are only as safe as the adapter.** String exceptions are surfaced (capped
  at 120 characters) in `summary.message`; adapters must not throw or return secrets. Returned
  `ConnectorResult`s are passed through unchanged and are not redacted or re-validated.
- **The manifest format and validator are new here**, not an Omni module. Field names and value
  sets follow Omni's `ActionDef`, but Omni's policy kernel may impose additional constraints and
  this validator is not a substitute for it.
- **Packaging:** `exports` points at TypeScript source. Node's built-in type stripping refuses
  `.ts` files under `node_modules` (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`), so a plain
  `npm install` followed by a bare `import` on Node will not work until a built artifact is
  published. For now consume it from a checkout/vendored path, or bundle/transpile it yourself.
- **Unaudited preview (`0.1.x`).** No third-party security audit. See [`SECURITY.md`](SECURITY.md).
- **Not affiliated with The Omni Group.** "Omni" is used independently; no trademark claim is made.

## Tests

```bash
node --test
```

30 test cases, zero dependencies, no network:

- `test/manifest.test.ts` — valid manifests; frozen `defineConnectorManifest`; every invalid class
  (root/service/label/auth/baseUrl/actions shape; duplicate ids; id format; unknown type, risk,
  reversibility; field types; `send` + egress; read/destructive rules; destructive/irreversible;
  auth/baseUrl consistency); lookup helpers.
- `test/contract.test.ts` — `classifyStatus` for 2xx/401/403/404/429/5xx/other; the ten-code
  vocabulary; result helpers; `boundedErrorText`; registry routing and context pass-through;
  unsupported action without adapter execution; missing adapter; adapter exceptions (Error and
  non-Error) bounded to `NET_ERROR`; failure results passed through unchanged.
- `test/fingerprint.test.ts` — canonical JSON; key-order stability; changes on any parameter
  change; array-order sensitivity; SHA-256 known vectors (including the 56-byte message) and
  agreement with `node:crypto` across padding boundaries and Unicode; `approvalMatches` and
  `assertApprovalMatches` for equal, mutated, extended, removed, nested and array-reordered
  payloads; the structured `APPR_SNAPSHOT_EXPIRED` error; a TOCTOU replay scenario.

## Origin & license

Extracted from **[Omni](https://github.com/jiangyilun666/omni)** — a self-hosted desktop fleet of
digital employees (Apache-2.0). In Omni the same adapter protocol drives real connectors
(GitHub, Gitea, Notion, and QQ through OneBot), and the same SHA-256/canonical-JSON fingerprint
binds every approval snapshot to its dry-run parameters.

What came from where:

- **From Omni, same semantics:** connector protocol types, error vocabulary, `classifyStatus`,
  SHA-256 / canonical JSON / `fingerprint`, and the approval-snapshot fingerprint binding
  (`snapshot.hash = fingerprint(step.input)`, mismatch → `APPR_SNAPSHOT_EXPIRED`).
- **New in this package:** the connector action manifest and its validation rules, result
  helpers, approval helper functions and error class, the registry's no-adapter/unsupported
  failure mapping, and the standalone `ConnectorContext` (generic, optional transport,
  structural `AbortSignalLike`).

Sibling projects: **[omni-trust](https://github.com/jiangyilun666/omni-trust)** — the
policy/approval/audit/SSRF/vault kernel; **[omni-model-sign](https://github.com/jiangyilun666/omni-model-sign)**
— provenance signatures for local model files. Related demo: **[omni-evidence-demo](https://github.com/jiangyilun666/omni-evidence-demo)** — an end-to-end evidence-chain demo of the sibling projects (omni-guard, omni-receipt, agent-supply); it does not depend on this package.

Apache-2.0. Copyright 2026 Omni contributors.