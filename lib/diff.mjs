const defaultCells = 262_144;
const cellLimit = 1_048_576;
const rowLimit = 2_000;
const isEol = code => code === 10 || code === 13;

export function diffTrees(beforeTree, afterTree) {
  beforeTree ??= {};
  afterTree ??= {};
  const paths = [...new Set([...Object.keys(beforeTree), ...Object.keys(afterTree)])].sort();
  const changes = [];
  for (const path of paths) {
    if (!Object.hasOwn(beforeTree, path)) changes.push({ path, status: 'added' });
    else if (!Object.hasOwn(afterTree, path)) changes.push({ path, status: 'deleted' });
    else if (beforeTree[path] !== afterTree[path]) changes.push({ path, status: 'modified' });
  }
  return changes;
}

// A delimiter belongs to its preceding line. A trailing newline therefore
// never creates a second, imaginary blank line.
function forwardLine(source, from, to) {
  let end = from;
  while (end < to && !isEol(source.charCodeAt(end))) end++;
  let next = end;
  if (next < to && source.charCodeAt(next) === 13) next++;
  if (next < to && source.charCodeAt(next) === 10) next++;
  return { text: source.slice(from, end), next };
}

function backwardLine(source, from, to) {
  let end = to;
  if (end > from && source.charCodeAt(end - 1) === 10) end--;
  if (end > from && source.charCodeAt(end - 1) === 13) end--;
  let start = end;
  while (start > from && !isEol(source.charCodeAt(start - 1))) start--;
  return { text: source.slice(start, end), start };
}

function* lines(source, start, end) {
  while (start < end) {
    const line = forwardLine(source, start, end);
    yield line.text;
    start = line.next;
  }
}

function countLines(source, start, end) {
  let count = 0;
  for (const ignored of lines(source, start, end)) count++;
  return count;
}

function eolStyle(text) {
  const styles = [];
  if (/\r\n/u.test(text)) styles.push('CRLF');
  if (/(?:^|[^\r])\n/u.test(text)) styles.push('LF');
  if (/\r(?!\n)/u.test(text)) styles.push('CR');
  return styles.join(' / ');
}

function describeEnding(before, after, only) {
  const messages = [];
  if (only) {
    const oldStyle = eolStyle(before), newStyle = eolStyle(after);
    if (oldStyle && newStyle && oldStyle !== newStyle) messages.push(`行尾从 ${oldStyle} 改为 ${newStyle}。`);
  }
  const oldFinal = isEol(before.charCodeAt(before.length - 1));
  const newFinal = isEol(after.charCodeAt(after.length - 1));
  if (oldFinal !== newFinal) messages.push(newFinal ? '文件末尾新增了换行。' : '文件末尾移除了换行。');
  return messages.join(' ') || (only ? '部分行的换行符发生了变化。' : '');
}

function gap(omittedOld, omittedNew) {
  return { kind: 'gap', oldLine: null, newLine: null, text: '…', omittedOld, omittedNew };
}

// Store both ends of very large change sets without retaining every row.
function boundedOutput() {
  const first = [], tail = [];
  const half = rowLimit / 2;
  let cursor = 0, omittedOld = 0, omittedNew = 0;
  return {
    push(row) {
      if (first.length < half) { first.push(row); return; }
      if (tail.length < half) { tail.push(row); return; }
      const evicted = tail[cursor];
      omittedOld += evicted.kind === 'gap' ? evicted.omittedOld : Number(evicted.oldLine !== null);
      omittedNew += evicted.kind === 'gap' ? evicted.omittedNew : Number(evicted.newLine !== null);
      tail[cursor] = row;
      cursor = (cursor + 1) % half;
    },
    finish() {
      if (!omittedOld && !omittedNew) return { rows: first.concat(tail), rowsTruncated: false };
      const omitted = { ...gap(omittedOld, omittedNew), reason: 'row-limit' };
      return { rows: first.concat(omitted, tail.slice(cursor), tail.slice(0, cursor)), rowsTruncated: true };
    },
  };
}

