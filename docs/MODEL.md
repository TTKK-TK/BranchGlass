# Inside the Git model

BranchGlass keeps three separate copies of the file tree. The **working tree**
holds the current edits. The **index** (staging area) holds what will go into
the next commit. **HEAD** names the current branch, which points to a commit
with a frozen tree. Staging a file then editing it again gives the index and
the working tree different contents for that file.

```js
import { createSession, applyAction, getStatus } from './lib/git.mjs';

let session = createSession({ 'notes.txt': 'first draft\n' });
for (const action of [
  { type: 'edit', path: 'notes.txt', content: 'ready to send\n' },
  { type: 'stage', path: 'notes.txt' },
  { type: 'edit', path: 'notes.txt', content: 'another draft\n' },
  { type: 'commit', message: 'Record the reviewed draft' },
]) {
  session = applyAction(session, action);
}
getStatus(session.repo); // { staged: [], unstaged: ['notes.txt'], conflicts: [] }
```

## Supported actions

| Action | Arguments | Result |
| --- | --- | --- |
| `edit`, `delete` | `path`; editing also takes string `content` | Update the working copy. |
| `stage`, `unstage` | `path` | Copy that path from the working tree into the index, or restore its index entry from HEAD. Deletions can be staged. |
| `commit` | `message` | Snapshot the index, advance the current branch, and retain unstaged work. A resolved merge gets two ordered parents. |
| `branch` | `name` | Create another pointer at HEAD. |
| `switch` | `name` | Select a branch and update its files. Local changes to unaffected paths carry over. Changes that would be overwritten stop the operation. |
| `merge` | `name` | Bring another branch into the current branch. A merge that changes HEAD requires a clean working tree and index. |
| `resolve` | `path`, `choice` | Use `ours`, `theirs`, or `manual`. For a manual resolution give string `content`, or `null` to delete the file. The resolution is staged. |
| `abort` | — | Cancel a pending merge and restore the exact pre-merge HEAD tree. |
| `undo`, `redo` | — | Move between local lab steps, including uncommitted edits. Taking a new step after undo discards that redo path. |

`createSession(files)` starts with one `Initial commit` on `main`.
`applyAction(session, action)` returns an immutable session. An invalid action
throws without changing the previous session. A redundant action such as
switching to the current branch returns the same session. Files containing
empty text and absent files are distinct.

## Merge decisions

If the incoming tip is already an ancestor, merging has no effect. If HEAD
is the common base, a fast-forward moves the branch to the incoming commit.
A diverged clean merge creates a commit with the old HEAD as first parent
and the incoming tip as second parent.

For each path in a diverged merge, compare its contents at the common base,
at HEAD and at the incoming tip. Accept equal sides; if only one side differs
from the base, accept that change. When both sides changed differently,
record all three contents in `repo.merge.conflicts[path]` and ask for a
decision. A missing side is `null`. The working copy shows conflict markers
for two text versions or the surviving content for a modify/delete conflict.
Unresolved files have no ordinary index entry.

This is a whole-file teaching model. Real Git can merge independent line
edits in one file. The lab asks you to resolve that file. It handles regular
text files, additions and deletions. Binary data, permissions, symbolic links,
rename inference, and file/directory merge collisions are outside its scope.
For criss-cross history with multiple possible bases, the model chooses the
common ancestor with the greatest generation and breaks ties by internal ID.
Git can synthesize a virtual base for such histories.

## Inspecting and saving a session

- `session.repo` contains `head`, `branches`, `commits`, `working`,
  `index` and `merge`. A branch name maps to a commit ID; a commit has
  `id`, `message`, ordered `parents` and a path-to-text `tree`.
- `getStatus(repo)` returns sorted `staged`, `unstaged`, and `conflicts`
  path lists. An untracked file appears under `unstaged`.
- `isAncestor(repo, a, b)` follows parent links, including both parents of a
  merge. A commit is its own ancestor. `mergeBase(repo, a, b)` returns the
  shared base ID for two known commits.
- `exportSession(session)` writes JSON with the original files, validated
  actions, and an undo cursor. `importSession(json)` replays the actions to
  reconstruct the graph, working copy, conflict state and redo history.
  Internal IDs use a 64-bit FNV-1a digest of the parents, message and sorted
  file contents. They are stable teaching labels and cannot identify objects
  in a real Git repository.

A session allows 300 history steps, 40 branches, 100 files per tree, 16,384
UTF-16 code units per file and 131,072 per snapshot. When a conflict shows
both versions, the generated conflict markers can exceed the individual file
limit; each saved resolution must fit. The importer accepts up to 32 Mi code
units of JSON. These limits apply only to BranchGlass.

## Comparing with Git

Run `node --test tests/git.test.mjs`. With Git available, the integration
test initializes a fresh temporary repository and runs the same actions
through Git and the model. It compares actual HEAD files, the index and
working files, the three conflict stages, fast-forward history, abort,
ordered merge parents and merge base. On a machine without Git the
integration comparison is marked as skipped; the pure JavaScript tests still run.
