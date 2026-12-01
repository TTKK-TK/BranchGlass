const departure = '09:00 河渡码头\n';
const ridge = departure + '09:30 北坡观景台\n';
const shelter = ridge + '09:45 松亭避雨点\n';
const radio = '频道：3\n呼号：青瓦\n';
export const draft = '临时提醒：出发前更换电池\n';
export const rescueName = 'rescue-route';

// These Git SHA-1 IDs belong to the fixed author, dates, messages and trees
// recreated by the native Git test. They can be inspected without a browser.
export const commits = Object.freeze(
  [
    ['ce228f8cbcf8186799f675dff432a82f847bc1af', '确定码头集合时间', { 'route.txt': departure }],
    ['b0a3db201560b7a429908e41ee4bc3c2cab9d4cd', '加入北坡观景台', { 'route.txt': ridge }],
    ['99f74553b6db57b14471a7e440f92d9256d10543', '标出松亭避雨点', { 'route.txt': shelter }],
    [
      'fd5f8be5b37b5c2425710368d761310299edbe37',
      '写下电台频道与呼号',
      { 'route.txt': shelter, 'radio.txt': radio },
    ],
  ].map(([id, subject, tree], index, all) =>
    Object.freeze({
      id,
      subject,
      tree: Object.freeze(tree),
      parent: index ? all[index - 1][0] : null,
    }),
  ),
);
const byID = new Map(commits.map((c) => [c.id, c]));
export const base = commits[1].id,
  last = commits[3].id;

function entry(id, reason) {
  return Object.freeze({ id, reason });
}
function state(head, branches, log, worktree, incident) {
  return Object.freeze({
    head,
    branches: Object.freeze(branches),
    log: Object.freeze(log),
    index: byID.get(branches[head]).tree,
    worktree: Object.freeze(worktree),
    incident,
  });
}
function history(current, past = [], future = []) {
  return Object.freeze({ current, past: Object.freeze(past), future: Object.freeze(future) });
}
export function begin() {
  const top = byID.get(last).tree;
  const log = commits
    .map((c, i) => entry(c.id, (i ? 'commit: ' : 'commit (initial): ') + c.subject))
    .reverse();
  return history(state('main', { main: last }, log, { ...top, 'radio.txt': radio + draft }, false));
}
export function resolveRevision(repo, text) {
  const target = typeof text === 'string' ? text.trim() : '';
  if (target === 'HEAD') return repo.branches[repo.head];
  if (Object.hasOwn(repo.branches, target)) return repo.branches[target];
  const ordinal = /^HEAD@\{(0|[1-9]\d*)\}$/.exec(target);
  if (ordinal && repo.log[Number(ordinal[1])]) return repo.log[Number(ordinal[1])].id;
  if (/^[\da-f]{4,40}$/i.test(target)) {
    const found = commits.filter((c) => c.id.startsWith(target.toLowerCase()));
    if (found.length === 1) return found[0].id;
  }
  throw new Error('找不到这个位置。可填提交编号、分支名或表格里的 HEAD@{序号}。');
}
export function ancestors(id) {
  const reachable = new Set();
  while (id && byID.has(id)) {
    reachable.add(id);
    id = byID.get(id).parent;
  }
  return reachable;
}
export function visibleCommits(repo, includeReflog = false) {
  const ids = new Set();
  const tips = [
    ...Object.values(repo.branches),
    ...(includeReflog ? repo.log.map((item) => item.id) : []),
  ];
  for (const tip of tips) for (const id of ancestors(tip)) ids.add(id);
  return commits.filter((c) => ids.has(c.id)).reverse();
}
export function assess(repo) {
  const reachable = ancestors(repo.branches[rescueName]);
  const recovered = commits.slice(2).filter((c) => reachable.has(c.id)).length;
  const onRescue = repo.head === rescueName;
  const matches =
    onRescue &&
    Object.keys(byID.get(last).tree).every((k) => repo.worktree[k] === byID.get(last).tree[k]);
  return {
    recovered,
    onRescue,
    matches,
    complete: repo.incident && repo.branches.main === base && recovered === 2 && matches,
  };
}
export function step(session, action) {
  const { current: r, past, future } = session;
  if (action.type === 'undo')
    return past.length ? history(past.at(-1), past.slice(0, -1), [r, ...future]) : session;
  if (action.type === 'redo')
    return future.length ? history(future[0], [...past, r], future.slice(1)) : session;
  let next;
  switch (action.type) {
    case 'accident':
      if (r.incident) throw new Error('本轮练习已经回退过。');
      next = state(
        'main',
        { main: base },
        [entry(base, 'reset: moving to HEAD~2'), ...r.log],
        byID.get(base).tree,
        true,
      );
      break;
    case 'branch': {
      if (!r.incident) throw new Error('先模拟回退，再建立找回分支。');
      if (Object.hasOwn(r.branches, rescueName))
        throw new Error('找回分支已经存在。可以撤销后重新选择。');
      const id = resolveRevision(r, action.target);
      next = state(r.head, { ...r.branches, [rescueName]: id }, r.log, r.worktree, true);
      break;
    }
    case 'switch': {
      if (!Object.hasOwn(r.branches, action.name)) throw new Error('这个分支尚未建立。');
      if (action.name === r.head) return session;
      const id = r.branches[action.name];
      next = state(
        action.name,
        r.branches,
        [entry(id, 'checkout: moving from ' + r.head + ' to ' + action.name), ...r.log],
        byID.get(id).tree,
        r.incident,
      );
      break;
    }
    default:
      throw new Error('练习没有这个操作。');
  }
  return history(next, [...past.slice(-63), r]);
}
