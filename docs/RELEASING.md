# Releasing

master is preprod; production is a release. A release has a version, a changelog and a tag, and it deploys the
Worker and the page from the same commit.

## Environments

|            | from                                | page                                                         | Worker (its own Durable Objects)              |
| ---------- | ----------------------------------- | ------------------------------------------------------------ | --------------------------------------------- |
| staging    | each master commit whose tests pass | Cloudflare Pages: `https://bonhomme-staging.pages.dev/game/` | `bonhomme-staging` (wrangler `--env staging`) |
| production | a release tag `bonhomme@x.y.z`      | GitHub Pages: `https://gre.github.io/bonhomme/game/`         | `bonhomme` (wrangler top level)               |

Staging is another Worker, so other Durable Objects: its rooms, rankings and runs never touch production's. Its
page talks to it because the deploy stamps its host into the copy it ships (`.github/scripts/site.js`); the
source keeps production's host (`game/src/backend/index.js`), so any other copy of the game (xmasxp.com) keeps
working as it does.

```
PR (+ .changeset/*.md) ──merge──▶ master ──tests pass──▶ staging (Worker, then page)
                                    │
                                    └─▶ « Release » PR, kept up to date: next version + changelog
                                              │ merged
                                              ▼
                                   tag bonhomme@x.y.z + GitHub release ──▶ production (Worker, then page)
```

The « Release » PR is the diff between preprod and prod: what master has that production does not, sorted by
kind. Merge it when staging looks right.

## Versions

One version for the whole game (`game/package.json`, changesets; the server follows it):

- **major**: breaks old pages or old runs: a new `RULES` number (runs replay with their village's rules; a page
  older than its village's rules is refused as stale), or a server change old pages can't handle.
- **minor**: a feature players see (gameplay that does not change the rules, visuals, UI, sound, a language).
- **patch**: a fix.

Each PR that changes `game/` or the Worker (`server/src/`, `server/wrangler.jsonc`, `server/package.json`) adds a changeset: `bunx changeset --minor bonhomme -m "Dogs bark"`
(or `--patch`, `--major`; `bunx changeset --empty` when players see no difference: tooling, refactors, tests).
CI (`test` › `changeset`, `.github/scripts/check-changeset.js`) fails a PR without one, and a PR that changes
`RULES` or `test/fixtures/old-rules.json` without a major one. `bun run changeset:check` runs it locally.

## Rules numbers

Each sim PR takes the next number, at the moment it merges: on master, `RULES` is always the latest merged
rules, and a release ships whatever master has (production may jump from 49 to 52: the sim keeps every rules
number, so nothing is lost). Two PRs in flight that both took 50: the second rebases, sees 50 taken, takes 51 and
records it again in `old-rules.json` (its CI fails until it does; « require branches up to date » makes it rebase).

Why not one bump per release: a number reused by several PRs would change meaning on master after it was deployed
to staging and recorded, and agents would need to know what production runs. One number per PR has no such state.

## Deploy order

The Worker first, then the page, both from the same commit (`.github/workflows/deploy.yml`):

- the server only changes additively, so the new Worker serves the old page;
- a new `RULES` number only applies to periods created after the deploy (an Hour keeps the rules it was created
  with), so old pages keep playing the current day and hour, and by the next one the new page is live (a period
  that starts between the two deploys, a minute or two, refuses old pages: don't release just before the hour).

## Rollback

- **minor / patch**: Actions › deploy › Run workflow: `production`, the previous tag. It deploys that tag's Worker
  and page. (`wrangler rollback` in `server/` is faster for the Worker alone.)
- **major (new rules)**: roll forward. The Hours created since the release are on the new rules and only a Worker
  that knows them can replay their runs; an older Worker would replay them wrong and reject them. Revert the change
  in a new PR with the next `RULES` number (that number behaves like the old one), release it.

## Setup (once)

1. Cloudflare: an API token (Workers Scripts: Edit, Cloudflare Pages: Edit) and the staging Pages project:
   in `server/`, `bunx wrangler pages project create bonhomme-staging --production-branch master`.
2. GitHub › Settings › Secrets and variables › Actions: secret `CLOUDFLARE_API_TOKEN`, variable
   `CLOUDFLARE_ACCOUNT_ID`. Staging deploys from then on.
3. Settings › Actions › General: allow GitHub Actions to create pull requests.
4. Settings › Pages › Source: « GitHub Actions » (master stops going live), then variable `RELEASES` = `on` and
   Actions › release › Run workflow: it opens the first « Release » PR (1.0.1 at least: the changeset that brought
   this flow is a patch); merge it to release. Pending changesets that are all empty open no PR and release nothing.

Without the secret, without `RELEASES`, nothing deploys: the workflows say so and stop. The « Release » PR is
opened with the workflow's token, so no CI runs on it (its code is master's, already tested and on staging).
