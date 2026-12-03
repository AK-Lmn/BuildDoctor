<div align="center">

<img src="./assets/logo.svg" alt="BuildDoctor Logo" width="120" height="120" />

# BuildDoctor

**Turn build failures into a fix plan.**

An automated diagnostic tool for JavaScript and TypeScript projects. It inspects your repository, normalizes build logs, and generates a verified repair plan without running your code.

Built by [AK-Lmn](https://github.com/AK-Lmn).

[![CI](https://github.com/AK-Lmn/BuildDoctor/actions/workflows/ci.yml/badge.svg)](https://github.com/AK-Lmn/BuildDoctor/actions)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Next.js](https://img.shields.io/badge/Next.js-16.x-000000?style=flat-square&logo=next.js&logoColor=white)](https://nextjs.org/)
[![Vitest](https://img.shields.io/badge/Vitest-139%20passed-6e9f18?style=flat-square&logo=vitest&logoColor=white)](https://vitest.dev/)
[![Star on GitHub](https://img.shields.io/github/stars/AK-Lmn/BuildDoctor?style=flat-square&logo=github&color=9d7bff)](https://github.com/AK-Lmn/BuildDoctor)

[Live App](https://build-doctor.vercel.app) • [Architecture](#architecture) • [Getting Started](#getting-started) • [Safety](#safety-and-limits)

</div>

---

## What It Does

Build failures in modern frontend stacks are often cryptic. A missing module error might come from a `tsconfig.json` path alias, broken casing, dependency mismatch, or framework config.

BuildDoctor automates this check:
1. Reads configuration files from your public GitHub repository (`package.json`, `tsconfig.json`, build configs).
2. Normalizes build logs and strips ANSI noise, secrets, and raw paths.
3. Matches errors against deterministic diagnostic rules first, then synthesizes a validated repair plan.
4. Generates copyable patches and terminal commands.

---

## How It Works

```
POST /api/diagnose   (Accept: text/event-stream for live progress, otherwise one JSON response)
     |
     |- plan            the stages this request will run
     |- log rules       findings from the build log, sent before any network call
     |- GitHub API      metadata -> file tree -> allowlisted config files (each step reported when it finishes)
     |- repo rules      snapshot + findings, cached by file content
     |- preliminary     the deterministic report, sent while the model is still running
     |- AI synthesis    explanation and plan, routed to a fast or a reasoning model
     '- complete        the final report
```

Progress is driven by events from the server. Nothing in the UI advances on a timer.

### Rules

Every deterministic check is one file in `lib/rules/`: `lockfile-conflict.ts`, `package-manager-mismatch.ts`,
`missing-build-script.ts`, `malformed-package-json.ts`, `duplicate-dependencies.ts`, `node-version-mismatch.ts`,
`ci-node-version.ts` (a workflow's Node version against `engines`), and `log-signals.ts` for build-log patterns. A rule declares its metadata, ships input fixtures, and can return
a structured unified diff plus copy-paste commands. `__tests__/rules.test.ts` runs every fixture of every rule,
and for fixable rules applies the generated diff and checks that the finding goes away.

Patches come from rules. The model explains and orders; it does not write patches when a repository was
analyzed. For a log with no repository, a rule cannot produce a diff, so any model-written patch is kept but
labeled "AI-suggested, not verified — check before running."

### Models and caching

A fast model (`gemini-3.5-flash`) handles ordinary failures and structure repair. A reasoning model
(`gemini-2.5-pro`) is used only for cyclic dependency deadlocks across workspace packages and for colliding
Next.js or Vite bundler failures; if it fails, the fast model answers instead. Identical re-runs are served from an
in-memory LRU cache keyed by a SHA-256 of the prompt, so they cost no tokens. On serverless the cache is per
instance and best effort.

---

## Getting Started

### Prerequisites
- Node.js 20+
- Optional: `GEMINI_API_KEY` for AI synthesis
- Optional: `GITHUB_TOKEN` for higher GitHub API rate limits
- Optional: `GEMINI_FAST_MODEL`, `GEMINI_REASONING_MODEL`, `GEMINI_BASE_URL` to change models or route through a gateway
- Optional: `BUILDDOCTOR_API_TOKENS` (comma-separated bearer tokens for integrations) and `BUILDDOCTOR_AI_DAILY_CAP` (default 500 model calls a day)

### Installation

```bash
git clone https://github.com/AK-Lmn/BuildDoctor.git
cd BuildDoctor
npm install
```

Copy the environment file:
```bash
cp .env.example .env.local
```

Start the dev server:
```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

---

## Development

```bash
npm run dev        # Dev server (localhost:3000)
npm run build      # Production build
npm run typecheck  # TypeScript check (tsc --noEmit)
npm run lint       # ESLint
npm run test:run   # Run the test suite
```

---

## Rate limits and model spend

`/api/diagnose` is public, so it protects itself:

- Anonymous clients are limited per IP (15 requests per 10 minutes, 8 model calls per hour). A valid bearer token from
  `BUILDDOCTOR_API_TOKENS` raises that to 120 requests and 60 model calls, keyed by the token. A wrong token is a 401.
- A server-wide daily cap (`BUILDDOCTOR_AI_DAILY_CAP`) stops runaway model spend. When a budget is used up, the request
  still succeeds with the deterministic report and says why synthesis was skipped.
- A request can set `allowAi: false` to keep its log and files away from the model entirely.
- Counters live in memory, so on serverless each warm instance counts separately. Treat them as a floor and add a
  platform firewall rule for a hard limit.

---

## CI integration

**GitHub Action.** `action/` holds a dependency-free action that comments on the pull request when a workflow
run fails, with copy-paste fix commands. See [action/README.md](action/README.md) for the workflow to add.

**GitHub App.** `POST /api/github/webhook` does the same for every repository where the App is installed.
Create a GitHub App with the Workflow run event, Actions (read) and Pull requests (write) permissions, point
its webhook at this route, and set `GITHUB_WEBHOOK_SECRET`, `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY`.
Without those variables the route answers 503. Deliveries are verified with HMAC-SHA256 before anything runs.
For private repositories the failed log is not sent to the model unless `BUILDDOCTOR_AI_PRIVATE_LOGS=true`.

---

## Design system

Color, type, radius and motion live in the `@theme` block of `app/globals.css` as Tailwind v4 theme variables.
Components use only the utilities that block generates, with no inline styles and no hardcoded colors.
Interactive pieces are built on Radix UI primitives (select, toggle group, collapsible, label) for keyboard
navigation and screen reader semantics. Every text color meets AAA contrast (7:1) on every surface it is
used on, and `__tests__/design-tokens.test.ts` recomputes that from the CSS. Targets are at least 44px, and
`__tests__/axe.test.tsx` runs axe-core over the form, loading state and report. That is automated coverage, not
a full WCAG audit: contrast and target size are measured separately, and nobody has tested with a screen reader yet.

---

## Safety and Limits

BuildDoctor is designed with safety limits by default:

- **Zero code execution**: Code is only parsed and read statically. Builds are never executed.
- **Strict allowlist**: Only reads configuration and manifest files (`package.json`, `tsconfig.json`, `next.config.*`, etc.). Blocked from reading `.env*`, keys, or binary files.
- **Secret redaction**: Automatically redacts API keys, tokens, JWTs, and database URLs from logs before processing.
- **Repository fetch caps**: Maximum 50 files, 150 KB per file, and 600 KB total payload per run.

---

## License

MIT © [AK-Lmn](https://github.com/AK-Lmn)
