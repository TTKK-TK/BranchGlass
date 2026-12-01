import { ancestors, assess, begin, commits, last, rescueName, step, visibleCommits } from './model.mjs';

const el = (id) => document.getElementById(id);
const short = (id) => id.slice(0, 7);
let session = begin(),
  chosen = last,
  chosenLog = null;

function node(tag, text, className) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}
function announce(text, error = false) {
  el('message').textContent = text;
  el('message').classList.toggle('error', error);
}
function files(container, tree) {
  const list = Object.entries(tree).sort(([a], [b]) => a.localeCompare(b));
  container.replaceChildren(
    ...list.map(([name, body]) => {
      const file = node('div', undefined, 'file');
      file.append(node('code', name), node('pre', body.trimEnd()));
      return file;
    }),
  );
}
function choose(id, n = null) {
  chosen = id;
  chosenLog = n;
  el('target').value = id;
  el('command').textContent = 'git ls-tree --name-only ' + short(id);
  paint();
  announce(
    n === null
      ? '已选提交 ' + short(id) + '。'
      : 'HEAD@{' + n + '} 当时指向 ' + short(id) + '，起点栏已填入这个固定编号。',
  );
}
function graph(r) {
  const displayed = visibleCommits(r, el('includeLog').checked);
  const branchReachable = new Set(Object.values(r.branches).flatMap((tip) => [...ancestors(tip)]));
  el('graphCount').textContent = displayed.length + ' 个提交';
  el('graph').replaceChildren(
    ...displayed.map((c) => {
      const li = node('li'),
        button = node('button'),
        here = r.branches[r.head] === c.id;
      li.classList.toggle('active', here);
      button.id = 'g-' + c.id;
      button.setAttribute('aria-pressed', String(chosen === c.id));
      button.append(node('code', short(c.id)), node('span', c.subject));
      for (const [name, id] of Object.entries(r.branches)) {
        if (id === c.id) button.append(node('span', name === r.head ? 'HEAD → ' + name : name, 'ref'));
      }
      if (!branchReachable.has(c.id)) button.append(node('span', '仅记录可见', 'ref reflogOnly'));
      button.onclick = () => choose(c.id);
      li.append(button);
      return li;
    }),
  );
}
function log(r) {
  el('log').replaceChildren(
    ...r.log.slice(0, 24).map((entry, n) => {
      const li = node('li'),
        button = node('button');
      button.id = 'log-' + n;
      button.setAttribute('aria-pressed', String(chosenLog === n));
      button.append(
        node('code', 'HEAD@{' + n + '}'),
        node('code', short(entry.id)),
        node('small', entry.reason),
      );
      button.onclick = () => choose(entry.id, n);
      li.append(button);
      return li;
    }),
  );
}
function paint() {
  const active = document.activeElement?.id,
    r = session.current,
    progress = assess(r);
  const created = Object.hasOwn(r.branches, rescueName),
    c = commits.find((c) => c.id === chosen);
  graph(r);
  log(r);
  el('selectedID').textContent = short(c.id);
  el('selectedID').title = c.id;
  el('selectedSubject').textContent = c.subject;
  el('targetHint').hidden = el('target').value !== c.id;
  el('targetHint').querySelector('span').textContent =
    c.subject + ' · ' + Object.keys(c.tree).sort().join('、');
  files(el('snapshot'), c.tree);
  files(el('worktree'), r.worktree);
  const dirty = Object.keys(r.worktree).filter((k) => r.worktree[k] !== r.index[k]);
  el('workBranch').textContent = 'HEAD → ' + r.head;
  el('workStatus').textContent = dirty.length
    ? '未暂存：' + dirty.join('、') + '。最后一行还没有进入提交。'
    : '工作区和暂存区都与当前提交一致。';
  el('undo').disabled = !session.past.length;
  el('redo').disabled = !session.future.length;
  el('accident').disabled = r.incident;
  el('branch').disabled = !r.incident || created;
  el('verify').disabled = !r.incident;
  el('main').disabled = r.head === 'main';
  el('rescue').disabled = !created || r.head === rescueName;
  if (!r.incident) {
    el('stepTitle').textContent = '先看出发前的文件';
    el('hint').textContent = 'radio.txt 的频道和呼号已经提交，最后一行“更换电池”还只是草稿。';
    el('resultTitle').textContent = '等待模拟回退';
    el('resultDetail').textContent = '目标是保住避雨点和电台清单，同时让 main 留在回退后的位置。';
  } else {
    el('stepTitle').textContent = !created
      ? '在移动记录里找到回退前的位置'
      : progress.complete
        ? '两次提交都找回来了'
        : progress.recovered === 2
          ? '切到找回分支核对文件'
          : '这个分支还缺提交';
    el('hint').textContent = !created
      ? '点开 reset 之前的一条记录，看看快照里是否同时有避雨点和电台清单，再建立找回分支。'
      : progress.complete
        ? '现在可以切回 main，再观察 HEAD@{1} 指向哪里。'
        : progress.recovered === 2
          ? '分支已指向旧提交。切换到 rescue-route，让工作区加载它的路线与清单。'
          : '检查快照是否同时包含两份改动；可以撤销切换和建分支，再选一个起点。';
    el('resultTitle').textContent = progress.recovered + ' / 2 个提交已由 rescue-route 保住';
    el('resultDetail').textContent = progress.complete
      ? 'main 仍在北坡观景台。找回分支里有松亭避雨点和电台呼号“青瓦”。'
      : progress.onRescue
        ? '核对下面的工作区，看看哪份内容还缺。'
        : '当前工作区位于 ' + r.head + '。';
  }
  if (active && /^(?:g-|log-)/.test(active)) el(active)?.focus({ preventScroll: true });
}
function execute(action, message) {
  try {
    session = step(session, action);
    const commands = {
      accident: 'git reset --hard HEAD~2',
      branch: 'git branch ' + rescueName + ' ' + short(session.current.branches[rescueName] ?? last),
      switch: 'git switch ' + session.current.head,
      undo: '模拟器撤销',
      redo: '模拟器重做',
    };
    el('command').textContent = commands[action.type];
    chosen = session.current.branches[session.current.head];
    chosenLog = null;
    el('target').value = '';
    paint();
    announce(message);
  } catch (e) {
    announce(e.message, true);
  }
}
el('accident').onclick = () => execute({ type: 'accident' }, 'main 已回退两步，工作区已换回旧路线。');
el('includeLog').onchange = paint;
el('target').oninput = () => {
  el('targetHint').hidden = true;
};
el('restore').onsubmit = (e) => {
  e.preventDefault();
  if (!el('branch').disabled)
    execute({ type: 'branch', target: el('target').value }, '已建立 rescue-route。HEAD 仍在 main。');
};
el('main').onclick = () => execute({ type: 'switch', name: 'main' }, '已切回 main。HEAD 记录多了一条。');
el('rescue').onclick = () =>
  execute({ type: 'switch', name: rescueName }, '已切到 rescue-route。HEAD 记录多了一条。');
el('undo').onclick = () => execute({ type: 'undo' }, '已撤销上一步模拟，移动记录也回到当时的状态。');
el('redo').onclick = () => execute({ type: 'redo' }, '已重做上一步模拟。');
el('verify').onclick = () => {
  const p = assess(session.current);
  announce(
    p.complete
      ? '核对通过：route.txt 有松亭避雨点，radio.txt 有频道 3 和呼号青瓦。更换电池的草稿没有进入提交。'
      : p.recovered === 2
        ? '两个提交都已保住，请切到 rescue-route 核对工作区。'
        : '找回分支目前保住 ' + p.recovered + ' 次提交；目标是两次。',
    !p.complete,
  );
};
for (const id of ['graph', 'log']) {
  el(id).onkeydown = (e) => {
    const buttons = [...el(id).querySelectorAll('button')],
      here = buttons.indexOf(document.activeElement);
    if (here < 0 || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const index =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? buttons.length - 1
          : Math.max(0, Math.min(buttons.length - 1, here + (e.key === 'ArrowDown' ? 1 : -1)));
    buttons[index].focus();
  };
}
paint();
