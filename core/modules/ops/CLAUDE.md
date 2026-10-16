# `core/modules/ops`

Health and readiness routes. `/health` runs `SELECT 1` and returns only `ok` or `unavailable`; `/ready` is IP-allowlisted and checks migrations are current. Backup, restore, deploy, rollback, bundle, scaffold and seed live in `scripts/` (see RUNBOOK.md). Never expose versions or details from these routes.
