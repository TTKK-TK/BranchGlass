import { applyAction, createSession, getStatus, isAncestor } from './git.mjs';

const itinerary = '集合地点.txt';
const mapFile = '路线.txt';

function saved(session, path, content, message) {
  for (const action of [
    { type: 'edit', path, content },
    { type: 'stage', path },
    { type: 'commit', message },
  ]) {
    session = applyAction(session, action);
  }
  return session;
}
function tip(repo, name = repo.head) {
  return repo.commits[repo.branches[name]];
}
function tripMerged(s) {
  return isAncestor(s.repo, s.repo.branches['field-trip'], s.repo.branches.main);
}

export const lessons = {
  merge: {
    title: '两条分支改了同一行',
    skill: '解决合并冲突',
    description: '主分支把集合点改到图书馆，同学在 field-trip 上改成了操场。试着把两份安排合在一起。',
    setup() {
      let session = createSession({ [itinerary]: '集合地点：东门', [mapFile]: '从宿舍出发' });
      session = applyAction(session, { type: 'branch', name: 'field-trip' });
      session = saved(session, itinerary, '集合地点：图书馆', '主线：改到图书馆');
      session = applyAction(session, { type: 'switch', name: 'field-trip' });
      session = saved(session, itinerary, '集合地点：操场', '采风组：改到操场');
      return applyAction(session, { type: 'switch', name: 'main' });
    },
    steps: [
      {
        label: '合并分支',
        done: (s) => tripMerged(s) || s.repo.merge?.source === 'field-trip',
        hint: '先把 field-trip 合并进当前分支 main。',
        cta: '合并 field-trip',
        action: { type: 'merge', name: 'field-trip' },
      },
      {
        label: '选择文件内容',
        done: (s) =>
          tripMerged(s) ||
          (s.repo.merge?.source === 'field-trip' && getStatus(s.repo).conflicts.length === 0),
        hint: '比较两份集合安排，在冲突面板选一份，也可以自己写一个地点。',
        cta: '查看冲突',
        focus: 'conflictPanel',
      },
      {
        label: '提交合并',
        done: (s) => tripMerged(s) && !s.repo.merge,
        hint: '地点已选好。提交后，图上会出现一个连接两边的合并节点。',
        cta: '提交合并',
        action: { type: 'commit', message: '合并采风集合安排' },
      },
    ],
  },
  staging: {
    title: '只提交已经选好的修改',
    skill: '工作区与暂存区',
    description: '两份文件都改了，这次只想交路线。看清工作区和暂存区各自装了什么。',
    setup() {
      let session = createSession({ [mapFile]: '东门 → 北门', [itinerary]: '九点集合' });
      session = applyAction(session, { type: 'edit', path: mapFile, content: '东门 → 图书馆 → 北门' });
      return applyAction(session, { type: 'edit', path: itinerary, content: '十点集合' });
    },
    steps: [
      {
        label: '暂存路线',
        done: (s) => s.repo.index[mapFile] === '东门 → 图书馆 → 北门',
        hint: '把路线.txt 放进暂存区，让另一份修改留在工作区。',
        cta: '暂存路线.txt',
        action: { type: 'stage', path: mapFile },
      },
      {
        label: '提交已暂存内容',
        done: (s) =>
          tip(s.repo).tree[mapFile] === '东门 → 图书馆 → 北门' &&
          tip(s.repo).tree[itinerary] === '九点集合' &&
          getStatus(s.repo).unstaged.includes(itinerary),
        hint: '提交暂存区，然后在最新的提交里核对，集合地点应保留九点。',
        cta: '提交路线',
        action: { type: 'commit', message: '把图书馆加入路线' },
      },
    ],
  },
  forward: {
    title: '让主分支追上新路线',
    skill: '快进合并',
    description: 'route 分支已经多了两次提交，main 仍在起点。合并时看 main 的标签如何移动。',
    setup() {
      let session = createSession({ [mapFile]: '出发' });
      session = applyAction(session, { type: 'branch', name: 'route' });
      session = applyAction(session, { type: 'switch', name: 'route' });
      session = saved(session, mapFile, '出发 → 书店', '加上书店');
      session = saved(session, mapFile, '出发 → 书店 → 河岸', '加上河岸');
      return applyAction(session, { type: 'switch', name: 'main' });
    },
    steps: [
      {
        label: '合并 route',
        done: (s) =>
          s.repo.branches.main === s.repo.branches.route &&
          tip(s.repo, 'main').tree[mapFile] === '出发 → 书店 → 河岸',
        hint: '合并 route，观察提交节点的数量和 main 的位置。',
        cta: '快进合并 route',
        action: { type: 'merge', name: 'route' },
      },
    ],
  },
  free: {
    title: '自由实验',
    skill: '自由操作',
    description: '从一份文件出发，自由修改、暂存、提交、建分支和合并。',
    setup: () => createSession({ 'README.md': '# 我的练习仓库\n' }),
    steps: [],
  },
};

export function lessonProgress(id, session, baseline) {
  const lesson = lessons[id] || lessons.free;
  const flags = lesson.steps.map((step) => Boolean(step.done(session, baseline)));
  const nextIndex = flags.findIndex((value) => !value);
  return {
    flags,
    next: nextIndex < 0 ? null : lesson.steps[nextIndex],
    complete: flags.length > 0 && nextIndex < 0,
  };
}
