/**
 * Connector protocol and action-manifest rules.
 *
 * The protocol half is extracted from Omni's connector seam
 * (`src/core/connectors/types.ts`): a connector is a deliberately dumb protocol
 * adapter. It turns one catalogued action plus its parameters into a call and
 * classifies the answer. It does not decide whether the action may run (a policy
 * kernel owns that), and it never touches a credential it was not handed.
 *
 * The manifest helpers are new to this package, not an Omni module: they package
 * the shape of Omni's action catalogue (`ActionDef` in `src/core/policy/risk.ts`)
 * as a declaration a connector author can publish and a host can validate.
 */
import type { ActionType, AuthScheme, BaseUrlClass, Reversibility, RiskLevel } from './types.ts';
import { ACTION_TYPES, AUTH_SCHEMES, BASE_URL_CLASSES, REVERSIBILITIES, RISK_LEVELS } from './types.ts';

/* ------------------------------------------------------------------ errors */

/**
 * Connector error vocabulary (same codes as Omni's `ConnectorErrorCode`).
 * - `CONN_NOT_CONNECTED`: the service has no usable connection, or no adapter is registered;
 * - `CONN_TOKEN_EXPIRED`: 401 — the credential is missing, revoked or expired;
 * - `CONN_LIMIT_REACHED`: 429 — rate limited; see `retryAfterMs`;
 * - `CONN_FORBIDDEN`: 403 — authenticated but not allowed;
 * - `CONN_NOT_FOUND`: 404 — the resource does not exist;
 * - `CONN_BAD_RESPONSE`: any other non-2xx answer, or an unparsable/unsupported response;
 * - `NET_OFFLINE`, `NET_TIMEOUT`, `NET_ERROR`: transport failures;
 * - `SSRF_BLOCKED`: the URL was refused by the host's URL policy.
 */
export const CONNECTOR_ERROR_CODES = [
  'CONN_NOT_CONNECTED',
  'CONN_TOKEN_EXPIRED',
  'CONN_LIMIT_REACHED',
  'CONN_FORBIDDEN',
  'CONN_NOT_FOUND',
  'CONN_BAD_RESPONSE',
  'NET_OFFLINE',
  'NET_TIMEOUT',
  'NET_ERROR',
  'SSRF_BLOCKED',
] as const;

export type ConnectorErrorCode = (typeof CONNECTOR_ERROR_CODES)[number];

/* ---------------------------------------------------------------- protocol */

/** One call a host asks a connector adapter to perform. */
export interface ConnectorRequest {
  /** Service identifier, e.g. `github`. Matches the adapter's `service`. */
  service: string;
  /** Catalogued action id, e.g. `pr.review`. */
  action: string;
  /** Human-meaningful target, e.g. `acme/web` or `acme/web#73`. */
  resource: string;
  params: Record<string, unknown>;
}

export interface ConnectorResult {
  ok: boolean;
  status?: number;
  /** Structured payload the executor stores as the step output. */
  data?: unknown;
  errorCode?: ConnectorErrorCode;
  /** Retry-After surfaced so the UI can say "try again in N seconds". */
  retryAfterMs?: number;
  /** Audit-safe summary: never contains tokens or full request bodies. */
  summary?: Record<string, unknown>;
}

/**
 * Minimal structural stand-in for `AbortSignal`, so this package does not depend
 * on DOM or Node type packages. A real `AbortSignal` satisfies it.
 */
export interface AbortSignalLike {
  readonly aborted: boolean;
}

/**
 * Everything an adapter needs beyond the request. `transport` is whatever the
 * host uses to make calls (opaque to this package); in Omni it is an
 * `HttpTransport`. Unlike Omni's `ConnectorContext`, `transport` is optional and
 * typed as a generic parameter, because no transport ships here.
 */
