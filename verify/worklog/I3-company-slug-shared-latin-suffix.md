# I3: two non-Latin companies that share a Latin word share one company page

## The bug

Companies listed as "メルカリ Inc" and "ヤフー Inc" both get the slug `inc`. The page `/companies/inc` lists both companies' roles, history and open-role count as one company. The board's top-companies list would show one name with both counts added.

`companySlugOf` (`packages/core/src/company-intel.ts`) keeps only runs of `[a-z0-9]`. Any name whose only ASCII part is a shared token such as `Inc`, `LLC` or `GmbH` collides with every other such name.

## What we refuted

- "C3 AI" and "C3.ai", "AT&T" and "At-T". Each pair shares a slug, and each pair also shares the dedup fingerprint, because `fingerprintOf` strips punctuation and case. The board already treats each pair as one company, so the slug agrees with the rest of the system.
- A fully non-Latin name such as "株式会社メルカリ". The slug is `None` and the store writes `company_slug = ''`. `topCompaniesOf` and the sitemap drop `''`, the job page links no company page, and `CompanySlug` refuses an empty slug at the route. These companies get no company page. That is a gap, not a mix.

## How we found it

Code reading, then an entity test in `packages/job-store/test/state-machines.invariants.test.ts` ("OneCompanyPerPage"). One Jobicy ingest lists both companies. `companyJobs("inc")` returns two distinct company names, where one is expected. Marked `it.effect.fails`.

How often this happens on a board aimed at North American engineering leaders is unmeasured. It is likely rare.

## Suggested fix shape

Put the guard in the write. Return `None` for a name whose ASCII part is only a legal-form token. Or, for names with non-ASCII letters, use a slug that keeps Unicode letters as the fingerprint does. A new slug rule needs a backfill of `jobs.company_slug` and `intel_history`. That is a migration, so run the cloudflare-cost-guard check and `EXPLAIN QUERY PLAN` on the company queries, and get budget approval before deploying it.
