#!/usr/bin/env node
import { createReadStream } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { applyAction, getStatus, importSession } from '../lib/git.mjs';
import { layoutGraph } from '../lib/graph.mjs';

const formats = ['summary', 'json', 'commands', 'dot'];
const usage = `Usage: node tools/replay.mjs [--format summary|json|commands|dot] [--at N] session.json
       node tools/replay.mjs --at 0 - < session.json

Inspect a saved BranchGlass session. Step 0 is its initial commit; the default
is the saved undo cursor. Use '-' for standard input. Output goes to stdout.
No Git commands are executed. See docs/REPLAY.md for examples.
`;

// Avoid printing terminal control characters or invisible direction overrides
// from a user-provided commit label. JSON escapes also work in diagnostics.
const invisible = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu;
const visible = text => text.replace(invisible, ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
const display = value => visible(JSON.stringify(value));

function position(session, step) {
  const size = session.past.length + session.future.length;
  if (step === undefined) return session;
  if (!Number.isSafeInteger(step) || step < 0 || step > size) throw new RangeError(`--at must be an integer between 0 and ${size}.`);
  while (session.past.length !== step) {
    session = applyAction(session, { type: step < session.past.length ? 'undo' : 'redo' });
  }
  return session;
}

function statusReport(session) {
  const { repo } = session;
  const id = repo.branches[repo.head];
  const head = repo.commits[id];
  return {
    step: session.past.length, totalSteps: session.past.length + session.future.length,
    branch: repo.head, head: { id, parents: head.parents, message: head.message },
    branches: Object.fromEntries(Object.entries(repo.branches).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)),
    commitCount: Object.keys(repo.commits).length,
    status: getStatus(repo),
    merge: repo.merge ? { source: repo.merge.source, base: repo.merge.base, ours: repo.merge.ours, theirs: repo.merge.theirs } : null,
  };
}

function summary(session) {
  const state = statusReport(session);
  const lines = [
    `BranchGlass · step ${state.step} of ${state.totalSteps}`,
    `Branch: ${display(state.branch)}`,
    `HEAD: ${state.head.id}  ${display(state.head.message)}`,
    `Commits: ${state.commitCount} · Branches: ${Object.keys(state.branches).length}`,
  ];
  if (state.merge) lines.push(`Merge in progress: ${display(state.merge.source)} into ${display(state.branch)}`);
  for (const [name, paths] of Object.entries(state.status)) {
    lines.push(`${name}: ${paths.length ? paths.map(display).join(', ') : '—'}`);
  }
  return lines.join('\n') + '\n';
}

// POSIX shell quoting for a reference transcript. If a label includes control
// characters, encode its bytes with POSIX printf instead of emitting raw ESCs.
function sh(text) {
  if (text.match(invisible)) {
    const octal = [...Buffer.from(text)].map(byte => '\\0' + byte.toString(8).padStart(3, '0')).join('');
    return '"$(printf \'%b\' \'' + octal + '\')"';
  }
  return "'" + text.replaceAll("'", "'\\''") + "'";
}

function referenceAction(before, after, action) {
  const file = action.path === undefined ? null : sh(action.path);
  const add = `git --literal-pathspecs add -- ${file}`;
  const remove = `git --literal-pathspecs rm -- ${file}`;
  switch (action.type) {
    case 'edit': return [`# Editor: edit ${display(action.path)}. File contents omitted.`];
    case 'delete': return [`# Working tree: delete ${display(action.path)} without staging it.`];
    case 'stage': return [add];
    case 'unstage': return [`git --literal-pathspecs restore --staged -- ${file}`];
    case 'branch': return [`git branch -- ${sh(action.name)}`];
    case 'switch': return [`git switch -- ${sh(action.name)}`];
    case 'commit': return [`git commit -m ${sh(action.message.trim())}`];
    case 'abort': return ['git merge --abort'];
    case 'merge': {
      const source = sh(action.name);
      if (after.merge) return [
        `git merge --no-ff --no-commit -- ${source}`,
        '# Lab: whole-file conflict. Real Git may merge non-overlapping lines automatically.',
      ];
      const tip = after.branches[after.head];
      if (tip === before.branches[action.name]) return [`git merge --ff-only -- ${source}`];
      return [`git merge --no-edit -m ${sh(after.commits[tip].message)} -- ${source}`];
    }
    case 'resolve': {
      const versions = before.merge.conflicts[action.path];
      const value = action.choice === 'manual' ? action.content : versions[action.choice];
      if (value === null) return [remove];
      if (action.choice === 'manual') return [`# Editor: write the resolution for ${display(action.path)}. File contents omitted.`, add];
      return [`git --literal-pathspecs checkout --${action.choice} -- ${file}`, add];
    }
    default: throw new Error('Unsupported action in validated replay.');
  }
}