export interface ConnectorContext<TTransport = unknown> {
  /** Vault reference; adapters resolve it through the injected resolver. */
  tokenRef?: string;
  /** Self-hosted base address (a configured base; may be an intranet URL). */
  baseUrl?: string;
  transport?: TTransport;
  /** Resolves a vault reference to a plaintext token for the duration of a call. */
  readSecret?: (ref: string) => Promise<string | null>;
  signal?: AbortSignalLike;
}

/** A protocol adapter for one service. Use `ConnectorContext` or a host-defined context type. */
export interface ConnectorAdapter<TContext = ConnectorContext> {
  readonly service: string;
  /** Actions this adapter can genuinely perform (a subset of the catalogue). */
  supports(action: string): boolean;
  execute(request: ConnectorRequest, context: TContext): Promise<ConnectorResult>;
}

/**
 * Maps an HTTP status to the connector error vocabulary (Omni §8.4):
 * 2xx → null (success); 401 → token expired; 403 → forbidden; 404 → not found;
 * 429 → limit reached; 5xx → `NET_ERROR`; everything else → bad response.
 *
 * Header-dependent reclassification (e.g. a 403 that is really a rate limit) is
 * the adapter's job — Omni's GitHub adapter does exactly that.
 */
export function classifyStatus(status: number): ConnectorErrorCode | null {
  if (status >= 200 && status < 300) return null;
  if (status === 401) return 'CONN_TOKEN_EXPIRED';
  if (status === 403) return 'CONN_FORBIDDEN';
  if (status === 404) return 'CONN_NOT_FOUND';
  if (status === 429) return 'CONN_LIMIT_REACHED';
  if (status >= 500) return 'NET_ERROR';
  return 'CONN_BAD_RESPONSE';
}

/* ----------------------------------------------------------- result helpers */

/** Default cap for error text kept in an audit-safe summary (matches Omni). */
export const MAX_ERROR_TEXT = 200;

/**
 * Trim an error message and cap it at `maxChars`, using a trailing `...` marker
 * when truncation happens. Returns `undefined` for non-strings and blank text.
 */
export function boundedErrorText(value: unknown, maxChars: number = MAX_ERROR_TEXT): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const cap = Number.isFinite(maxChars) ? Math.max(1, Math.floor(maxChars)) : MAX_ERROR_TEXT;
  if (trimmed.length <= cap) return trimmed;
  if (cap <= 3) return trimmed.slice(0, cap);
  return `${trimmed.slice(0, cap - 3)}...`;
}

export interface OkResultOptions {
  status?: number;
  summary?: Record<string, unknown>;
}

/** Build a successful `ConnectorResult`. Omitted options are left out, not set to `undefined`. */
export function okResult(data: unknown, options: OkResultOptions = {}): ConnectorResult {
  return {
    ok: true,
    data,
    ...(options.status !== undefined ? { status: options.status } : {}),
    ...(options.summary !== undefined ? { summary: options.summary } : {}),
  };
}

export interface FailureResultOptions {
  status?: number;
  retryAfterMs?: number;
  summary?: Record<string, unknown>;
}

/** Build a failed `ConnectorResult` carrying one error code. */
export function failureResult(errorCode: ConnectorErrorCode, options: FailureResultOptions = {}): ConnectorResult {
  return {
    ok: false,
    errorCode,
    ...(options.status !== undefined ? { status: options.status } : {}),
    ...(options.retryAfterMs !== undefined ? { retryAfterMs: options.retryAfterMs } : {}),
    ...(options.summary !== undefined ? { summary: options.summary } : {}),
  };
}

/* ---------------------------------------------------------------- manifest */

/**
 * One action a connector declares. Field names and value sets follow Omni's
 * `ActionDef`; the owning `service` lives on the manifest instead of each action.
 */
export interface ConnectorActionDeclaration {
  /** `domain.verb`: two lowercase alphanumeric segments joined by one dot. */
  readonly id: string;
  readonly type: ActionType;
  readonly riskLevel: RiskLevel;
  readonly reversibility: Reversibility;
  /** True for anything that carries user content or an artifact off the machine. */
  readonly egress: boolean;
  /** Destructive even locally; always needs the "cannot be undone" treatment. */
  readonly destructive?: boolean;
  /** Translation key for the action's label, e.g. `action.prReview`. */
  readonly labelKey?: string;
}

