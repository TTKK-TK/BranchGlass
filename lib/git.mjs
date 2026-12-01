/** A local, deterministic model of a regular-text-file Git repository. */
const maxActions = 300;
const maxFiles = 100;
const maxFileLength = 16_384;
const maxTreeLength = 131_072;
const maxBranches = 40;
const reserved = new Set(['__proto__', 'prototype', 'constructor']);
const owns = (object, key) => Object.hasOwn(object, key);
const get = (tree, path) => owns(tree, path) ? tree[path] : null;
const paths = (...trees) => [...new Set(trees.flatMap(Object.keys))].sort();

function record(value) {
  return value !== null && typeof value === 'object' &&
    [null, Object.prototype].includes(Object.getPrototypeOf(value));
}

function immutable(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) immutable(child);
  return Object.freeze(value);
}

function pathName(path) {
  if (typeof path !== 'string' || !path || path.length > 180 || /[\\:\u0000-\u001f\u007f]/u.test(path) ||
      path.split('/').some(part => !part || part === '.' || part === '..' ||
        part.toLowerCase() === '.git' || reserved.has(part))) {
    throw new Error('Use a regular relative file path, such as notes/readme.md.');
  }
  return path;
}

function branchName(name) {
  if (typeof name !== 'string' || !name || name.length > 90 || ['HEAD', '@'].includes(name) ||
      reserved.has(name) || name.startsWith('-') || name.endsWith('.') ||
      name.includes('..') || name.includes('@{') || /[\s~^:?*\[\\\u0000-\u001f\u007f]/u.test(name) ||
      name.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock'))) {
    throw new Error('Invalid branch name. Try a short name such as feature or fix/menu.');
  }
  return name;
}

function content(value, limit = maxFileLength) {
  if (typeof value !== 'string' || value.length > limit || value.includes('\0')) {
    throw new Error(`A text file may contain up to ${limit} characters and no NUL bytes.`);
  }
  return value;
}

function validateTree(tree, conflicts = {}) {
  if (!record(tree)) throw new Error('A file tree must map paths to text.');
  const entries = Object.entries(tree);
  if (entries.length > maxFiles) throw new Error(`A tree may contain up to ${maxFiles} files.`);
  let size = 0;
  for (const [path, text] of entries) {
    pathName(path);
    // Generated conflict markers display both versions and their headings.
    // Charge the larger side against the normal limit until a side is chosen.
    if (owns(conflicts, path)) {
      content(text, 2 * maxFileLength + 160);
      const { ours, theirs } = conflicts[path];
      size += Math.max(ours?.length ?? 0, theirs?.length ?? 0);
    } else {
      size += content(text).length;
    }
    for (let cut = path.indexOf('/'); cut >= 0; cut = path.indexOf('/', cut + 1)) {
      if (owns(tree, path.slice(0, cut))) throw new Error('A path cannot be both a file and a directory.');
    }
  }
  if (size > maxTreeLength) throw new Error(`A snapshot may hold up to ${maxTreeLength} text characters.`);
  return tree;
}

function assignFile(tree, path, value) {
  if (value === null) delete tree[path];
  else Object.defineProperty(tree, path, { value, enumerable: true, configurable: true, writable: true });
}

function updatedFile(tree, path, value, conflicts = {}) {
  if (get(tree, path) === value) return tree;
  const copy = { ...tree };
  assignFile(copy, path, value);
  return validateTree(copy, conflicts);
}

function copyFromTree(index, working, path) {
  const value = get(working, path);
  if (value === null) return updatedFile(index, path, null);
  const output = { ...index };
  for (const existing of Object.keys(index)) {
    if (existing.startsWith(path + '/') || path.startsWith(existing + '/')) delete output[existing];
  }
  assignFile(output, path, value);
  return validateTree(output);
}

function makeCommit(tree, parents, message) {
  // IDs are local teaching labels, not Git's on-disk object hash. Sorted paths
  // keep IDs identical even when two users stage files in a different order.
  const entries = Object.keys(tree).sort().map(path => [path, tree[path]]);
  const body = JSON.stringify([parents, message, entries]);
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(body)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return { id: hash.toString(16).padStart(16, '0'), parents, message, tree };
}

function changedPaths(left, right, excluded = {}) {
  return paths(left, right).filter(path => !owns(excluded, path) && get(left, path) !== get(right, path));
}

export function getStatus(repo) {
  const committed = repo.commits[repo.branches[repo.head]].tree;
  const unresolved = repo.merge?.conflicts ?? {};
  return { staged: changedPaths(committed, repo.index, unresolved),
    unstaged: changedPaths(repo.index, repo.working, unresolved),
    conflicts: Object.keys(unresolved).sort() };
}

export function createSession(files = {}) {
  const initial = validateTree({ ...validateTree(files) });
  const commit = makeCommit(initial, [], 'Initial commit');
  const repo = { head: 'main', branches: { main: commit.id }, commits: { [commit.id]: commit },
    working: initial, index: initial, merge: null };
  return immutable({ initial, repo, past: [], future: [] });
}

function ancestors(repo, id) {
  if (!owns(repo.commits, id)) throw new Error('Unknown commit.');
  const visited = new Set();
  const stack = [id];
  while (stack.length) {
    const next = stack.pop();
    if (visited.has(next)) continue;
    visited.add(next);
    stack.push(...repo.commits[next].parents);
  }
  return visited;
}

export function isAncestor(repo, ancestor, descendant) {
  if (!owns(repo.commits, ancestor)) throw new Error('Unknown commit.');
  return ancestors(repo, descendant).has(ancestor);
}

export function mergeBase(repo, a, b) {
  const left = ancestors(repo, a);
  const right = ancestors(repo, b);
  const depths = new Map();
  function depth(id) {
    if (!depths.has(id)) {
      const parents = repo.commits[id].parents;
      depths.set(id, parents.length ? 1 + Math.max(...parents.map(depth)) : 0);
    }
    return depths.get(id);
  }
  const common = [...left].filter(id => right.has(id));
  common.sort((x, y) => depth(y) - depth(x) || (x < y ? -1 : x > y ? 1 : 0));
  return common[0] ?? null;
}

function commitIndex(repo, message, extraParent) {
  if (typeof message !== 'string' || !message.trim() || message.length > 512 || message.includes('\0')) {
    throw new Error('Enter a commit message of 1–512 characters.');
  }
  const current = repo.branches[repo.head];
  if (!extraParent && !changedPaths(repo.commits[current].tree, repo.index).length) {
    throw new Error('Stage a change before committing.');
  }
  const parents = extraParent ? [current, extraParent] : [current];
  const next = makeCommit(repo.index, parents, message.trim());
  const existing = repo.commits[next.id];
  if (existing && (existing.message !== next.message || existing.parents.join() !== parents.join() ||
      changedPaths(existing.tree, next.tree).length)) {
    throw new Error('An internal ID collision prevented this commit.');
  }
  return { ...repo, commits: { ...repo.commits, [next.id]: next },
    branches: { ...repo.branches, [repo.head]: next.id }, merge: null };
}

function switchBranch(repo, name) {
  if (!owns(repo.branches, name)) throw new Error(`Unknown branch: ${name}`);
  if (name === repo.head) return repo;
  const old = repo.commits[repo.branches[repo.head]].tree;
  const target = repo.commits[repo.branches[name]].tree;
  const index = { ...repo.index };
  const working = { ...repo.working };
  for (const path of changedPaths(old, target)) {
    const before = get(old, path);
    const after = get(target, path);
    const staged = get(index, path);
    const edited = get(working, path);
    if (staged === after) continue;
    if (staged !== before || edited !== staged) throw new Error(`Switch would overwrite changes in ${path}.`);
    assignFile(index, path, after);
    assignFile(working, path, after);
  }
  return { ...repo, head: name, index: validateTree(index), working: validateTree(working) };
}

function marker(ours, theirs, source) {
  // For a modify/delete conflict Git also leaves the surviving content in place.
  if (ours === null || theirs === null) return ours ?? theirs;
  const line = text => text.endsWith('\n') ? text : text + '\n';
  return '<<<<<<< HEAD\n' + line(ours) + '=======\n' + line(theirs) + '>>>>>>> ' + source + '\n';
}

function mergeBranch(repo, source) {
  if (!owns(repo.branches, source)) throw new Error(`Unknown branch: ${source}`);
  const ours = repo.branches[repo.head];
  const theirs = repo.branches[source];
  const base = mergeBase(repo, ours, theirs);
  if (base === theirs) return repo;
  const state = getStatus(repo);
  if (state.staged.length || state.unstaged.length) throw new Error('Commit or discard local changes before merging.');
  if (base === ours) {
    const target = repo.commits[theirs].tree;
    return { ...repo, branches: { ...repo.branches, [repo.head]: theirs }, working: target, index: target };
  }
  const old = repo.commits[base].tree;
  const local = repo.commits[ours].tree;
  const incoming = repo.commits[theirs].tree;
  const working = {};
  const index = {};
  const conflicts = {};
  for (const path of paths(old, local, incoming)) {
    const b = get(old, path);
    const o = get(local, path);
    const t = get(incoming, path);
    if (o === t || t === b || o === b) {
      const merged = o === b ? t : o;
      assignFile(working, path, merged);
      assignFile(index, path, merged);
    } else {
      conflicts[path] = { base: b, ours: o, theirs: t };
      assignFile(working, path, marker(o, t, source));
    }
  }
  const next = { ...repo, working: validateTree(working, conflicts), index: validateTree(index),
    merge: { source, base, ours, theirs, conflicts } };
  return Object.keys(conflicts).length ? next : commitIndex(next, `Merge branch '${source}' into ${repo.head}`, theirs);
}

function resolveFile(repo, command) {
  const { path, choice } = command;
  if (!repo.merge || !owns(repo.merge.conflicts, path)) throw new Error('Choose an unresolved file.');
  const versions = repo.merge.conflicts[path];
  const value = choice === 'manual' ? command.content : versions[choice];
  const conflicts = { ...repo.merge.conflicts };
  delete conflicts[path];
  return { ...repo, working: updatedFile(repo.working, path, value, conflicts), index: updatedFile(repo.index, path, value),
    merge: { ...repo.merge, conflicts } };
}

function normalize(action) {
  if (!record(action)) throw new Error('An action must be an object.');
  const type = action.type;
  switch (type) {
    case 'edit': return { type, path: pathName(action.path), content: content(action.content) };
    case 'delete': case 'stage': case 'unstage': return { type, path: pathName(action.path) };
    case 'switch': case 'branch': case 'merge': return { type, name: branchName(action.name) };
    case 'commit': return { type, message: action.message };
    case 'resolve': {
      const { choice } = action;
      if (!['ours', 'theirs', 'manual'].includes(choice)) throw new Error('Resolution must choose ours, theirs, or manual.');
      const result = { type, path: pathName(action.path), choice };
      if (choice === 'manual') result.content = action.content === null ? null : content(action.content);
      return result;
    }
    case 'abort': case 'undo': case 'redo': return { type };
    default: throw new Error(`Unknown action: ${String(type)}`);
  }
}

function perform(repo, action) {
  const { type, path, name } = action;
  if (repo.merge && !['commit', 'resolve', 'abort'].includes(type)) {
    throw new Error('Resolve and commit the pending merge, or abort it.');
  }
  switch (type) {
    case 'edit': {
      const working = updatedFile(repo.working, path, action.content);
      return working === repo.working ? repo : { ...repo, working };
    }
    case 'delete': {
      if (!owns(repo.working, path)) throw new Error('The working file does not exist.');
      return { ...repo, working: updatedFile(repo.working, path, null) };
    }
    case 'stage': {
      if (!owns(repo.working, path) && !owns(repo.index, path)) throw new Error('There is no change at that path to stage.');
      if (get(repo.index, path) === get(repo.working, path)) return repo;
      return { ...repo, index: copyFromTree(repo.index, repo.working, path) };
    }
    case 'unstage': {
      const tree = repo.commits[repo.branches[repo.head]].tree;
      if (get(repo.index, path) === get(tree, path)) return repo;
      return { ...repo, index: copyFromTree(repo.index, tree, path) };
    }
    case 'branch': {
      if (Object.keys(repo.branches).some(existing => existing === name ||
          existing.startsWith(name + '/') || name.startsWith(existing + '/'))) throw new Error('This branch name is already in use.');
      if (Object.keys(repo.branches).length >= maxBranches) throw new Error(`A session may hold up to ${maxBranches} branches.`);
      return { ...repo, branches: { ...repo.branches, [name]: repo.branches[repo.head] } };
    }
    case 'switch': return switchBranch(repo, name);
    case 'merge': return mergeBranch(repo, name);
    case 'resolve': return resolveFile(repo, action);
    case 'commit': {
      if (repo.merge && Object.keys(repo.merge.conflicts).length) throw new Error('Resolve every conflict before committing.');
      return commitIndex(repo, action.message, repo.merge?.theirs);
    }
    case 'abort': {
      if (!repo.merge) throw new Error('There is no pending merge.');
      const headTree = repo.commits[repo.merge.ours].tree;
      return { ...repo, working: headTree, index: headTree, merge: null };
    }
  }
}

export function applyAction(session, input) {
  const action = normalize(input);
  const { initial, repo, past, future } = session;
  if (action.type === 'undo') {
    if (!past.length) return session;
    const entry = past.at(-1);
    return immutable({ initial, repo: entry.repo, past: past.slice(0, -1), future: [...future, { action: entry.action, repo }] });
  }
  if (action.type === 'redo') {
    if (!future.length) return session;
    const entry = future.at(-1);
    return immutable({ initial, repo: entry.repo, past: [...past, { repo, action: entry.action }], future: future.slice(0, -1) });
  }
  const next = perform(repo, action);
  if (repo === next) return session;
  if (past.length >= maxActions) throw new Error(`This session has reached its ${maxActions}-action limit.`);
  return immutable({ initial, repo: next, past: [...past, { repo, action }], future: [] });
}

export function exportSession(session) {
  const actions = [...session.past, ...[...session.future].reverse()].map(entry => entry.action);
  return JSON.stringify({ format: 'branchglass', version: 1, initial: session.initial,
    actions, cursor: session.past.length }, null, 2) + '\n';
}

export function importSession(text) {
  if (typeof text !== 'string' || text.length > 32 * 1024 * 1024) throw new Error('Session JSON is missing or too large.');
  const data = JSON.parse(text);
  if (!record(data) || data.format !== 'branchglass' || data.version !== 1 ||
      !record(data.initial) || !Array.isArray(data.actions) || data.actions.length > maxActions ||
      !Number.isInteger(data.cursor) || data.cursor < 0 || data.cursor > data.actions.length) {
    throw new Error('Invalid BranchGlass v1 session.');
  }
  let session = createSession(data.initial);
  for (const [i, action] of data.actions.entries()) {
    try {
      if (action?.type === 'undo' || action?.type === 'redo') throw new Error('History controls belong in cursor.');
      const next = applyAction(session, action);
      if (session === next) throw new Error('Unexpected empty action.');
      session = next;
    } catch (error) {
      throw new Error(`Invalid session action ${i + 1}: ${error.message}`);
    }
  }
  while (session.past.length > data.cursor) session = applyAction(session, { type: 'undo' });
  return session;
}
