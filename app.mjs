import { applyAction, exportSession, getStatus, importSession } from './lib/git.mjs';
import { lessons, lessonProgress } from './lib/lessons.mjs';
import { renderGraph } from './lib/graph.mjs';
import { diffLines, diffTrees } from './lib/diff.mjs';

const el = (id) => document.getElementById(id);
const node = (tag, text, cls) => {
  const out = document.createElement(tag);
  if (text !== undefined) out.textContent = text;
  if (cls) out.className = cls;
  return out;
};
function button(text, handler) {
  const item = node('button', text);
  item.type = 'button';
  item.addEventListener('click', handler);
  return item;
}
const firstText = (value, limit) => (value.length > limit ? value.slice(0, limit) + '…' : value);
const has = (obj, key) => Object.hasOwn(obj, key);
const state = {
  id: 'merge',
  session: null,
  base: 0,
  selected: null,
  path: null,
  drafts: new Map(),
  form: null,
  pendingFocus: null,
};
const key = (id) => 'branchglass/1/' + id;
const draftKey = (path) => JSON.stringify([state.session.repo.head, path]);

function saveDrafts() {
  try {
    sessionStorage.setItem(key('drafts/' + state.id), JSON.stringify([...state.drafts]));
  } catch {
    notice('本标签页没有足够空间保存草稿。', true);
  }
}

function notice(text, bad = false) {
  const f = el('feedback');
  f.textContent = text;
  f.classList.toggle('error', bad);
}
function persist() {
  try {
    sessionStorage.setItem(key('active'), state.id);
    sessionStorage.setItem(key(state.id), exportSession(state.session));
    saveDrafts();
  } catch {
    notice('浏览器空间不足。请导出进度，以便稍后继续。', true);
  }
}
function startLesson(id, reset = false) {
  const lesson = lessons[id] || lessons.free;
  const initial = lesson.setup();
  let session = initial;
  if (!reset) {
    try {
      const saved = sessionStorage.getItem(key(id));
      if (saved) session = importSession(saved);
    } catch {
      /* A stale exercise opens from its fixture. */
    }
  }
  state.id = id;
  state.session = session;
  state.base = Math.min(session.past.length, initial.past.length);
  state.selected = null;
  state.path = null;
  state.drafts.clear();
  if (!reset) {
    try {
      const rows = JSON.parse(sessionStorage.getItem(key('drafts/' + id)) || '[]');
      if (Array.isArray(rows))
        for (const row of rows) {
          if (Array.isArray(row) && row.length === 2 && row.every((v) => typeof v === 'string'))
            state.drafts.set(row[0], row[1]);
        }
    } catch {
      /* Invalid drafts do not affect the saved model. */
    }
  }
  persist();
  render();
}
function friendly(error) {
  const msg = String(error?.message || error);
  const translations = [
    [/nothing to commit|no staged changes/i, '暂存区没有改动。请先把文件暂存。'],
    [
      /overwrite changes|working tree|requires a clean|clean index|uncommitted/i,
      '先提交或撤销当前修改，再切换或合并分支。',
    ],
    [/already in use/i, '这个分支名已经用过了。'],
    [
      /resolve every conflict|unresolved|merge is in progress|pending merge|during a merge/i,
      '请先解决当前合并中的冲突，或中止合并。',
    ],
    [/branch name/i, '请使用有效分支名，例如 feature/map。'],
    [/file path|invalid path/i, '文件名无效。请填写练习仓库内的相对路径。'],
    [/message/i, '请填写本次提交的说明。'],
  ];
  return translations.find(([pattern]) => pattern.test(msg))?.[1] || msg;
}
function act(action, { focusPath = null, feedback = '' } = {}) {
  try {
    const previous = state.session;
    const next = applyAction(previous, action);
    if (next === previous) {
      notice('当前状态已经是这样。');
      return true;
    }
    state.session = next;
    if (['edit', 'delete', 'resolve'].includes(action.type)) state.drafts.delete(draftKey(action.path));
    if (focusPath) state.path = focusPath;
    state.selected = null;
    render();
    notice(feedback || describe(action));
    persist();
    return true;
  } catch (error) {
    notice(friendly(error), true);
    return false;
  }
}
function describe(a) {
  const what = {
    edit: '保存工作区文件',
    delete: '删除工作区文件',
    stage: '暂存文件',
    unstage: '取消暂存',
    branch: '创建分支',
    switch: '切换分支',
    merge: '合并分支',
    resolve: '解决冲突',
    commit: '新建提交',
    abort: '中止合并',
    undo: '撤销',
    redo: '重做',
  };
  return (what[a.type] || a.type) + ' ' + (a.message || a.path || a.name || '');
}
function showDialog({
  title,
  hint = '',
  label = '',
  choices = null,
  value = '',
  confirm = '确认',
  accept,
}) {
  state.form = accept;
  el('actionTitle').textContent = title;
  el('actionHint').textContent = hint;
  el('actionLabel').textContent = label;
  el('actionLabel').hidden = !label || !!choices;
  el('actionText').hidden = !label || !!choices;
  el('actionText').value = value;
  el('selectLabel').hidden = !choices;
  el('actionSelect').hidden = !choices;
  if (choices) el('actionSelect').replaceChildren(...choices.map((x) => new Option(x, x)));
  el('actionError').textContent = '';
  el('actionConfirm').textContent = confirm;
  el('actionDialog').showModal();
  if (choices) el('actionSelect').focus();
  else if (label) el('actionText').focus();
}
el('actionForm').onsubmit = (e) => {
  e.preventDefault();
  const value = el('actionSelect').hidden ? el('actionText').value : el('actionSelect').value;
  try {
    const ok = state.form?.(value);
    if (ok === false) {
      el('actionError').textContent = el('feedback').textContent;
      return;
    }
    el('actionDialog').close();
  } catch (error) {
    el('actionError').textContent = friendly(error);
  }
};
for (const close of document.querySelectorAll('dialog .close'))
  close.onclick = () => close.closest('dialog').close();