/** A service's connector declaration: how it authenticates and which actions it performs. */
export interface ConnectorManifest {
  /** Lowercase slug, 1–32 chars: letter, then letters/digits/hyphens. E.g. `github`. */
  readonly service: string;
  /** Human-readable connector name, never blank. */
  readonly label: string;
  readonly auth: AuthScheme;
  readonly baseUrl: BaseUrlClass;
  /** At least one action; ids must be unique within the manifest. */
  readonly actions: readonly ConnectorActionDeclaration[];
}

export type ManifestIssueCode =
  | 'MANIFEST_NOT_OBJECT'
  | 'SERVICE_INVALID'
  | 'LABEL_INVALID'
  | 'AUTH_INVALID'
  | 'BASE_URL_INVALID'
  | 'AUTH_BASE_URL_CONFLICT'
  | 'ACTIONS_NOT_ARRAY'
  | 'ACTIONS_EMPTY'
  | 'ACTION_NOT_OBJECT'
  | 'ACTION_ID_INVALID'
  | 'ACTION_ID_DUPLICATE'
  | 'ACTION_TYPE_INVALID'
  | 'RISK_LEVEL_INVALID'
  | 'REVERSIBILITY_INVALID'
  | 'EGRESS_INVALID'
  | 'DESTRUCTIVE_INVALID'
  | 'LABEL_KEY_INVALID'
  | 'SEND_WITHOUT_EGRESS'
  | 'READ_CANNOT_BE_DESTRUCTIVE'
  | 'READ_MUST_BE_REVERSIBLE'
  | 'DESTRUCTIVE_MUST_BE_IRREVERSIBLE';

export interface ManifestIssue {
  /** JSONPath-like location, e.g. `$.actions[2].id`; `$` is the whole manifest. */
  path: string;
  code: ManifestIssueCode;
  message: string;
}

export interface ManifestValidation {
  ok: boolean;
  issues: ManifestIssue[];
}

const SERVICE_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const ACTION_ID_PATTERN = /^[a-z][a-z0-9]*\.[a-z][a-z0-9]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

/**
 * Declare a manifest with type inference. Returns a frozen deep copy, so later
 * mutation of the input cannot silently change an already-declared manifest.
 * This does not validate: call `validateConnectorManifest` on untrusted data.
 */
export function defineConnectorManifest(manifest: ConnectorManifest): ConnectorManifest {
  return Object.freeze({
    ...manifest,
    actions: Object.freeze(manifest.actions.map((action) => Object.freeze({ ...action }))),
  });
}

/**
 * Validate an untrusted manifest and report every problem found in one pass.
 * Rules (normative list in SPEC.md §5):
 *  - service slug, non-blank label, known auth / baseUrl, and auth ≠ none requires a baseUrl class;
 *  - actions is a non-empty array of objects;
 *  - action ids match `domain.verb` and are unique;
 *  - type / riskLevel / reversibility are known values; egress is boolean;
 *  - destructive and labelKey, when present, have valid types;
 *  - send requires `egress: true`; a read cannot be destructive and must be reversible;
 *  - a destructive action must be irreversible.
 */
