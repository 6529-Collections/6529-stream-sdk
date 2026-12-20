# Agent instructions

## Writing

Write every text in this repository to the 6529 writing guide. Before you write or edit, run
`6529-writer guide --voice <voice>` for the file's voice and follow what it prints. Before you hand
over, run `6529-writer check --diff origin/main` and report its output.

[`.6529-writer.json`](.6529-writer.json) gives each page its voice:

- **technical**, the default, for the pages integrators read: `README.md`, `CONTRIBUTING.md`,
  `SECURITY.md`, `docs/using-from-a-site.md` and `docs/reference.md`.
- **developer** for `AGENTS.md`, `docs/publishing.md`, `vectors/README.md` and the files under
  `.github/` and `.claude/`.

The check reads Markdown files only. It skips `CHANGELOG.md`, which keeps each release's entry as it
was released, and the skill copied into `.claude/skills/6529-writer/`.

`docs/reference.md` is generated from the doc comment above each exported function in `src/`, so
write those comments in the technical voice. Change the comment, then run `npm run reference`.
Other comments, error messages and the text the examples print take the developer voice. The check
reads none of them where they are written: name the ones you changed in your hand-over.

`6529-writer` needs Python 3.10 or later, git and pip. Install the release the Writing workflow
uses:

```sh
pip install "git+https://github.com/6529-Collections/6529-writer@v0.10.0"
```

## Merging into main

One eligible maintainer can merge a pull request, including their own.
A request to merge covers the maintainer's PR permission. A review request
alone does not authorize a merge. Keep all release and deployment limits.

If GitHub says `BLOCKED`, check the reason. Stop for conflicts, unresolved
feedback, a stale branch, pending or failed required checks, or a change
in policy. When the live rules require zero approvals and the maintainer
has permission to update `main` through a PR, do not ask for a second reviewer.

Review the diff and feedback. Run `seize-merge NUMBER` to check the actor,
rules and head. For an authorized merge, run
`seize-merge NUMBER --merge REVIEWED_HEAD_SHA` with the full commit ID you
reviewed. Report an actual rejection with its reason. Never push directly
to `main`, invent an approval or change protections to land a PR.

If the command is missing, review the [shared helper][merge-helper] and
verify the file's SHA-256 before running it. Use Python 3.10 or later,
Git and an authenticated GitHub CLI. From this repository, run
`python /path/to/merge_6529.py NUMBER` with the same options.

Expected SHA-256 of the linked file is
`f039dfd9f2ffc31f172c61463f3c8a06275301f2010cdf3c16176b52529a86e8`.

[merge-helper]: https://github.com/6529-Collections/6529seize-frontend/blob/9c5898787e625fa22c343b9a619dbab7499a515f/ops/scripts/maintainer-merge/merge_6529.py