function renderLesson() {
  const lesson = lessons[state.id];
  const progress = lessonProgress(state.id, state.session, state.base);
  el('lessonSkill').textContent = lesson.skill;
  el('lessonTitle').textContent = lesson.title;
  const steps = lesson.steps.map((step, i) => {
    const li = node('li');
    li.classList.toggle('done', progress.flags[i]);
    li.append(node('b', progress.flags[i] ? '✓' : String(i + 1)), document.createTextNode(step.label));
    return li;
  });
  el('steps').replaceChildren(...steps);
  el('lessonHint').textContent = progress.complete
    ? '练习完成。可以检查提交图，或撤销一步重试。'
    : progress.next?.hint || lesson.description;
  const guided = el('guided');
  guided.hidden = !progress.next && !progress.complete;
  if (progress.complete) {
    guided.textContent = '选下一项练习';
    guided.onclick = () => el('lessonsDialog').showModal();
    return;
  }
  if (!progress.next) return;
  guided.textContent = progress.next.cta;
  guided.onclick = () => {
    const step = lessonProgress(state.id, state.session, state.base).next;
    if (step?.action) act(step.action);
    else if (step?.focus) {
      const target = el(step.focus);
      target.scrollIntoView({ block: 'center' });
      target.focus({ preventScroll: true });
    }
  };
}
function showDiff(before, after, parent) {
  const diff = diffLines(before, after);
  const out = node('div', undefined, 'diff');
  out.setAttribute('role', 'group');
  out.setAttribute('aria-label', '文件行差异');
  for (const row of diff.rows) {
    const line = node('div', undefined, row.kind);
    const prefix = { add: '+', remove: '−', gap: '…', context: ' ' }[row.kind];
    line.append(
      node('span', (row.newLine ?? row.oldLine ?? '') + ' ' + prefix),
      document.createTextNode(row.text)
    );
    out.append(line);
  }
  if (diff.endingNote) out.append(node('small', diff.endingNote));
  if (diff.approximate) out.append(node('small', '大文件使用简化对照。'));
  parent.append(out);
}
function drawGraph() {
  const repo = state.session.repo;
  if (!state.selected || !has(repo.commits, state.selected)) state.selected = repo.branches[repo.head];
  const graph = renderGraph(el('graph'), repo, {
    selected: state.selected,
    onSelect: (id) => {
      state.selected = id;
      drawGraph();
    },
  });
  el('graphStats').textContent = graph.nodes.length + ' 次提交';
  const commit = repo.commits[state.selected];
  el('inspectId').textContent = commit.id;
  el('inspectTitle').textContent = commit.message;
  const parents = el('inspectParents');
  parents.replaceChildren();
  if (!commit.parents.length) parents.append('起始提交');
  else {
    parents.append('父提交 ');
    for (const p of commit.parents)
      parents.append(
        button(p, () => {
          state.selected = p;
          drawGraph();
        })
      );
  }
  const prior = repo.commits[commit.parents[0]]?.tree || {};
  const changes = diffTrees(prior, commit.tree);
  const panel = el('inspectDiff');
  panel.replaceChildren();
  if (!changes.length) {
    panel.append(node('small', '相对第一父提交，文件内容相同。'));
    return;
  }
  for (const [i, change] of changes.entries()) {
    const item = node('details');
    item.open = i === 0;
    const info = { added: '新增', deleted: '删除', modified: '修改' };
    item.append(node('summary', info[change.status] + ' · ' + change.path));
    showDiff(prior[change.path] ?? null, commit.tree[change.path] ?? null, item);
    panel.append(item);
  }
}
function chooseFile(path) {
  state.path = path;
  renderFiles();
}
function renderFiles() {
  const repo = state.session.repo;
  const committed = repo.commits[repo.branches[repo.head]].tree;
  const status = getStatus(repo);
  const paths = [
    ...new Set([...Object.keys(repo.working), ...Object.keys(repo.index), ...Object.keys(committed)]),
  ].sort();
  if (!paths.includes(state.path)) state.path = paths[0] || null;
  const files = el('files');
  files.replaceChildren();
  for (const path of paths) {
    const b = button(path, () => chooseFile(path));
    b.classList.toggle('chosen', path === state.path);
    b.setAttribute('aria-pressed', String(path === state.path));
    const marks = [];
    if (status.conflicts.includes(path)) marks.push('冲突');
    if (status.staged.includes(path)) marks.push('已暂存');
    if (status.unstaged.includes(path)) marks.push('有修改');
    if (marks.length) b.append(node('small', marks.join(' / ')));
    files.append(b);
  }
  const path = state.path;
  const textarea = el('textEditor');
  el('pathTitle').textContent = path || '尚无文件';
  const conflict = path && status.conflicts.includes(path);
  textarea.disabled = !path || !!conflict;
  const dirty = !!path && state.drafts.has(draftKey(path));
  textarea.value = path ? (state.drafts.get(draftKey(path)) ?? repo.working[path] ?? '') : '';
  el('fileStatus').textContent = conflict
    ? '请在冲突面板处理'
    : path && !has(repo.working, path)
      ? '工作区已删除'
      : dirty
        ? '编辑未保存'
        : '工作区';
  el('saveEdit').disabled = textarea.disabled || (!dirty && has(repo.working, path));
  el('stageFile').disabled = dirty || !path || !status.unstaged.includes(path) || !!conflict;
  el('unstageFile').disabled = !path || !status.staged.includes(path) || !!conflict;
  el('deleteFile').disabled = !path || !has(repo.working, path) || !!conflict;
  el('commit').disabled =
    (!status.staged.length && !(repo.merge && !status.conflicts.length)) || status.conflicts.length > 0;
}
function renderConflicts() {
  const repo = state.session.repo;
  const panel = el('conflictPanel');
  panel.hidden = !repo.merge;
  const list = el('conflictList');
  list.replaceChildren();
  if (!repo.merge) return;
  const conflicts = Object.entries(repo.merge.conflicts);
  el('conflictHint').textContent = conflicts.length
    ? '同一文件有两种改法。选定内容后，再提交合并。'
    : '所有冲突已解决，可以提交这个合并。';
  for (const [path, versions] of conflicts) {
    const art = node('article');
    art.append(node('strong', path));
    const sides = node('div', undefined, 'sides');
    art.append(sides);
    for (const [choice, title] of [
      ['ours', '当前分支 · ' + repo.head],
      ['theirs', '合入分支 · ' + repo.merge.source],
    ]) {
      const side = node('div', undefined, 'side');
      const content = versions[choice];
      side.append(
        node('b', title),
        node('pre', content === null ? '（该版本删除了文件）' : content),
        button('采用此版本', () => act({ type: 'resolve', path, choice }))
      );
      sides.append(side);
    }
    const custom = node('details');
    custom.append(node('summary', '手动合并两份内容'));
    const area = node('textarea');
    area.value = versions.ours ?? versions.theirs ?? '';
    area.setAttribute('aria-label', '手动合并 ' + path);
    custom.append(
      area,
      button('采用手动内容', () => act({ type: 'resolve', path, choice: 'manual', content: area.value }))
    );
    art.append(custom);
    list.append(art);
  }
}
function render() {
  const repo = state.session.repo;
  renderLesson();
  drawGraph();
  renderFiles();
  renderConflicts();
  const branches = Object.keys(repo.branches).sort();
  el('branchSelect').replaceChildren(...branches.map((x) => new Option(x, x, false, x === repo.head)));
  el('branchSelect').disabled = !!repo.merge;
  el('headName').textContent = repo.head;
  el('chooseMerge').disabled = !!repo.merge || branches.length < 2;
  el('addBranch').disabled = !!repo.merge;
  el('undo').disabled = state.session.past.length <= state.base;
  el('redo').disabled = !state.session.future.length;
  const actions = state.session.past.slice(state.base);
  el('historyCount').textContent = String(actions.length);
  const recent = actions.slice(-30);
  el('history').start = actions.length - recent.length + 1;
  el('history').replaceChildren(...recent.map((x) => node('li', describe(x.action))));
}
el('textEditor').oninput = (e) => {
  if (state.path) {
    const id = draftKey(state.path);
    const dirty = e.target.value !== (state.session.repo.working[state.path] ?? '');
    if (dirty) state.drafts.set(id, e.target.value);
    else state.drafts.delete(id);
    el('saveEdit').disabled = !dirty;
    el('stageFile').disabled = dirty || !getStatus(state.session.repo).unstaged.includes(state.path);
    el('fileStatus').textContent = dirty ? '编辑未保存' : '工作区';
    saveDrafts();
  }
};
el('saveEdit').onclick = () => act({ type: 'edit', path: state.path, content: el('textEditor').value });
el('stageFile').onclick = () => act({ type: 'stage', path: state.path });
el('unstageFile').onclick = () => act({ type: 'unstage', path: state.path });
el('deleteFile').onclick = () => act({ type: 'delete', path: state.path });
el('newFile').onclick = () =>
  showDialog({
    title: '新建练习文件',
    label: '文件名',
    value: '',
    confirm: '新建文件',
    accept: (path) => {
      if (has(state.session.repo.working, path)) throw Error('这个文件已存在。');
      return act({ type: 'edit', path, content: '' }, { focusPath: path });
    },
  });
