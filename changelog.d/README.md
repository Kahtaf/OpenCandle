# Changelog fragments

Pull requests add their changelog entry here instead of editing `CHANGELOG.md`, so open PRs do not conflict with each other.

- One file per PR: `changelog.d/<issue-or-pr-number>-<short-slug>.md`, for example `changelog.d/407-gui-server-crash.md`.
- Each entry is one sentence of user-visible behaviour on its own line, with no leading `- `. Separate entries with a blank line.
- Internal-only changes (tooling, tests, docs) need no fragment.

At release, `npm run release:<patch|minor|major>` turns each entry into a bullet under the new version's heading in `CHANGELOG.md`, newest issue or PR number first and above any bullets already under `[Unreleased]`, then deletes the fragment files in the version commit. This README stays.
