# 1.9.6 release candidate record

- Base: main `6e54856b2d7921316b141711c60d0f199d260a07`. Scope since v1.9.5:
  #113 (successful native edits do not trigger a hidden re-read turn; independent
  outcome and stale-validator checks remain), #114 (legacy profile migration
  preserves endpoint-specific credentials and request settings) and #115 (trusted
  project endpoint changes do not inherit user profile credentials).
- The durable session format, ACP v1 and the 1.x CLI stay compatible. A trusted
  project that intentionally uses a different endpoint must configure credentials
  for that endpoint if it requires them.
- Version metadata and the baked site fallback are prepared together. No
  Cloudflare deployment is implied by this record.
- Candidate verification is recorded in [WORKLOG](WORKLOG.md). No scroll benchmark
  is required for this non-rendering patch. Publication and all 17 release
  assets still require verification.
