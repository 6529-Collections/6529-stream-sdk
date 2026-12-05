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
was released, and the skill copied into `.claude/skills/6529-writer/`. Doc comments, error messages
and the text the examples print go unchecked: write them in the developer voice, and name the ones
you changed in your hand-over. `docs/reference.md` is generated from the doc comments in `src/`:
change the comment, then run `npm run reference`.

`6529-writer` needs Python 3.10 or later, git and pip. Install the release the Writing workflow
uses:

```sh
pip install "git+https://github.com/6529-Collections/6529-writer@v0.10.0"
```
