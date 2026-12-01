import test from 'node:test';
import assert from 'node:assert/strict';
import { diffLines, diffTrees } from '../lib/diff.mjs';

test('tree changes are sorted, distinguish empty files, and ignore unchanged paths', () => {
  const before = { z: '', old: 'x', same: 'v', '文件': 'a\n' };
  const after = { same: 'v', 'a/empty': '', '文件': 'a\r\n' };
  assert.deepEqual(diffTrees(before, after), [
    { path: 'a/empty', status: 'added' }, { path: 'old', status: 'deleted' },
    { path: 'z', status: 'deleted' }, { path: '文件', status: 'modified' },
  ]);
  assert.deepEqual(diffTrees({}, { constructor: '' }), [{ path: 'constructor', status: 'added' }]);
  assert.deepEqual(diffTrees(null, { README: '' }), [{ path: 'README', status: 'added' }]);
});

test('missing, empty and blank files produce different statuses or counts', () => {
  for (const [a, b, expected] of [[null, null, 'unchanged'], ['', '', 'unchanged'],
    [null, '', 'added'], ['', undefined, 'deleted']]) {
    assert.equal(diffLines(a, b).fileStatus, expected);
    assert.deepEqual(diffLines(a, b).rows, []);
  }
  const blank = diffLines(null, '\n');
  assert.equal(blank.added, 1);
  assert.deepEqual(blank.rows[0], { kind: 'add', oldLine: null, newLine: 1, text: '' });
  assert.equal(diffLines('first\n\n', null).removed, 2);
  assert.equal(diffLines('', 'a\nb\n').added, 2);
});

test('LF, CRLF, CR, mixed endings and final newline changes produce explicit notes', () => {
  for (const [before, after] of [['a\r\nb\r\n', 'a\nb\n'], ['a\rb', 'a\r\nb'],
    ['a\nb\r\n', 'a\r\nb\n'], ['a', 'a\n'], ['a\r\n', 'a']]) {
    const diff = diffLines(before, after);
    assert.equal(diff.lineEndingOnly, true);
    assert.equal(diff.added + diff.removed, 0);
    assert.ok(diff.endingNote.length > 0);
    assert.deepEqual(diff.rows, []);
  }
  assert.match(diffLines('A\r\nB\r\n', 'A\nB\n').endingNote, /CRLF.*LF/u);
  assert.match(diffLines('A', 'B\n').endingNote, /末尾新增/u);
  const extraBlank = diffLines('a\n', 'a\n\n');
  assert.equal(extraBlank.lineEndingOnly, false);
  assert.deepEqual(extraBlank.rows.at(-1), { kind: 'add', oldLine: null, newLine: 2, text: '' });
});

test('repeated lines find a minimal edit and both files can be reconstructed', () => {
  const before = 'p\nx\nx\ny\nq', after = 'p\nx\ny\nx\nq';
  const d = diffLines(before, after, { context: 10 });
  assert.equal(d.added, 1); assert.equal(d.removed, 1);
  assert.equal(d.approximate, false);
  assert.deepEqual(d.rows.filter(r => r.kind !== 'add').map(r => r.text), before.split('\n'));
  assert.deepEqual(d.rows.filter(r => r.kind !== 'remove').map(r => r.text), after.split('\n'));
  assert.deepEqual(diffLines(before, after, { context: 10 }), d);
});

test('small repeated-line cases match an independent minimum edit-distance oracle', () => {
  const words = Array.from({ length: 31 }, (_, i) => (i + 1).toString(2).slice(1).split(''));
  function distance(a, b) {
    let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) {
        next[j] = a[i - 1] === b[j - 1] ? previous[j - 1] : 1 + Math.min(next[j - 1], previous[j]);
      }
      previous = next;
    }
    return previous[b.length];
  }
  for (const a of words) {
    for (const b of words) {
      const d = diffLines(a.join('\n'), b.join('\n'), { context: 10 });
      assert.equal(d.added + d.removed, distance(a, b));
      if (d.fileStatus === 'unchanged') continue;
      assert.deepEqual(d.rows.filter(r => r.oldLine !== null).map(r => r.text), a);
      assert.deepEqual(d.rows.filter(r => r.newLine !== null).map(r => r.text), b);
    }
  }
});

test('hunks keep boundary context and gaps account for the hidden source lines', () => {
  const a = Array.from({ length: 14 }, (_, i) => 'line-' + (i + 1));
  const b = [...a]; b[3] = 'change-4'; b[10] = 'change-11';
  const d = diffLines(a.join('\n'), b.join('\n'), { context: 1 });
  assert.deepEqual(d.rows.filter(r => r.kind === 'context').map(r => r.oldLine), [3, 5, 10, 12]);
  assert.deepEqual(d.rows.filter(r => r.kind === 'gap').map(r => r.omittedOld), [2, 4, 2]);
  assert.deepEqual(d.rows.filter(r => r.kind === 'add').map(r => r.newLine), [4, 11]);
  assert.deepEqual(d.rows.filter(r => r.kind === 'remove').map(r => r.oldLine), [4, 11]);
  assert.ok(diffLines(a.join('\n'), b.join('\n'), { context: 0 }).rows.every(r => r.kind !== 'context'));
});

test('an exhausted comparison budget keeps shared ends and reports a reproducible approximation', () => {
  const a = 'top\nA\nshared inside\nB\nend', b = 'top\nC\nshared inside\nD\nend';
  const d = diffLines(a, b, { maxCells: 0 });
  assert.equal(d.approximate, true);
  assert.equal(d.added, 3); assert.equal(d.removed, 3);
  assert.deepEqual(d.rows.filter(r => r.kind !== 'remove').map(r => r.text), b.split('\n'));
  assert.deepEqual(d, diffLines(a, b, { maxCells: 0 }));
  assert.equal(diffLines(null, b, { maxCells: 0 }).approximate, false);
});

test('large files retain both ends and accurate change counts under the display limit', () => {
  const old = Array.from({ length: 12_000 }, (_, i) => 'old-' + i);
  const fresh = old.map(s => s.replace('old', 'new'));
  const d = diffLines(old.join('\n'), fresh.join('\n'));
  assert.equal(d.approximate, true); assert.equal(d.rowsTruncated, true);
  assert.equal(d.added, 12_000); assert.equal(d.removed, 12_000);
  assert.ok(d.rows.length <= 2_001);
  assert.equal(d.rows[0].text, 'old-0');
  assert.equal(d.rows.at(-1).text, 'new-11999');
  const gap = d.rows.find(r => r.reason === 'row-limit');
  assert.equal(gap.omittedOld + d.rows.filter(r => r.oldLine !== null).length, old.length);
  assert.equal(gap.omittedNew + d.rows.filter(r => r.newLine !== null).length, fresh.length);
  const single = [...old]; single[6000] = 'replacement';
  const precise = diffLines(old.join('\r\n'), single.join('\n'));
  assert.equal(precise.approximate, false);
  assert.equal(precise.added, 1); assert.equal(precise.removed, 1);
  assert.equal(precise.rows.length, 10);
});
