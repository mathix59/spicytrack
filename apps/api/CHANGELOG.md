## 1.2.4

### Patch Changes

- 13a4e55: Add the latest Claude, OpenAI and Gemini models to the pricing catalog: Claude Fable 5.2, Opus 5.5, Sonnet 5.5 and Haiku 5.5, GPT-6.3 Astra and the GPT-6 family, Gemini 4 and Gemini 3.8 Flash, with the announced price changes. AI cost estimates now count input and cached tokens for OpenAI and Gemini (only output tokens were counted), price Anthropic cache writes, and apply long-context prices to each model call whose prompt is over the model's threshold.

## 1.2.3

### Patch Changes

- b4e57e2: Update dependencies to their latest minor and patch releases, including NestJS 12.7, better-auth 1.7.30, Fastify 5.12.9 and the AI SDK. Patched releases of cross-spawn, semver, terser and minimatch fix the vulnerabilities reported by `pnpm audit`.

## 1.2.2

### Patch Changes

- 6565d76: Disconnect GitHub from the organization settings. SpicyTrack forgets the GitHub App credentials, its installation and repositories, and the project repositories linked through the App; repositories connected with a personal token keep working. The action is recorded in the audit log, and the App itself stays on GitHub until you delete it there.

## 1.2.1

### Patch Changes

- 75b7695: Open events with source-mapped stack traces in milliseconds instead of seconds. The worker source-maps each new event's frames after ingest and stores them in PostgreSQL, so the first view, every API instance and restarts all reuse them instead of downloading and parsing the source maps again. Uploading, replacing or deleting a release artifact clears its stored frames, and the hourly retention job removes the frames of releases that received no event for 30 days. Run the database migration before starting the new API and worker.

## 1.2.0

### Minor Changes

- e16e960: Redesign the web app with light and dark themes, a command palette, a reworked issue inbox and issue detail (stack traces with original source context, library frames, an event pager), event trends and charts, project tabs, organization settings, and an SDK onboarding wizard that waits for the first event and can send test events.
  
  Triage issues faster: structured issue search, tag breakdowns and affected users, resolve in the next release, a merge picker, keyboard navigation and bulk selection. Grouping v2 keeps issues stable across deploys and variable messages; existing issues are adopted on their next event.
  
  Connect the tools around the errors: alerts delivered through retried jobs with rich Slack and Discord messages, PagerDuty and signed webhooks; an interactive Slack app to resolve, ignore and assign; GitHub, Linear and Jira tickets created from issues; release commits and suspect commits; sessions and release health; an MCP server; and Autofix, which runs a root-cause analysis and can open a CI-gated pull request within an AI budget.
  
  Administer the instance safely: an organization audit log (and per-project and instance logs) with filters and export, scoped personal access tokens with an organization restriction and an expiry, organization renaming, a QR code in the two-factor setup, roles with descriptions and member counts, and an SMTP test email from the instance settings.
  
  Scale ingestion on Postgres alone: events partitioned by week so retention drops whole weeks, batched issue counters, coalesced alert jobs, hourly quotas counted in memory, quota responses that tell SDKs when to retry, structured JSON logs, and worker health probes and metrics.
- e16e960: Upgrade notes:
  
  - Back up the database first. The migrations attach the events table to a weekly partitioned table in one transaction (about 8 seconds per million events, measured locally), and ingestion waits during that time; plan a maintenance window on large instances. With Helm, the migration hook timeout must cover it (see the chart README).
  - In production, every service now refuses to start without a valid configuration: `SECRETS_ENCRYPTION_KEY` (32 bytes) and `BETTER_AUTH_SECRET` are required, and invalid URLs, numbers or `AI_PRICING_JSON` are reported at startup.
  - Behind Coolify or Dokploy, the PaaS compose file trusts two proxy hops (`TRUST_PROXY=2`) so audit logs record the client address; the Helm chart sets it from the ingress setting.
  - Existing personal access tokens keep their full access; new tokens choose a scope and expire after 90 days by default.
  - Hourly ingestion quotas are approximate when several ingest replicas run: a window can overshoot by about one second of traffic per replica. Per-key limits stay exact.

### Patch Changes

