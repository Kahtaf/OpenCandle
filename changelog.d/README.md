# Changelog fragments

Pull requests add their changelog entry here instead of editing `CHANGELOG.md`, so open PRs do not conflict with each other.

- One file per user-visible feature or fix: `changelog.d/<issue-or-pr-number>-<short-slug>.md`, for example `changelog.d/407-gui-server-crash.md`. The name must end in lowercase `.md`.
- Each non-blank line is one entry: one sentence of user-visible behaviour, with no leading `- `. Do not hard-wrap a sentence across lines.
- Internal-only changes (tooling, tests, docs) need no fragment.

At release, `npm run release:<patch|minor|major>` turns each entry into a bullet under the new version's heading in `CHANGELOG.md`, newest issue or PR number first and above any bullets already under `[Unreleased]`, then deletes the fragment files in the version commit. This README stays.
