# 2.0.0 release candidate record

- Base: main `c2e390e4d8e3cc7c8df448d4d79f68d33c49dc46`.
- Scope since v1.9.6:
  - Merged `main` work: `#117` / `#119` (opt-in Freehand working context and pinned evidence), `#121` / `#122` (built-in Pstack routing and 60-skill native catalog), `#123` (executable repository checks), `#124` (official X oEmbed reader), `#125` (bounded stalled OpenAI-compatible HTTP attempts), and `#126` (opt-in Harbor deadline visibility).
  - Five v2.0.0 harness architecture pillars:
    1. Pre-commit external mutation guard, saved-script taint tracking (`MutatingScriptTracker`), same-batch mutation abort on blocked actions, and unified structured adversarial reviewer (`src/core/pre-commit-guard.ts`, `src/adapters/adversarial-guard.ts`).
    2. Transactional 3-state SQLite WAL effect journal (`SqliteEffectJournal`) plus pure HTTP/PRG/confirm/SMTP outcome classifiers (`src/core/effect-journal.ts`, `src/adapters/effect-journal-store.ts`).
    3. Dual-layer adaptive provider pacer with shared 429 cooldowns, unified RFC 7231 `Retry-After` parsing and jitter, bounded soft TPM pacing, and phantom-slot abort accounting (`src/core/provider-pacer.ts`) wired across `OpenAICompatProvider`, `AnthropicProvider`, and `ResponsesProvider`.
    4. Structure-aware observation projection (`projectCompactToolObservation`), quote-aware CSV parser, and zero-dependency SQLite FTS5 session evidence store (`src/core/evidence-index.ts`, `src/adapters/evidence-store.ts`) exposed through task-scoped `source_lookup`.
    5. Visual 3-frame stall and 4-frame `A-B-A-B` oscillation detector (`src/core/visual-cycle.ts`) plus bilingual per-occurrence artifact polarity extraction (`src/core/required-artifacts.ts`).
- Full 1.x CLI, configuration, schema-2 durable session, ACP v1, and public `src/index.ts` compatibility is preserved; zero new npm dependencies were added.
- Version metadata (`package.json`, `src/shared/version.ts`) and baked site fallback (`cloudflare/site/public/index.html`) are coordinated. No Cloudflare deployment is implied by this candidate record.
- Local candidate verification is recorded in [WORKLOG](WORKLOG.md). Publication and all 17 release assets require cross-platform PR/main CI and post-tag verification.