el('addBranch').onclick = () =>
  showDialog({
    title: '从当前提交新建分支',
    label: '分支名',
    confirm: '创建分支',
    accept: (name) => act({ type: 'branch', name }),
  });
el('branchSelect').onchange = (e) => {
  const name = e.target.value;
  if (!act({ type: 'switch', name })) e.target.value = state.session.repo.head;
};
el('chooseMerge').onclick = () =>
  showDialog({
    title: '合并到 ' + state.session.repo.head,
    hint: '选择要合入的分支。',
    choices: Object.keys(state.session.repo.branches).filter((x) => x !== state.session.repo.head),
    confirm: '合并',
    accept: (name) => act({ type: 'merge', name }),
  });
el('commit').onclick = () => {
  if (act({ type: 'commit', message: el('commitMsg').value })) el('commitMsg').value = '';
};
el('abort').onclick = () => act({ type: 'abort' });
el('undo').onclick = () => act({ type: 'undo' });
el('redo').onclick = () => act({ type: 'redo' });
el('reset').onclick = () =>
  showDialog({
    title: '重置这项练习？',
    hint: '本页将回到这项练习的起点。需要保留当前进度时，可以先导出 JSON。',
    confirm: '重置',
    accept: () => {
      startLesson(state.id, true);
      notice('已回到练习起点。');
    },
  });
