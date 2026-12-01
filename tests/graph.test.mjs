import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutGraph } from '../lib/graph.mjs';

function fixture() {
  const commit = (id, parents) => ({ id, parents, message: '提交 ' + id, tree: {} });
  return {
    head: 'main',
    branches: { main: 'm', feature: 'f' },
    commits: Object.fromEntries([['r', []], ['a', ['r']], ['f', ['r']], ['m', ['a', 'f']],
      ['lost-root', []], ['lost-tip', ['lost-root']]].map(([id, ps]) => [id, commit(id, ps)])),
  };
}

test('merge retains both parents, main first-parent lineage and distinct branch lanes', () => {
  const graph = layoutGraph(fixture());
  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  assert.equal(graph.headId, 'm');
  assert.deepEqual([...byId].filter(([, n]) => n.isHead).map(([id]) => id), ['m']);
  assert.equal(byId.get('a').lane, byId.get('r').lane);
  assert.equal(byId.get('m').lane, byId.get('a').lane);
  assert.notEqual(byId.get('f').lane, byId.get('a').lane);
  assert.deepEqual(byId.get('m').refs, ['main']);
  assert.deepEqual(byId.get('f').refs, ['feature']);
  assert.deepEqual(graph.edges.filter(e => e.child === 'm').map(e => [e.parent, e.firstParent]), [['a', true], ['f', false]]);
  assert.match(graph.edges.find(e => e.parent === 'f').path, / C /u);
  for (const e of graph.edges) assert.ok(byId.get(e.parent).x < byId.get(e.child).x);
});

test('explicit inspection reveals a detached commit and ancestors, and showUnreachable reveals all', () => {
  const repo = fixture();
  assert.equal(layoutGraph(repo).nodes.length, 4);
  const seen = dest => new Set(dest.nodes.map(n => n.id));
  assert.deepEqual(seen(layoutGraph(repo, { selected: 'lost-root' })), new Set(['r', 'f', 'a', 'm', 'lost-root']));
  assert.deepEqual(seen(layoutGraph(repo, { selected: 'lost-tip' })), new Set(Object.keys(repo.commits)));
  assert.deepEqual(seen(layoutGraph(repo, { showUnreachable: true })), new Set(Object.keys(repo.commits)));
  repo.head = 'lost-tip';
  const graph = layoutGraph(repo);
  assert.ok(graph.nodes.find(n => n.id === 'lost-tip').badges.some(b => b.head && b.label === 'HEAD'));
});

test('independent roots and octopus merges keep stable node positions irrespective of object insertion order', () => {
  const repo = fixture();
  repo.commits.m.parents.push('lost-tip');
  repo.branches.other = 'lost-root';
  const first = layoutGraph(repo);
  const reverse = obj => Object.fromEntries(Object.entries(obj).reverse());
  const second = layoutGraph({ ...repo, commits: reverse(repo.commits), branches: reverse(repo.branches) });
  assert.deepEqual(second, first);
  assert.equal(first.edges.filter(e => e.child === 'm').length, 3);
  assert.equal(new Set(first.nodes.map(n => n.x + ',' + n.y)).size, first.nodes.length);
});

test('long and stacked refs stay inside viewBox; labels retain full text and have disjoint bounds', () => {
  const repo = fixture();
  const long = 'feature/' + '很长的中文分支名称'.repeat(12);
  repo.branches[long] = 'a';
  repo.branches[long + '/next'] = 'f';
  for (let i = 0; i < 8; i++) repo.branches['shared-' + i] = 'a';
  const graph = layoutGraph(repo);
  const label = graph.nodes.find(n => n.id === 'a').badges.find(b => b.name === long);
  assert.equal(label.label, long);
  assert.ok(label.text.endsWith('…'));
  const badges = graph.nodes.flatMap(n => n.badges);
  for (const b of badges) {
    assert.ok(b.x >= 0 && b.x + b.width <= graph.width && b.y >= 0 && b.y + 20 < graph.height);
  }
  for (let i = 0; i < badges.length; i++) {
    for (let j = i + 1; j < badges.length; j++) {
      const a = badges[i], b = badges[j];
      assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + 20 <= b.y || b.y + 20 <= a.y);
    }
  }
});

test('a long linear history needs one lane and avoids recursion', () => {
  const repo = { head: 'main', branches: {}, commits: {} };
  for (let i = 0; i < 6000; ++i) {
    const id = String(i);
    repo.commits[id] = { id, parents: i ? [String(i - 1)] : [], message: 'change ' + i };
    repo.branches.main = id;
  }
  const graph = layoutGraph(repo);
  assert.equal(graph.nodes.length, 6000);
  assert.equal(graph.edges.length, 5999);
  assert.ok(graph.nodes.every((n, i, all) => n.lane === 0 && (!i || n.x > all[i - 1].x)));
});

test('empty graphs and shallow histories have finite bounds, malformed cycles throw', () => {
  const graph = layoutGraph({ head: 'main', branches: {}, commits: {} });
  assert.equal(graph.nodes.length, 0);
  assert.ok(Number.isFinite(graph.width) && Number.isFinite(graph.height));
  const repo = fixture();
  repo.commits.r.parents = ['unavailable'];
  assert.ok(layoutGraph(repo).nodes.some(n => n.id === 'r'));
  repo.commits.r.parents = ['m'];
  assert.throws(() => layoutGraph(repo), /循环/u);
});
