# Example traces (committed)

Only **synthetic, sanitized** traces belong here. Requirements, enforced by
`server/tests/repo-hygiene.test.ts`:

- `.json` files only, with top-level `"synthetic": true` and `"sanitized": true`
- built exclusively from records in `fixtures/synthetic/`
- no secrets/tokens, no home-directory paths, and email addresses only at
  `example.com` / `example.org` / `example.net`

The scanner is heuristic: passing it does not prove a file is free of personal
data. Review traces before committing. Runtime traces go to `traces/private/`
(git-ignored) by default.
