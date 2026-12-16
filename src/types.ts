/**
 * Shared vocabulary for omni-connector-contract.
 *
 * The string values mirror Omni's policy kernel (`src/core/policy/risk.ts`,
 * `src/core/types.ts`): an action's kind, risk level and reversibility. They are
 * part of the JSON representation and must not change.
 */

/** What an action does. `send` carries content to a recipient and is never auto-approved in Omni. */
export const ACTION_TYPES = ['read', 'write', 'execute', 'send'] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

export const RISK_LEVELS = ['low', 'medium', 'high'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const REVERSIBILITIES = ['reversible', 'compensable', 'irreversible'] as const;
export type Reversibility = (typeof REVERSIBILITIES)[number];

/** How a connector authenticates. `none` means no credential is sent with a call. */
export const AUTH_SCHEMES = ['bearer', 'token', 'none'] as const;
export type AuthScheme = (typeof AUTH_SCHEMES)[number];

/**
 * Where a connector's base address comes from:
 * - `configured-base`: supplied by the user or host (may be self-hosted / intranet);
 * - `public`: a fixed public SaaS endpoint chosen by the adapter;
 * - `none`: the connector talks to no remote base address (e.g. purely local tooling).
 */
export const BASE_URL_CLASSES = ['configured-base', 'public', 'none'] as const;
export type BaseUrlClass = (typeof BASE_URL_CLASSES)[number];

/** The parameter payload an approval is bound to (Omni: `step.input`). */
export type ApprovalParams = Record<string, unknown>;
