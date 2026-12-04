# Agent instructions

## Writing

Before writing or editing any text, run `6529-writer guide --voice <voice>` and follow it; run
`6529-writer check --diff origin/main` before you hand over.

[`.6529-writer.json`](.6529-writer.json) gives each page its voice:

- **technical**, the default, for the pages integrators read: `README.md`, `SECURITY.md`,
  `docs/using-from-a-site.md` and `docs/reference.md`.
- **developer** for `AGENTS.md`, `docs/publishing.md`, `vectors/README.md` and the files under
  `.github/` and `.claude/`.

The check skips `CHANGELOG.md`, which keeps each release's entry as it was released, and the skill
copied into `.claude/skills/6529-writer/`. `docs/reference.md` is generated from the doc comments in
`src/`: change the comment, then run `npm run reference`.

The command needs Python 3.10 or later, git and pip. Install the release the Writing workflow uses:

```sh
pip install "git+https://github.com/6529-Collections/6529-writer@v0.10.0"
```