- 84f75dc: Fix the release Compose file so the admin worker receives `BETTER_AUTH_SECRET`. Without it the worker restarted in a loop on installs made with `install.sh`, and background jobs (alerts, digests, retention, post-ingest processing) never ran. Pull the new `docker-compose.release.yml` before upgrading. The pre-production smoke test now checks metrics only when `SPICYTRACK_METRICS_URL` points at the API directly, since the public proxy hides `/api/metrics`.
- e334fd9: Upgrade dependencies to their latest releases, including NestJS 12 and better-auth 1.7. SSO sign-in now uses the standard social sign-in flow; the historical `/oauth2/callback/:id` redirect URI keeps working, and OIDC providers must expose a JWKS so ID tokens can be verified.

## 1.2.0-beta.1

### Patch Changes

- 84f75dc: Fix the release Compose file so the admin worker receives `BETTER_AUTH_SECRET`. Without it the worker restarted in a loop on installs made with `install.sh`, and background jobs (alerts, digests, retention, post-ingest processing) never ran. Pull the new `docker-compose.release.yml` before upgrading. The pre-production smoke test now checks metrics only when `SPICYTRACK_METRICS_URL` points at the API directly, since the public proxy hides `/api/metrics`.

## 1.2.0-beta.0

### Minor Changes

- e16e960: Redesign the web app with light and dark themes, a command palette, a reworked issue inbox and issue detail (stack traces with original source context, library frames, an event pager), event trends and charts, project tabs, organization settings, and an SDK onboarding wizard that waits for the first event and can send test events.
  
  Triage issues faster: structured issue search, tag breakdowns and affected users, resolve in the next release, a merge picker, keyboard navigation and bulk selection. Grouping v2 keeps issues stable across deploys and variable messages; existing issues are adopted on their next event.
  
  Connect the tools around the errors: alerts delivered through retried jobs with rich Slack and Discord messages, PagerDuty and signed webhooks; an interactive Slack app to resolve, ignore and assign; GitHub, Linear and Jira tickets created from issues; release commits and suspect commits; sessions and release health; an MCP server; and Autofix, which runs a root-cause analysis and can open a CI-gated pull request within an AI budget.
  
  Administer the instance safely: an organization audit log (and per-project and instance logs) with filters and export, scoped personal access tokens with an organization restriction and an expiry, organization renaming, a QR code in the two-factor setup, roles with descriptions and member counts, and an SMTP test email from the instance settings.
  
  Scale ingestion on Postgres alone: events partitioned by week so retention drops whole weeks, batched issue counters, coalesced alert jobs, hourly quotas counted in memory, quota responses that tell SDKs when to retry, structured JSON logs, and worker health probes and metrics.
- e16e960: Upgrade notes:
  
  - Back up the database first. The migrations attach the events table to a weekly partitioned table in one transaction (about 8 seconds per million events, measured locally), and ingestion waits during that time; plan a maintenance window on large instances. With Helm, the migration hook timeout must cover it (see the chart README).
  - In production, every service now refuses to start without a valid configuration: `SECRETS_ENCRYPTION_KEY` (32 bytes) and `BETTER_AUTH_SECRET` are required, and invalid URLs, numbers or `AI_PRICING_JSON` are reported at startup.
  - Behind Coolify or Dokploy, the PaaS compose file trusts two proxy hops (`TRUST_PROXY=2`) so audit logs record the client address; the Helm chart sets it from the ingress setting.
  - Existing personal access tokens keep their full access; new tokens choose a scope and expire after 90 days by default.
  - Hourly ingestion quotas are approximate when several ingest replicas run: a window can overshoot by about one second of traffic per replica. Per-key limits stay exact.

### Patch Changes

- e334fd9: Upgrade dependencies to their latest releases, including NestJS 12 and better-auth 1.7. SSO sign-in now uses the standard social sign-in flow; the historical `/oauth2/callback/:id` redirect URI keeps working, and OIDC providers must expose a JWKS so ID tokens can be verified.

## 1.1.8

### Patch Changes

- Fix issue pagination and prevent long issue titles from overflowing the page. Show original source context and columns from source maps, distinguish library frames, and surface failed outgoing requests with their URLs, status codes, repetition counts, and timing above the stack trace.

  Refresh invitation, password reset, and email verification messages with English SpicyTrack templates, the brand icon, clear action buttons, and plain-text fallbacks. Apply the shared email layout to alert notifications.

## 1.1.7

### Patch Changes