// Unchanged ranges retain only context next to a change. Even a very large
// common prefix or suffix costs at most two small windows.
function contextWindow(context, output) {
  let first = [], last = [], count = 0;
  return {
    push(row) {
      if (first.length < context) first.push(row);
      if (context) last[count % context] = row;
      count++;
    },
    flush(afterChange, beforeChange) {
      if (!count) return;
      const left = afterChange ? Math.min(context, count) : 0;
      const right = beforeChange ? Math.min(context, count - left) : 0;
      for (let i = 0; i < left; i++) output.push(first[i]);
      const hidden = count - left - right;
      if (hidden) output.push(gap(hidden, hidden));
      for (let i = count - right; i < count; i++) output.push(last[i % context]);
      first = []; last = []; count = 0;
    },
  };
}

// LCS compares contents, including repeated and blank lines. Equal-cost paths
// remove from the old file first, keeping replacements in a stable order.
function compareMiddle(oldLines, newLines, write) {
  const rows = oldLines.length, cols = newLines.length, stride = cols + 1;
  const lcs = new Uint32Array((rows + 1) * stride);
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      const k = i * stride + j;
      lcs[k] = oldLines[i] === newLines[j] ? 1 + lcs[k + stride + 1] : Math.max(lcs[k + stride], lcs[k + 1]);
    }
  }
  let i = 0, j = 0;
  while (i < rows || j < cols) {
    const k = i * stride + j;
    if (i < rows && j < cols && oldLines[i] === newLines[j]) {
      write('context', oldLines[i]);
      i++;
      j++;
    } else if (i < rows && (j === cols || lcs[k + stride] >= lcs[k + 1])) {
      write('remove', oldLines[i++]);
    } else {
      write('add', newLines[j++]);
    }
  }
}

export function diffLines(before, after, { context = 3, maxCells = defaultCells } = {}) {
  if ((before != null && typeof before !== 'string') || (after != null && typeof after !== 'string')) {
    throw new TypeError('File contents must be text or null.');
  }
  if (!Number.isSafeInteger(context) || context < 0 || !Number.isSafeInteger(maxCells) || maxCells < 0) {
    throw new RangeError('Context and matrix budget must be non-negative integers.');
  }
  const oldText = before ?? '', newText = after ?? '';
  const fileStatus = before == null && after != null ? 'added' : before != null && after == null ? 'deleted'
    : oldText === newText ? 'unchanged' : 'modified';
  const result = { rows: [], added: 0, removed: 0, approximate: false, fileStatus,
    lineEndingOnly: false, endingNote: '', rowsTruncated: false };
  if (oldText === newText) return result;

  let a = 0, b = 0, endA = oldText.length, endB = newText.length;
  while (a < endA && b < endB) {
    const x = forwardLine(oldText, a, endA), y = forwardLine(newText, b, endB);
    if (x.text !== y.text) break;
    a = x.next; b = y.next;
  }
  if (a === endA && b === endB) {
    result.lineEndingOnly = true;
    result.endingNote = describeEnding(oldText, newText, true);
    return result;
  }
  while (endA > a && endB > b) {
    const x = backwardLine(oldText, a, endA), y = backwardLine(newText, b, endB);
    if (x.text !== y.text) break;
    endA = x.start; endB = y.start;
  }

  const output = boundedOutput();
  const unchanged = contextWindow(Math.min(context, rowLimit), output);
  let oldLine = 0, newLine = 0, changed = false;
  function write(kind, text) {
    const row = { kind, oldLine: kind === 'add' ? null : ++oldLine,
      newLine: kind === 'remove' ? null : ++newLine, text };
    if (kind === 'context') { unchanged.push(row); return; }
    unchanged.flush(changed, true);
    changed = true;
    if (kind === 'add') result.added++;
    else result.removed++;
    output.push(row);
  }
  for (const text of lines(oldText, 0, a)) write('context', text);
  const oldCount = countLines(oldText, a, endA), newCount = countLines(newText, b, endB);
  const cells = (oldCount + 1) * (newCount + 1);
  if (oldCount && newCount && cells <= Math.min(maxCells, cellLimit) && oldCount + newCount <= 32_768) {
    compareMiddle([...lines(oldText, a, endA)], [...lines(newText, b, endB)], write);
  } else {
    result.approximate = Boolean(oldCount && newCount);
    for (const text of lines(oldText, a, endA)) write('remove', text);
    for (const text of lines(newText, b, endB)) write('add', text);
  }
  for (const text of lines(oldText, endA, oldText.length)) write('context', text);
  unchanged.flush(changed, false);
  result.endingNote = fileStatus === 'modified' ? describeEnding(oldText, newText, false) : '';
  return { ...result, ...output.finish() };
}