function commands(session) {
  const lines = [
    '# BranchGlass reference transcript (POSIX shell notation). Nothing is executed.',
    '# Step 0: the lab starts with an Initial commit and the supplied files.',
  ];
  for (const [i, entry] of session.past.entries()) {
    const after = session.past[i + 1]?.repo ?? session.repo;
    lines.push('', `# Step ${i + 1} · ${entry.action.type}`, ...referenceAction(entry.repo, after, entry.action));
  }
  return lines.join('\n') + '\n';
}

function dotString(text) {
  // DOT supports quoted text and HTML labels. Always choose a quoted string
  // and escape literal backslashes (including Graphviz substitutions such as \N).
  const safe = visible(text);
  return '"' + safe.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
}

function dot(session) {
  const graph = layoutGraph(session.repo);
  const lines = ['digraph BranchGlass {', '  rankdir=LR;', '  node [shape=box];'];
  for (const node of graph.nodes) {
    const badges = node.badges.map(badge => badge.label);
    const label = [node.shortId, node.message, ...badges].join(' | ');
    lines.push(`  c${node.id} [label=${dotString(label)}${node.isHead ? ', peripheries=2' : ''}];`);
  }
  for (const edge of graph.edges) {
    lines.push(`  c${edge.parent} -> c${edge.child}${edge.firstParent ? '' : ' [style=dashed]'};`);
  }
  lines.push('}');
  return lines.join('\n') + '\n';
}

export function renderReplay(text, { at, format = 'summary' } = {}) {
  if (!formats.includes(format)) throw new Error(`--format must be one of ${formats.join(', ')}.`);
  const session = position(importSession(text), at);
  if (format === 'summary') return summary(session);
  if (format === 'commands') return commands(session);
  if (format === 'dot') return dot(session);
  // Preserve JSON formatting newlines, escaping controls only inside strings.
  return JSON.stringify(statusReport(session), null, 2).replace(/[\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu, visible) + '\n';
}

async function readInput(file, input) {
  const stream = file === '-' ? input : createReadStream(file);
  const chunks = [];
  let bytes = 0;
  try {
    for await (const chunk of stream) {
      const block = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += block.length;
      if (bytes > 64 * 1024 * 1024) throw new Error('Session input exceeds 64 MiB.');
      chunks.push(block);
    }
  } catch (error) {
    if (error.code) throw new Error(`Cannot read session input (${error.code}).`);
    throw error;
  }
  const buffer = Buffer.concat(chunks, bytes);
  const encoding = buffer[0] === 0xff && buffer[1] === 0xfe ? 'utf16le' : 'utf8';
  return buffer.toString(encoding).replace(/^\uFEFF/u, '');
}

export async function replay(argv, input = process.stdin) {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true, options: {
      help: { type: 'boolean', short: 'h' }, at: { type: 'string' },
      format: { type: 'string', default: 'summary' },
    },
  });
  if (values.help) return usage;
  if (positionals.length > 1 || (!positionals.length && input.isTTY)) throw new Error('Supply one session file, or "-" for stdin.');
  if (values.at !== undefined && !/^(?:0|[1-9]\d*)$/u.test(values.at)) throw new Error('--at must be a non-negative integer.');
  if (!formats.includes(values.format)) throw new Error(`--format must be one of ${formats.join(', ')}.`);
  const text = await readInput(positionals[0] ?? '-', input);
  if (!text.trim()) throw new Error('Session input is empty.');
  return renderReplay(text, { at: values.at === undefined ? undefined : Number(values.at), format: values.format });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.stdout.write(await replay(process.argv.slice(2)));
  } catch (error) {
    process.stderr.write(`branchglass replay: ${visible(error.message)}\n`);
    process.exitCode = 1;
  }
}
