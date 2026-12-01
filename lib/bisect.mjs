import { applyAction, createSession, isAncestor } from './git.mjs';

export function createBisect(repo, { good, bad }) {
  if (good === bad || !isAncestor(repo, good, bad)) {
    throw new RangeError('正常起点必须是异常终点的祖先，两个版本必须不同。');
  }
  return { good, bad, tests: [] };
}

function ancestors(repo, id, cache) {
  if (cache.has(id)) return cache.get(id);
  const seen = new Set(), stack = [id];
  while (stack.length) {
    const current = stack.pop();
    if (seen.has(current)) continue;
    if (!Object.hasOwn(repo.commits, current)) throw new RangeError('提交或父提交不存在。');
    seen.add(current);
    for (const parent of repo.commits[current].parents) stack.push(parent);
  }
  cache.set(id, seen);
  return seen;
}

export function analyzeBisect(repo, state) {
  const cache = new Map();
  const labels = new Map([[state.good, 'good'], [state.bad, 'bad']]);
  for (const { id, verdict } of state.tests) labels.set(id, verdict);
  const good = [...labels].filter(([, v]) => v === 'good').map(([id]) => id);
  const bad = [...labels].filter(([, v]) => v === 'bad').map(([id]) => id);
  const pool = [...ancestors(repo, state.bad, cache)].sort();
  const candidates = [];
  const reasons = new Map();
  for (const id of pool) {
    const goodDescendant = good.find(tip => ancestors(repo, tip, cache).has(id));
    const unrelatedBad = bad.find(tip => !ancestors(repo, tip, cache).has(id));
    if (goodDescendant) reasons.set(id, { kind: 'excluded-by-good', witness: goodDescendant });
    else if (unrelatedBad) reasons.set(id, { kind: 'excluded-by-bad', witness: unrelatedBad });
    else {
      candidates.push(id);
      reasons.set(id, { kind: 'candidate' });
    }
  }
  if (!candidates.length) throw new RangeError('现有标记与单次引入故障的假设不一致。');
  const partitions = new Map();
  for (const id of candidates) {
    const history = ancestors(repo, id, cache);
    let ifBad = 0;
    for (const candidate of candidates) if (history.has(candidate)) ifBad++;
    const ifGood = candidates.length - ifBad;
    if (!labels.has(id) && ifBad && ifGood) partitions.set(id, { id, ifGood, ifBad });
  }
  // The candidate list is already sorted by the full ID; equal scores keep
  // that ordering. No outcome from the sample test influences the recommendation.
  let next = null;
  for (const split of partitions.values()) {
    if (!next || Math.max(split.ifGood, split.ifBad) < Math.max(next.ifGood, next.ifBad)) next = split;
  }
  const phase = candidates.length === 1 ? 'found' : next ? 'searching' : 'ambiguous';
  return { phase, candidates, labels, reasons, partitions, next, culprit: phase === 'found' ? candidates[0] : null };
}

export function markBisect(repo, state, id, verdict) {
  if (!['good', 'bad', 'skip'].includes(verdict)) throw new TypeError('未知测试结果。');
  const view = analyzeBisect(repo, state);
  if (!view.partitions.has(id)) throw new RangeError('请选择尚未标记、且能够区分候选的版本。');
  return { ...state, tests: [...state.tests, { id, verdict }] };
}

export function undoBisect(state) {
  return { ...state, tests: state.tests.slice(0, -1) };
}

const rules = 'shipping.json';
const encodeRule = inclusive => JSON.stringify({ freeFromCents: 3000, feeCents: 600, inclusive });

export function createShippingLab() {
  let session = createSession({ [rules]: encodeRule(true), 'receipt.txt': '订单金额', 'guide.txt': '境内配送' });
  const act = (type, data) => { session = applyAction(session, { type, ...data }); };
  const tip = () => session.repo.branches[session.repo.head];
  function save(path, content, message) {
    act('edit', { path, content }); act('stage', { path }); act('commit', { message });
    return tip();
  }
  const good = tip();
  save('guide.txt', '境内配送，金额单位为分。', '说明金额单位');
  act('branch', { name: 'pricing' });
  save('receipt.txt', '订单金额\n配送费', '收据列出配送费');
  save('receipt.txt', '订单金额\n配送费\n订单编号', '收据增加订单编号');
  act('switch', { name: 'pricing' });
  save('pricing-notes.txt', '标准配送费 6 元。', '整理配送费说明');
  save(rules, encodeRule(false), '更新满额判断');
  save('pricing-notes.txt', '标准配送费 6 元。金额按分比较。', '补充金额示例');
  act('switch', { name: 'main' });
  act('merge', { name: 'pricing' });
  if (session.repo.merge) act('commit', { message: '合并配送规则' });
  const bad = save('release.txt', '收银台版本 2', '发布收银台');
  return { repo: session.repo, good, bad };
}

export function testShipping(repo, id) {
  const config = JSON.parse(repo.commits[id].tree[rules]);
  const cases = [2999, 3000, 3001].map(amount => {
    const expected = amount >= 3000 ? 0 : 600;
    const free = config.inclusive ? amount >= config.freeFromCents : amount > config.freeFromCents;
    const actual = free ? 0 : config.feeCents;
    return { amount, expected, actual, pass: actual === expected };
  });
  return { cases, verdict: cases.every(item => item.pass) ? 'good' : 'bad' };
}
