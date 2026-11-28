# Knowledge base

My knowledge base is an Obsidian vault at "D:\Repos\Wayscout\Claude KB" (Markdown files).

## At the start of each task
Search the vault for notes related to the task (key terms, tool names, error messages)
and read the matching ones. Don't read the whole vault.

## What to record
Record things that are non-obvious and likely useful in a later session:
- How something works (a tool, library, system or part of a project), when it took real effort to figure out
- Bugs: symptoms, root cause, fix or workaround
- Features: what was built, key decisions and why

Skip anything obvious, already covered by official docs, or only relevant to the current conversation.

## How to record
- Search first. Update an existing note if one covers the topic; otherwise create a new one.
- Folders: `Knowledge/`, `Bugs/`, `Features/` (create them if missing).
- One topic per note, with a short descriptive file name, e.g. `Bugs/Docker build fails on Windows paths.md`.
- Start each note with frontmatter: `date` (YYYY-MM-DD), `project`, `tags`.
- Link related notes with `[[Note name]]`.
- Write the note as soon as a finding is confirmed, then tell me in one line which note was added or changed.
