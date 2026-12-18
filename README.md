# pr-triage

Deterministic, local-first TypeScript CLI and library for parsing failing CI logs (`pytest`, `vitest`, `jest`, `go test`, `cargo test`, `tsc`, `eslint`), classifying failure root causes, correlating changed PR diff paths, tracking flake history, and exporting Markdown PR comments, structured JSON, or SARIF 2.1.0 annotations.

Built and maintained by **The Ormas team** (MIT License). Zero telemetry, zero network calls, zero execution of untrusted repository code.

## Modules

- `src/parsers.ts` — Multi-runner CI log parser (`parseCiLog`)
- `src/classify.ts` — Deterministic failure classifier (`classifyFailure`)
- `src/correlate.ts` — PR diff path & test failure correlator (`correlateFailures`)
- `src/history.ts` — Historical flake vs. regression assessor (`assessAgainstHistory`)
- `src/render.ts` — Deterministic Markdown & JSON triage report renderer (`renderTriageMarkdown`, `renderTriageJson`)
- `src/sarif.ts` — SARIF 2.1.0 code-scanning log exporter (`buildSarifLog`, `serializeSarifLog`)
- `src/cli.ts` — Stdin/file CLI runner (`runCli`) supporting `--format markdown|json`, `--diff-files`, `--fail-on-failures`

## Quick Start

```bash
npm ci
npm test
npm run typecheck
```
