import { analyzeBisect, createBisect, createShippingLab, markBisect, testShipping, undoBisect } from '../lib/bisect.mjs';
import { nameCommitButton, renderGraph } from '../lib/graph.mjs';

const lab = createShippingLab();
const repo = lab.repo;
const $ = id => document.getElementById(id);
const words = { good: '正常', bad: '异常', skip: '跳过' };
let state = createBisect(repo, lab);
let selected = null;
let lastVisibleSelection = null;
let result = null;
let notice = '';

function select(id) {
  selected = id;
  result = null;
  notice = '';
  render();
}

function render() {
  const view = analyzeBisect(repo, state);
  selected ??= view.next?.id ?? view.candidates[0];
  const commit = repo.commits[selected], label = view.labels.get(selected);
  const split = view.partitions.get(selected);
  $('progress').textContent = view.phase === 'found' ? '已定位首次异常提交' :
    view.phase === 'ambiguous' ? '跳过的版本让结果不唯一' : '剩余 ' + view.candidates.length + ' 个候选提交';
  $('hint').textContent = view.phase === 'found' ? repo.commits[view.culprit].message + ' · ' + view.culprit.slice(0, 8) :
    view.phase === 'ambiguous' ? '现有结果无法区分下列候选。撤销跳过的标记，可以继续验证。' :
    '假定故障只引入一次，之后一直存在。建议检验「' + repo.commits[view.next.id].message + '」。';
  $('undo').disabled = $('reset').disabled = !state.tests.length;
  $('suggest').disabled = !view.next || selected === view.next.id;
  $('sha').textContent = selected.slice(0, 8);
  $('subject').textContent = commit.message;
  const why = view.reasons.get(selected);
  if (why?.kind === 'excluded-by-good') $('reason').textContent = '已知正常版本 ' + why.witness.slice(0, 8) + ' 包含这次提交，因此可排除。';
  else if (why?.kind === 'excluded-by-bad') $('reason').textContent = '已知异常版本 ' + why.witness.slice(0, 8) + ' 没有这次提交，因此可排除。';
  else $('reason').textContent = '每个已知异常版本都包含这次提交，每个已知正常版本都不包含它。' +
    (label ? ' 当前标记为「' + words[label] + '」。' : '');
  $('split').textContent = split ? `若测试正常，剩 ${split.ifGood} 个候选。若异常，剩 ${split.ifBad} 个。` : '';
  $('good').disabled = $('bad').disabled = !split || !result;
  $('skip').disabled = !split;
  $('testOutput').hidden = !result;
  $('notice').textContent = notice;
  $('cases').replaceChildren();
  for (const test of result?.cases ?? []) {
    const tr = document.createElement('tr');
    if (!test.pass) tr.className = 'failed';
    for (const n of [test.amount, test.expected, test.actual]) {
      const td = document.createElement('td'); td.textContent = (n / 100).toFixed(2); tr.append(td);
    }
    $('cases').append(tr);
  }
  renderGraph($('graph'), repo, { selected, onSelect: select });
  for (const node of $('graph').querySelectorAll('[data-commit-id]')) {
    const id = node.dataset.commitId, tag = view.labels.get(id);
    const description = tag ? words[tag] : view.candidates.includes(id) ? '仍是候选' : '已排除';
    node.dataset.bisect = tag === 'skip' ? 'skipped' : view.candidates.includes(id) ? 'candidate' : 'excluded';
    node.setAttribute('aria-description', node.getAttribute('aria-description') + ' · ' + description);
    if (tag) {
      const code = Array.from(node.children).filter(child => child.localName === 'text').at(-1);
      if (code) code.textContent += ' · ' + words[tag];
    }
    nameCommitButton(node);
    if (id === selected && selected !== lastVisibleSelection) {
      const scroller = $('graph').parentElement, box = scroller.getBoundingClientRect(), focus = node.getBoundingClientRect();
      if (focus.left < box.left + 8 || focus.right > box.right - 8) {
        scroller.scrollLeft += (focus.left + focus.right - box.left - box.right) / 2;
      }
      lastVisibleSelection = selected;
    }
  }
  // A split needs both selected hypotheses, so the remainder is measured before
  // and after the actual mark. A skipped commit keeps the candidate count.
  $('attempts').replaceChildren();
  let replay = createBisect(repo, lab);
  let count = analyzeBisect(repo, replay).candidates.length;
  for (const test of state.tests) {
    replay = { ...replay, tests: [...replay.tests, test] };
    const next = analyzeBisect(repo, replay).candidates.length;
    const li = document.createElement('li');
    li.textContent = `${repo.commits[test.id].message} · ${words[test.verdict]}（${count} → ${next}）`;
    $('attempts').append(li); count = next;
  }
  $('noAttempts').hidden = state.tests.length > 0;
  $('candidates').replaceChildren(...view.candidates.map(id => {
    const item = document.createElement('li'), button = document.createElement('button');
    button.type = 'button'; button.dataset.id = id; button.setAttribute('aria-pressed', selected === id);
    button.textContent = repo.commits[id].message + (view.labels.get(id) === 'skip' ? '（已跳过）' : '');
    button.addEventListener('click', () => {
      select(id);
      $('checkout').scrollIntoView({ block: 'nearest' });
      $('run').focus({ preventScroll: true });
    });
    item.append(button);
    return item;
  }));
}

function mark(verdict) {
  if (verdict !== 'skip' && result?.verdict !== verdict) {
    notice = result?.verdict === 'bad' ? '30.00 元订单实际收取了 6.00 元，请核对异常行。' : '三笔订单的运费都与预期相同。';
    $('notice').textContent = notice;
    return;
  }
  state = markBisect(repo, state, selected, verdict);
  selected = null; result = null; notice = '';
  render();
  ($('skip').disabled ? $('progress') : $('run')).focus({ preventScroll: true });
}
$('run').onclick = () => {
  result = testShipping(repo, selected);
  notice = result.verdict === 'good' ? '3 / 3 笔运费符合预期。' : '2 / 3 笔符合预期，请核对 30.00 元订单。';
  render();
};
for (const verdict of ['good', 'bad', 'skip']) $(verdict).onclick = () => mark(verdict);
$('suggest').onclick = () => select(analyzeBisect(repo, state).next.id);
$('undo').onclick = () => {
  const previous = state.tests.at(-1)?.id;
  state = undoBisect(state); select(previous ?? null);
};
$('reset').onclick = () => { state = createBisect(repo, lab); select(null); };
render();