export function validateConnectorManifest(input: unknown): ManifestValidation {
  const issues: ManifestIssue[] = [];
  const report = (path: string, code: ManifestIssueCode, message: string): void => {
    issues.push({ path, code, message });
  };

  if (!isRecord(input)) {
    report('$', 'MANIFEST_NOT_OBJECT', 'The manifest must be a JSON object.');
    return { ok: false, issues };
  }

  if (typeof input.service !== 'string' || !SERVICE_ID_PATTERN.test(input.service)) {
    report('$.service', 'SERVICE_INVALID', 'service must be a lowercase slug: a letter followed by up to 31 letters, digits or hyphens.');
  }
  if (typeof input.label !== 'string' || input.label.trim() === '') {
    report('$.label', 'LABEL_INVALID', 'label must be a non-empty string.');
  }
  const authValid = isOneOf(AUTH_SCHEMES, input.auth);
  if (!authValid) report('$.auth', 'AUTH_INVALID', `auth must be one of: ${AUTH_SCHEMES.join(', ')}.`);
  const baseUrlValid = isOneOf(BASE_URL_CLASSES, input.baseUrl);
  if (!baseUrlValid) report('$.baseUrl', 'BASE_URL_INVALID', `baseUrl must be one of: ${BASE_URL_CLASSES.join(', ')}.`);
  if (authValid && baseUrlValid && input.auth !== 'none' && input.baseUrl === 'none') {
    report('$.baseUrl', 'AUTH_BASE_URL_CONFLICT', 'an authenticated connector (auth is not "none") must declare a baseUrl class other than "none".');
  }

  const actions = input.actions;
  if (!Array.isArray(actions)) {
    report('$.actions', 'ACTIONS_NOT_ARRAY', 'actions must be an array.');
    return { ok: issues.length === 0, issues };
  }
  if (actions.length === 0) report('$.actions', 'ACTIONS_EMPTY', 'actions must declare at least one action.');

  const seenIds = new Set<string>();
  actions.forEach((raw, index) => {
    const path = `$.actions[${index}]`;
    if (!isRecord(raw)) {
      report(path, 'ACTION_NOT_OBJECT', 'Each action must be a JSON object.');
      return;
    }

    const rawId = raw.id;
    if (typeof rawId !== 'string' || !ACTION_ID_PATTERN.test(rawId)) {
      report(`${path}.id`, 'ACTION_ID_INVALID', 'id must have the form domain.verb: two lowercase alphanumeric segments joined by one dot (e.g. pr.review).');
    } else if (seenIds.has(rawId)) {
      report(`${path}.id`, 'ACTION_ID_DUPLICATE', `Duplicate action id "${rawId}".`);
    } else {
      seenIds.add(rawId);
    }

    const typeValid = isOneOf(ACTION_TYPES, raw.type);
    if (!typeValid) report(`${path}.type`, 'ACTION_TYPE_INVALID', `type must be one of: ${ACTION_TYPES.join(', ')}.`);
    const reversibilityValid = isOneOf(REVERSIBILITIES, raw.reversibility);
    if (!reversibilityValid) {
      report(`${path}.reversibility`, 'REVERSIBILITY_INVALID', `reversibility must be one of: ${REVERSIBILITIES.join(', ')}.`);
    }
    if (!isOneOf(RISK_LEVELS, raw.riskLevel)) {
      report(`${path}.riskLevel`, 'RISK_LEVEL_INVALID', `riskLevel must be one of: ${RISK_LEVELS.join(', ')}.`);
    }

    if (typeof raw.egress !== 'boolean') {
      report(`${path}.egress`, 'EGRESS_INVALID', 'egress must be a boolean.');
    } else if (raw.type === 'send' && raw.egress === false) {
      report(`${path}.egress`, 'SEND_WITHOUT_EGRESS', 'an action of type "send" must set egress: true.');
    }
    if (raw.destructive !== undefined && typeof raw.destructive !== 'boolean') {
      report(`${path}.destructive`, 'DESTRUCTIVE_INVALID', 'destructive, when present, must be a boolean.');
    }
    if (raw.labelKey !== undefined && (typeof raw.labelKey !== 'string' || raw.labelKey.trim() === '')) {
      report(`${path}.labelKey`, 'LABEL_KEY_INVALID', 'labelKey, when present, must be a non-empty string.');
    }

    if (raw.type === 'read' && raw.destructive === true) {
      report(`${path}.destructive`, 'READ_CANNOT_BE_DESTRUCTIVE', 'a "read" action cannot be destructive.');
    }
    if (raw.type === 'read' && reversibilityValid && raw.reversibility !== 'reversible') {
      report(`${path}.reversibility`, 'READ_MUST_BE_REVERSIBLE', 'a "read" action must have reversibility "reversible".');
    }
    if (raw.destructive === true && reversibilityValid && raw.reversibility !== 'irreversible') {
      report(`${path}.reversibility`, 'DESTRUCTIVE_MUST_BE_IRREVERSIBLE', 'a destructive action must have reversibility "irreversible".');
    }
  });

  return { ok: issues.length === 0, issues };
}

