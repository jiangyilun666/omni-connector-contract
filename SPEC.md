# omni-connector-contract — specification (v0.1)

This document is normative for `omni-connector-contract` 0.1.x. "MUST"/"MUST NOT" describe
the behavior the tests check. Provenance is stated in [§1](#1-scope-and-provenance).

## 1. Scope and provenance

The package defines four things:

1. a **connector protocol**: request / result / context / adapter types, a closed error-code
   vocabulary, `classifyStatus`, and small result helpers (`src/contract.ts`);
2. a **connector action manifest**: a declarative list of the actions a service offers, plus a
   validator with structured issues (`src/contract.ts`);
3. a **registry** that routes a request to one adapter and refuses unsupported calls
   (`src/contract.ts`);
4. **canonical JSON, SHA-256 and approval-fingerprint** helpers that bind an approval to the
   exact parameter payload shown to the approver (`src/fingerprint.ts`).

Provenance, precisely:

| Part | Relation to Omni |
| --- | --- |
| `ConnectorRequest`, `ConnectorResult`, error codes, adapter shape, `classifyStatus` | Same semantics as `src/core/connectors/types.ts`. `ConnectorRequest.service` and `ConnectorAdapter.service` are open strings instead of Omni's fixed `ConnectorService` union; `ConnectorContext` is generic over the transport type, makes `transport` optional and types `signal` structurally, because this package ships no transport. |
| SHA-256, `toHex`, `utf8Bytes`, `canonicalJson`, `fingerprint`, `shortHash` | Same algorithm and output as Omni's `src/core/lib/hash.ts`; fingerprints computed here match Omni's. |
| Approval fingerprint binding | Mirrors Omni's approval snapshot: `snapshot.hash = fingerprint(step.input)` with `dryRunParams = step.input`, checked against `fingerprint(step.input)`; mismatch is `APPR_SNAPSHOT_EXPIRED` (`src/core/store/store.ts`, spec §8.3). |
| Connector manifest, `validateConnectorManifest`, `manifestAction`, `isActionSupported`, result helpers, `boundedErrorText`, approval helper functions | New to this package. Field names and value sets follow Omni's `ActionDef` and its action catalogue. |

The package is **not** a policy engine, transport, credential store or approval workflow.

## 2. Connector protocol

`ConnectorRequest`:

| Field | Type | Meaning |
| --- | --- | --- |
| `service` | string | Service identifier, e.g. `github`; equals the adapter's `service`. |
| `action` | string | Catalogued action id, e.g. `pr.review`. |
| `resource` | string | Human-meaningful target, e.g. `acme/web#73`. |
| `params` | `Record<string, unknown>` | The action's parameter payload. |

`ConnectorResult`:

| Field | Type | Meaning |
| --- | --- | --- |
| `ok` | boolean | Whether the call succeeded. |
| `status` | number? | Upstream HTTP status, when there was one. |
| `data` | unknown? | Structured payload stored as the step output. |
| `errorCode` | `ConnectorErrorCode`? | Present on failure. |
| `retryAfterMs` | number? | Server-requested wait before retrying. |
| `summary` | `Record<string, unknown>`? | Audit-safe summary. MUST NOT contain tokens or full request bodies. |

`ConnectorContext<TTransport = unknown>`:

| Field | Type | Meaning |
| --- | --- | --- |
| `tokenRef` | string? | Vault reference, resolved through the injected resolver. |
| `baseUrl` | string? | Self-hosted base address (a configured base; may be intranet). |
| `transport` | `TTransport`? | Host transport, opaque to this package. |
| `readSecret` | `(ref: string) => Promise<string \| null>`? | Resolves a vault reference for the duration of a call. |
| `signal` | `AbortSignalLike`? | `{ readonly aborted: boolean }`; a real `AbortSignal` satisfies it. |

`ConnectorAdapter<TContext = ConnectorContext>` has `service: string`, `supports(action): boolean`
and `execute(request, context): Promise<ConnectorResult>`. An adapter is a dumb protocol adapter:
it does not decide whether an action may run, and it never touches a credential it was not handed.

## 3. Error vocabulary and status classification

The closed vocabulary has exactly ten codes:

| Code | Typical cause |
| --- | --- |
| `CONN_NOT_CONNECTED` | service not connected, or no adapter registered for it |
| `CONN_TOKEN_EXPIRED` | 401: credential missing, revoked or expired |
| `CONN_LIMIT_REACHED` | 429: rate limited |
| `CONN_FORBIDDEN` | 403: authenticated but not allowed |
| `CONN_NOT_FOUND` | 404: resource does not exist |
| `CONN_BAD_RESPONSE` | any other non-2xx answer; unparsable or unsupported response |
| `NET_OFFLINE`, `NET_TIMEOUT`, `NET_ERROR` | transport failure (5xx maps to `NET_ERROR`) |
| `SSRF_BLOCKED` | URL refused by the host's URL policy |

`classifyStatus(status)` is total and deterministic:

| Input `status` | Result |
| --- | --- |
| `200 <= status < 300` | `null` (success) |
| `401` | `CONN_TOKEN_EXPIRED` |
| `403` | `CONN_FORBIDDEN` |
| `404` | `CONN_NOT_FOUND` |
| `429` | `CONN_LIMIT_REACHED` |
| `status >= 500` | `NET_ERROR` |
| anything else (including 3xx, 4xx others, non-finite values) | `CONN_BAD_RESPONSE` |

The mapping uses the status code only. Header-dependent reclassification is the adapter's job:
Omni's GitHub adapter, for example, maps a 403 with rate-limit headers to `CONN_LIMIT_REACHED`
rather than `CONN_FORBIDDEN`.

## 4. Result helpers

- `okResult(data, { status?, summary? })` returns `{ ok: true, data }` plus `status` and `summary`
  only when provided. Keys for omitted options are absent, not set to `undefined`.
- `failureResult(errorCode, { status?, retryAfterMs?, summary? })` returns
  `{ ok: false, errorCode }` plus the provided optional fields, with the same absence rule.
- `boundedErrorText(value, maxChars = 200)`:
  - returns `undefined` when `value` is not a string or is blank after trimming;
  - otherwise trims `value`;
  - if the trimmed length is at most the cap, returns it unchanged;
  - if it is longer, returns `trimmed.slice(0, cap - 3) + '...'` when `cap > 3`, else
    `trimmed.slice(0, cap)`;
  - `cap` is `Math.max(1, Math.floor(maxChars))`; a non-finite `maxChars` falls back to 200.

## 5. Connector manifest

`ConnectorManifest`: `service` (string), `label` (string), `auth` (`bearer | token | none`),
`baseUrl` (`configured-base | public | none`), `actions` (array of action declarations, at least
one). An action declaration has `id`, `type` (`read | write | execute | send`), `riskLevel`
(`low | medium | high`), `reversibility` (`reversible | compensable | irreversible`), `egress`
(boolean), and optional `destructive` (boolean) and `labelKey` (string). These names and value
sets follow Omni's `ActionDef`; `service` lives on the manifest rather than on each action.

`defineConnectorManifest(manifest)` returns a frozen copy: the manifest object, the `actions`
array and each action object are frozen, and later mutation of the caller's arrays does not
change the result. It performs **no validation**.

`validateConnectorManifest(input: unknown)` returns `{ ok: boolean, issues: ManifestIssue[] }`
where each issue is `{ path, code, message }`. `path` is JSONPath-like: `$` is the whole manifest,
fields are `$.service`, actions are `$.actions[i]`, action fields are `$.actions[i].id`, etc.

Validation is exhaustive in one pass:

- If the root is not a plain object (arrays are not plain objects), report only
  `MANIFEST_NOT_OBJECT` and stop.
- Report every top-level violation, then validate `actions`.
- If `actions` is not an array, report `ACTIONS_NOT_ARRAY` and stop (no per-action issues).
- Otherwise check every action, even when earlier actions or earlier fields were invalid.

| Code | Rule |
| --- | --- |
| `SERVICE_INVALID` | `service` is not a string matching `^[a-z][a-z0-9-]{0,31}$` |
| `LABEL_INVALID` | `label` is not a string containing non-whitespace |
| `AUTH_INVALID` | `auth` is not `bearer`, `token` or `none` |
| `BASE_URL_INVALID` | `baseUrl` is not `configured-base`, `public` or `none` |
| `AUTH_BASE_URL_CONFLICT` | `auth` and `baseUrl` are valid, `auth !== 'none'` and `baseUrl === 'none'` |
| `ACTIONS_NOT_ARRAY` | `actions` is not an array |
| `ACTIONS_EMPTY` | `actions` is an empty array |
| `ACTION_NOT_OBJECT` | an action is not a plain object (reported at `$.actions[i]`) |
| `ACTION_ID_INVALID` | `id` is not a string matching `^[a-z][a-z0-9]*\.[a-z][a-z0-9]*$` (exactly one dot: `domain.verb`) |
| `ACTION_ID_DUPLICATE` | a valid id was already declared by an earlier valid action |
| `ACTION_TYPE_INVALID` | `type` is not one of the four action types |
| `RISK_LEVEL_INVALID` | `riskLevel` is not `low`, `medium` or `high` |
| `REVERSIBILITY_INVALID` | `reversibility` is not one of the three values |
| `EGRESS_INVALID` | `egress` is not a boolean |
| `DESTRUCTIVE_INVALID` | `destructive` is present and not a boolean |
| `LABEL_KEY_INVALID` | `labelKey` is present and not a string containing non-whitespace |
| `SEND_WITHOUT_EGRESS` | `type === 'send'` and `egress === false` |
| `READ_CANNOT_BE_DESTRUCTIVE` | `type === 'read'` and `destructive === true` |
| `READ_MUST_BE_REVERSIBLE` | `type === 'read'`, `reversibility` is valid, and it is not `reversible` |
| `DESTRUCTIVE_MUST_BE_IRREVERSIBLE` | `destructive === true`, `reversibility` is valid, and it is not `irreversible` |

Clarifications:

- A missing `egress` on a `send` action is reported as `EGRESS_INVALID` only; `SEND_WITHOUT_EGRESS`
  is specifically for `egress: false`.
- Duplicate detection tracks only valid ids. Unknown extra fields are ignored.
- These are structural rules for declarations, not auto-approval eligibility rules. Omni's policy
  kernel applies further constraints (for example, it never auto-approves `send`, high-risk,
  irreversible or egress actions); this validator does not make any action safe or auto-approvable.
- `manifestAction(manifest, actionId)` returns the matching declaration or `undefined`;
  `isActionSupported(manifest, actionId)` returns a boolean. Both use exact string matching and
  do not validate the manifest.

## 6. Registry

`new ConnectorRegistry({ adapters? })` registers the given adapters. `register(adapter)` adds or
replaces the adapter for `adapter.service` (replacing keeps the original position in `list()`).
`has`, `resolve` (returns `undefined` when absent), `list` (registration order) and
`supports(service, action)` are lookups. There is no implicit or simulated adapter.

`execute(request, context)` routes in this order:

1. No adapter for `request.service` → return
   `{ ok: false, errorCode: 'CONN_NOT_CONNECTED', summary: { action, resource, reason: 'no-adapter' } }`.
   The adapter is not called.
2. `adapter.supports(request.action)` is false → return
   `{ ok: false, errorCode: 'CONN_BAD_RESPONSE', summary: { action, resource, reason: 'unsupported-action' } }`.
   The adapter is not called. (This is the failure Omni's real adapters return for an unsupported
   action.)
3. Otherwise call `adapter.execute(request, context)` and return its result unchanged.
4. If the adapter throws, return `{ ok: false, errorCode: 'NET_ERROR', summary: { action, resource,
   reason: 'adapter-threw', message? } }`, where `message` is
   `boundedErrorText(error instanceof Error ? error.message : error, 120)` and is omitted when
   that is `undefined`. Stacks are never included.

The registry never decides policy. Connection, egress, permission and approval checks belong
upstream. Adapters must not put secrets in thrown-error messages, because string throw values can
reach `summary.message` (bounded to 120 characters).

## 7. Canonical JSON, SHA-256 and fingerprints

- UTF-8 is the byte encoding for hashing strings. SHA-256 output is 64 lowercase hex characters.
- `canonicalJson(value)`:
  - `null` and non-object primitives → `JSON.stringify(value)`, or the literal `null` when
    `JSON.stringify` returns `undefined` (i.e. `undefined`);
  - arrays → `[` + elements mapped through `canonicalJson`, joined by `,`, + `]` (order preserved;
    an element that is `undefined` becomes `null`);
  - plain objects → own enumerable string keys sorted ascending by JavaScript string comparison
    (UTF-16 code units), keys whose value is `undefined` omitted, each serialized as
    `JSON.stringify(key) + ':' + canonicalJson(value)`, joined by `,`.
- `fingerprint(value) = sha256Hex(canonicalJson(value))`.

Limits: canonical JSON is defined for JSON-shaped values (plain objects, arrays, primitives).
It is not a general serializer: class instances are treated as plain objects (their `toJSON` is
not consulted), and cyclic input overflows the stack. Normalize payloads to JSON first. SHA-256 is
not a keyed function: a fingerprint is not a MAC or signature.

## 8. Approval fingerprint semantics (TOCTOU)

In Omni, raising an approval stores a snapshot whose `hash` is `fingerprint(step.input)` and whose
`dryRunParams` is the same `step.input`. The snapshot's integer `version` is stored separately and
is not part of the hash. When the approval is given, Omni recomputes `fingerprint(step.input)` and,
if it differs from `snapshot.hash`, refuses with `APPR_SNAPSHOT_EXPIRED`, marks the snapshot
expired and leaves the approval pending for a fresh preview. Omni's specification (§8.3) also
requires parameters, permissions and resource state to be re-validated immediately before
execution.

This package exposes the payload check directly:

- `approvalFingerprint(params)` = `fingerprint(params)` — hash of the payload shown to the human.
- `approvalMatches(snapshotHash, currentParams)` — `true` only when the exact lowercase hex
  fingerprint of `currentParams` equals `snapshotHash`.
- `assertApprovalMatches(snapshotHash, currentParams)` — returns `undefined` when they match;
  otherwise throws `ApprovalMismatchError`, an `Error` with `name = 'ApprovalMismatchError'`,
  `code = 'APPR_SNAPSHOT_EXPIRED'`, `snapshotHash` (the recorded value) and `currentHash` (the
  fingerprint of `currentParams`).

What the binding covers and does not cover:

- It covers **exactly the parameter payload passed in** — nested objects and arrays included.
  Key order is irrelevant; array order and array contents are significant.
- It does **not** cover `action`, `service`, `resource`, the approver's identity, time, the
  snapshot `version`, or policy rules. Omni binds the step payload only. An integrator that needs
  those values bound MUST include them in a payload (for example hash a wrapper object containing
  them), or bind them separately.
- A fingerprint proves neither who approved nor when. Anyone can recompute it. The integrity of
  the stored `snapshotHash` (and of the approval record) is the host's responsibility; this
  package does not persist or protect it.

TOCTOU usage (the check must happen on the execution path):

1. Show the human the payload `P`; store `snapshotHash = approvalFingerprint(P)` with the approval.
2. After approval and immediately before executing, call `assertApprovalMatches(snapshotHash, P')`
   where `P'` is the payload about to be executed (or use `approvalMatches` and branch yourself).
3. On mismatch, do not execute: mark the snapshot expired, require a fresh preview and approval.
   On success, execute `P'` (which equals `P` under the collision resistance of SHA-256).

The check cannot stop a mutation that happens after it runs, or a compromised host that calls
execution without the check. Callers MUST verify immediately before the side effect and MUST treat
a mismatch as a hard stop.

## 9. Runtime and packaging

Zero runtime dependencies. Source is TypeScript executed natively by Node ≥ 22.18 / Node 24
(type stripping; relative imports use `.ts` extensions; no enums or namespaces). The package
`exports` map points at `./src/index.ts`.

Node's built-in type stripping refuses to load `.ts` files located under `node_modules`
(`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`). Until a built/transpiled artifact is published,
consume the package from a checkout or vendored path, or bundle/transpile it with your own tooling.
Installing it from npm and importing it directly with plain Node will not work on its own.

## 10. Non-goals

Policy decisions and verdicts, auto-approval rules, red lines, egress checks; an HTTP transport,
URL policy or SSRF enforcement; credential storage, OAuth flows or token refresh; approval
workflows, deadlines, batch approval or UI; idempotency keys; persistence, audit logs or audit
chains; a built-in action catalogue or simulated connectors; sandboxing adapters; proving who
approved anything.