- e5dbb06: Remove automatic SMTP health probes and provide an administrator-only Test connection button that verifies unsaved SMTP settings without sending email.

## 1.1.6

### Patch Changes

- 1a691fd: Recover interrupted invitation signup by authenticating existing accounts before accepting the pending invitation. Preserve registration mode when returning from older invitation login redirects and allow retrying acceptance.

  Keep SMTP verification off the API readiness path, cache bounded background probes, and use successful delivery as health evidence. SMTP diagnostic failures no longer make the API unavailable; TLS verification remains enabled.

## 1.1.5

### Patch Changes

- 1e42067: Fix SMTP settings persistence and connection security, allow owners to delete organizations, and let invited users set a password when public registration is closed. Fix the form reset error after creating a personal access token and show only open issues by default.

  Audit the test suites, remove redundant checks, enforce an independent authorization policy, validate invitation signup against PostgreSQL, and include build-package tests in CI.

## 1.1.4

## 1.1.3

### Patch Changes

- aa72fd1: Keep local browser requests same-origin through the Vite development proxy and accept explicit
  loopback host aliases for API CORS and authentication in non-production environments.

## 1.1.2

### Patch Changes

- b3b0cd9: Update GPT-5.6 Sol, Terra, and Luna token pricing while preserving historical rates, and keep
  Claude Sonnet 5 at its permanent introductory price. Synchronize the official pricing catalog
  daily by default so future price changes do not require rebuilding the application.

  Show instance administrators an informational notice when a newer SpicyTrack release is available,
  with links to release notes and upgrade guidance but no automatic update action.

## 1.1.1

### Patch Changes

- 25d7635: fix(release): publish release images after Changesets creates a version tag

## 1.1.0

### Minor Changes

- d2230f2: feat(api): add automatic frontend source map uploads and symbolication support for popular frameworks

## 1.0.11

### Patch Changes

- 84a60a3: feat(api): enhance autofix flow with analysis capability warnings and refactor workflows for improved clarity

## 1.0.10

### Patch Changes

- 0d069a4: api: improve autofix reliability when MCP is unavailable by supporting optional auto-install of codebase-memory-mcp.

## 1.0.9

### Patch Changes

- 52e7188: fix: stabilize web and api release process and UI polish

## 1.0.8

### Patch Changes

- 9beb75a: Fix formatting in GitHub App installation URL construction to satisfy CI `oxfmt --check`.

  ***

  EOF && git add .changeset/fresh-wolves-mix.md && git commit -m "chore: add patch changeset for format fix"

## 1.0.7

### Patch Changes

- aae6209: Fix GitHub repository connection testing in the app for GitHub App mode without requiring a saved connection first.

## 1.0.6

### Patch Changes

- d921ea8: Allow testing GitHub App repository connections without requiring a saved token.
- 5159d8d: Fix GitHub App connection test flow when no repository connection is stored.

# api

## 1.0.5

### Patch Changes

- 38ff41f: Remove unsupported installation events from generated GitHub App manifests.

## 1.0.4

### Patch Changes

- ec11242: Install production dependencies on each target architecture so ARM64 images never contain AMD64 native modules.

## 1.0.3

### Patch Changes

- 36586b2: Build API assets on the native builder architecture to prevent QEMU crashes during arm64 image builds.
- b4239eb: Allow alert rules to combine multiple triggers and send an on-demand test delivery from the alerting screen.

## 1.0.2

### Patch Changes

- 8ef480a: Add per-project browser origin allowlists for Sentry-compatible ingestion without broadening authenticated API CORS.

## 1.0.1

### Patch Changes

- 36b8e19: Link identities from the configured OIDC provider to existing verified accounts with the same
  email address. The behavior is enabled by default and can be disabled with
  `OIDC_ACCOUNT_LINKING_ENABLED=false`.

## 1.0.0

### Major Changes

- Publish SpicyTrack 1.0 with the production-ready deployment stack, hardened
  authentication and authorization, flexible Helm dependencies, PostgreSQL read-replica support,
  RustFS object storage, multi-architecture images, and expanded end-to-end coverage.

## 1.0.0-beta.0

### Major Changes

- Publish the first SpicyTrack 1.0 beta with the production-ready deployment stack, hardened
  authentication and authorization, flexible Helm dependencies, PostgreSQL read-replica support,
  RustFS object storage, multi-architecture images, and expanded end-to-end coverage.