/** The declared action with this id, or `undefined`. Does not validate the manifest. */
export function manifestAction(manifest: ConnectorManifest, actionId: string): ConnectorActionDeclaration | undefined {
  return manifest.actions.find((action) => action.id === actionId);
}

/** True when the manifest declares `actionId`. Does not validate the manifest. */
export function isActionSupported(manifest: ConnectorManifest, actionId: string): boolean {
  return manifestAction(manifest, actionId) !== undefined;
}

/* ---------------------------------------------------------------- registry */

export interface ConnectorRegistryOptions<TContext = ConnectorContext> {
  adapters?: readonly ConnectorAdapter<TContext>[];
}

/**
 * Routes a request to the adapter registered for its service, but only when the
 * adapter says it supports the action. The registry never decides policy: a
 * "connected + egress on + approved" check still belongs upstream.
 *
 * Unlike Omni's registry there is no simulated fallback. A service with no
 * adapter fails with `CONN_NOT_CONNECTED`; an action the adapter does not
 * support fails with `CONN_BAD_RESPONSE` and `summary.reason = "unsupported-action"`
 * (the same failure Omni's real adapters return for unsupported actions).
 */
export class ConnectorRegistry<TContext = ConnectorContext> {
  private readonly adapters: Map<string, ConnectorAdapter<TContext>>;

  constructor(options: ConnectorRegistryOptions<TContext> = {}) {
    this.adapters = new Map();
    for (const adapter of options.adapters ?? []) this.register(adapter);
  }

  /** Register an adapter; a later registration for the same service replaces the earlier one. */
  register(adapter: ConnectorAdapter<TContext>): void {
    this.adapters.set(adapter.service, adapter);
  }

  has(service: string): boolean {
    return this.adapters.has(service);
  }

  /** The adapter for `service`, or `undefined`. There is no implicit fallback adapter. */
  resolve(service: string): ConnectorAdapter<TContext> | undefined {
    return this.adapters.get(service);
  }

  /** Registered service names, in registration order. */
  list(): string[] {
    return [...this.adapters.keys()];
  }

  /** True only when a registered adapter for `service` supports `action`. */
  supports(service: string, action: string): boolean {
    return this.adapters.get(service)?.supports(action) ?? false;
  }

  /**
   * Route, check support, and execute. Adapter exceptions never escape: they
   * become a `NET_ERROR` failure with a bounded message in the audit-safe
   * summary. Returned `ConnectorResult`s are passed through unchanged.
   */
  async execute(request: ConnectorRequest, context: TContext): Promise<ConnectorResult> {
    const adapter = this.adapters.get(request.service);
    if (!adapter) {
      return failureResult('CONN_NOT_CONNECTED', {
        summary: { action: request.action, resource: request.resource, reason: 'no-adapter' },
      });
    }
    if (!adapter.supports(request.action)) {
      return failureResult('CONN_BAD_RESPONSE', {
        summary: { action: request.action, resource: request.resource, reason: 'unsupported-action' },
      });
    }
    try {
      return await adapter.execute(request, context);
    } catch (error) {
      const message = boundedErrorText(error instanceof Error ? error.message : error, 120);
      return failureResult('NET_ERROR', {
        summary: {
          action: request.action,
          resource: request.resource,
          reason: 'adapter-threw',
          ...(message ? { message } : {}),
        },
      });
    }
  }
}