el('help').onclick = () => el('helpDialog').showModal();
el('openLessons').onclick = () => el('lessonsDialog').showModal();
for (const [id, lesson] of Object.entries(lessons)) {
  const b = button('', () => {
    el('lessonsDialog').close();
    startLesson(id);
    notice('已打开「' + lesson.title + '」。');
  });
  b.className = 'choice';
  b.append(node('b', lesson.title), node('span', lesson.description));
  el('lessonChoices').append(b);
}
el('saveSession').onclick = () => {
  const url = URL.createObjectURL(
    new Blob([exportSession(state.session)], { type: 'application/json' })
  );
  const a = node('a');
  a.href = url;
  a.download = 'branchglass-' + state.id + '.json';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  notice('练习文件已导出。');
};
el('loadSession').onclick = () => el('sessionFile').click();
el('sessionFile').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    if (file.size > 32 * 1024 * 1024) throw Error('文件超过 32 MiB。');
    const session = importSession(await file.text());
    state.session = session;
    state.id = 'free';
    state.base = 0;
    state.drafts.clear();
    state.selected = null;
    state.path = null;
    render();
    persist();
    notice('已在自由实验中恢复进度。');
  } catch (error) {
    notice('导入失败：' + friendly(error), true);
  }
};
let last = 'merge';
try {
  last = sessionStorage.getItem(key('active')) || last;
} catch {
  /* Private sessions may disable storage. */
}
startLesson(has(lessons, last) ? last : 'merge');
