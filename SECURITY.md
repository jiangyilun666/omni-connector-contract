# Security policy

- **Reporting:** use GitHub **Security → Advisories → Report a vulnerability** on this repository
  (private). Do not post exploit details in a public issue.
- **Fallback email:** **3688079239@qq.com** (if the private report button is unavailable).
- **Scope:** this package provides connector protocol types, action-manifest validation, a routing
  registry, and approval-fingerprint helpers (SHA-256 over canonical JSON). It is not a policy
  engine and not a sandbox.
  - A fingerprint is an integrity checksum over a parameter payload. It is **not** a signature or
    MAC: anyone can compute it, and it proves nothing about who approved.
  - Manifest validation checks declaration structure only. It does not make an action safe, nor
    does it decide whether an action may run or be auto-approved.
  - The registry calls adapters in-process with whatever context and credentials the host passes.
    It does not isolate adapter code and does not redact adapter results; adapters must not put
    secrets in results or thrown-error messages.
  - The package does not store approvals or snapshot hashes. Protecting that record is the host's
    responsibility.
- **Preview (`0.1.x`):** no third-party audit. Do not rely on it as your only control for
  destructive or regulated actions without independent review. See `SPEC.md` §8 for the exact
  TOCTOU guarantees and their limits.
