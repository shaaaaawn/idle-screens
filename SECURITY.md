# Security Policy

## Reporting a Vulnerability

Please do **not** open a public GitHub issue for security vulnerabilities or
photosensitivity/flash-safety bypasses.

Instead, report vulnerabilities privately through
[GitHub Private Vulnerability Reporting](https://github.com/shaaaaawn/idle-screens/security/advisories/new)
on this repository.

Please include:

- A clear description of the issue and the affected package or app (`@idle-screens/*`, `apps/mac`, `apps/ios`, `apps/linux`, or `apps/playground`).
- Minimal reproduction steps, a sample `SaverSpec`, or a proof-of-concept.
- Any suggested mitigation or patch, if you have one.

We aim to acknowledge reports within 72 hours and coordinate a fix and disclosure
timeline before publishing details.

## Scope & Threat Model

See [`THREAT-MODEL.md`](THREAT-MODEL.md) for what `idle-screens` trusts, what it
treats as untrusted input, and where the security boundaries sit.
