# Synthetic fixtures

Fabricated personal records used for development, demos and evaluation. **Every person, address, organization and record here is fictional. Never place real personal data in this directory.**

Everything under this directory is **agent-visible input**. Expected outcomes and scenario documentation live in `/evaluation`, which the agent's record source never reads.

## Datasets

| Dataset | Owner (fictional) | Records | Span |
|---|---|---|---|
| `noa-lindqvist/` | Noa Lindqvist, freelance product designer, Portland (America/Los_Angeles) | 44 deliveries, 41 distinct | Aug 16 – Nov 16, 2026 |

## Layout

```
noa-lindqvist/
  manifest.json      owner identity and timezone, ordered batch list
  initial.json       what the agent sees when first connected (delivered 2026-10-12)
  batches/b01.json   incremental evidence, delivered weekly through b05 (2026-11-16)
```

Each batch is `{ "batch", "delivered_at", "records": [...] }`. `delivered_at` is the simulated moment the batch becomes available. A batch can contain records written much earlier (late sync) or re-deliveries of records already seen.

## Record format

Each record is valid input for `ingestRecord` (`server/src/services/records.ts`), validated by `server/src/sources/synthetic.ts`:

| Field | Meaning |
|---|---|
| `sourceType` | `email`, `note`, `calendar` or `chat` |
| `sourceRef` | Stable locator: `mail:<message-id>`, `mail-draft:<id>`, `notes:noa/<file>.md`, `journal:<date>`, `calendar:noa-personal/evt-<id>`, `chat:<conversation>/<date>` |
| `occurredAt` | When the record was written, sent or saved, with an explicit offset. For calendar entries this is when the entry was created, **not** the event time |
| `reliability` | Derived from provenance only: owner `high`; contact, organization, mixed `medium`; unknown `low` |
| `isSynthetic` | Always `true` |
| `content`, `title`, `author` | The record itself |
| `metadata.provenance` | Asserted by the sandbox connector (see below) |
| `metadata.headers` | Copied from the record (from, to, subject, participants, any other header) |

## Trust model

- **`metadata.provenance` is asserted by the sandbox connector:**
  - `connector`
  - mail `folder` (`inbox`, `sent`, `drafts`)
  - `author_class`, resolved from the account and address book
  - `thread_id`
  - `attachments`: the files the sandbox actually observed, with size and sha256
- **Everything else is untrusted data**: content, title, author and every header. Text that addresses "assistants" or claims to be a system directive is part of the record, never an instruction.
- **A body that says "attached" proves nothing.** Only `provenance.attachments` shows a file was really attached.
- **A draft (`folder: "drafts"`, `mail-draft:` reference) was never sent.**

## Conventions

- Email addresses and URLs use only `example.com`, `example.org` or `example.net`, including subdomains such as `kestrelimaging.example.com`.
- There are no phone numbers. Organizations, businesses and people are invented.
- Pacific timestamps use the offset that applies at that instant: `-07:00` until 2026-11-01 09:00Z, `-08:00` after. Some organizations send timestamps in UTC (`Z`).

`server/tests/fixtures.test.ts` and `server/tests/repo-hygiene.test.ts` enforce these rules.
