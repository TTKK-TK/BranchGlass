const colors = ['#265c4d', '#a34e33', '#44618a', '#78577e', '#866a27', '#327381'];
const paper = '#faf8f1';
const sans = '"Segoe UI", "Microsoft YaHei", sans-serif';
const mono = 'Consolas, "SFMono-Regular", monospace';
const svgNS = 'http://www.w3.org/2000/svg';

function shorten(value, maxUnits) {
  const glyphs = Array.from(String(value).split(/\r\n|[\n\r\u2028\u2029]/u, 1)[0]);
  let units = 0;
  let text = '';
  for (const glyph of glyphs) {
    const size = glyph.codePointAt(0) > 255 ? 2 : 1;
    if (units + size > maxUnits) return { text: text + '…', units: units + 2 };
    text += glyph;
    units += size;
  }
  return { text, units };
}

// Columns record ancestry depth, since commit IDs alone do not encode dates.
export function layoutGraph(repo, { selected = null, showUnreachable = false } = {}) {
  const commits = new Map(Object.entries(repo?.commits ?? {}));
  const branches = new Map(Object.entries(repo?.branches ?? {}).filter(([, id]) => commits.has(id)));
  const headId = branches.get(repo?.head) ?? (commits.has(repo?.head) ? repo.head : null);
  const branchNames = [...branches.keys()].sort();
  const parents = new Map();
  for (const [id, commit] of commits) {
    const ids = Array.isArray(commit?.parents) ? commit.parents.filter(parent => commits.has(parent)) : [];
    parents.set(id, [...new Set(ids)]);
  }

  const tips = [headId, ...branchNames.map(name => branches.get(name)), selected].filter(id => commits.has(id));
  const visible = new Set(showUnreachable ? commits.keys() : []);
  const pending = [...tips];
  while (pending.length) {
    const id = pending.pop();
    if (visible.has(id)) continue;
    visible.add(id);
    for (const parent of parents.get(id)) pending.push(parent);
  }
  const ids = [...visible].sort();
  const children = new Map(ids.map(id => [id, []]));
  const depth = new Map(ids.map(id => [id, 0]));
  const incoming = new Map();
  for (const id of ids) {
    incoming.set(id, parents.get(id).length);
    for (const parent of parents.get(id)) children.get(parent).push(id);
  }
  const order = ids.filter(id => incoming.get(id) === 0);
  for (let i = 0; i < order.length; i++) {
    for (const child of children.get(order[i])) {
      depth.set(child, Math.max(depth.get(child), depth.get(order[i]) + 1));
      incoming.set(child, incoming.get(child) - 1);
      if (incoming.get(child) === 0) order.push(child);
    }
  }
  if (order.length !== ids.length) throw new RangeError('提交图包含循环的父提交关系。');

  // Reserve the current branch's first-parent history first. Each remaining
  // first-parent chain gets its own lane until it rejoins an assigned chain.
  const seeds = [...tips, ...ids.filter(id => !children.get(id).length)];
  const lanes = new Map();
  let laneCount = 0;
  for (let i = 0; i < seeds.length; i++) {
    let id = seeds[i];
    if (lanes.has(id)) continue;
    while (id !== undefined && !lanes.has(id)) {
      lanes.set(id, laneCount);
      const ancestors = parents.get(id);
      for (let j = 1; j < ancestors.length; j++) seeds.push(ancestors[j]);
      id = ancestors[0];
    }
    laneCount++;
  }

  const refsById = new Map(ids.map(id => [id, []]));
  for (const name of branchNames) refsById.get(branches.get(name)).push(name);
  const colWidths = [];
  const laneBadgeCounts = Array(laneCount).fill(0);
  const nodes = order.map(id => {
    const lane = lanes.get(id);
    const column = depth.get(id);
    const message = String(commits.get(id)?.message ?? '');
    const caption = shorten(message, 16);
    const shortId = shorten(id, 8).text;
    const refs = refsById.get(id);
    const badges = refs.map(name => ({ name, head: name === repo.head }));
    if (id === headId && !branches.has(repo.head)) badges.unshift({ name: 'HEAD', head: true });
    for (const badge of badges) {
      const full = badge.head && branches.has(repo.head) ? 'HEAD → ' + badge.name : badge.name;
      const shortened = shorten(full, 21);
      badge.text = shortened.text;
      badge.label = full;
      badge.width = Math.max(42, 20 + shortened.units * 7.5);
    }
    let cellWidth = Math.max(97, caption.units * 7.5 + 24);
    for (const badge of badges) cellWidth = Math.max(cellWidth, badge.width + 16);
    colWidths[column] = Math.max(colWidths[column] ?? 0, cellWidth);
    laneBadgeCounts[lane] = Math.max(laneBadgeCounts[lane], badges.length);
    return { id, parents: parents.get(id), children: children.get(id), message, caption: caption.text,
      shortId, refs, badges, isHead: id === headId, lane, column, color: colors[lane % colors.length] };
  });

  let width = 16;
  const colX = colWidths.map(size => { const center = width + size / 2; width += size + 16; return center; });
  let height = 12;
  const laneY = laneBadgeCounts.map(count => {
    const y = height + count * 24 + 20;
    height = y + 66;
    return y;
  });
  const byId = new Map();
  for (const node of nodes) {
    node.x = colX[node.column];
    node.y = laneY[node.lane];
    byId.set(node.id, node);
    for (const [i, badge] of node.badges.entries()) {
      badge.x = node.x - badge.width / 2;
      badge.y = node.y - 36 - i * 24;
    }
  }
  const edges = [];
  for (const node of nodes) {
    for (const [i, id] of node.parents.entries()) {
      const parent = byId.get(id);
      const bend = Math.min(84, (node.x - parent.x) / 2);
      const path = parent.y === node.y
        ? `M ${parent.x} ${parent.y} H ${node.x}`
        : `M ${parent.x} ${parent.y} C ${parent.x + bend} ${parent.y} ${node.x - bend} ${node.y} ${node.x} ${node.y}`;
      edges.push({ parent: id, child: node.id, firstParent: i === 0,
        color: i === 0 ? node.color : parent.color, path });
    }
  }
  return { nodes, edges, width: Math.max(180, width), height: Math.max(120, height), headId };
}

function element(doc, name, attrs, text) {
  const tag = doc.createElementNS(svgNS, name);
  for (const [key, value] of Object.entries(attrs)) tag.setAttribute(key, value);
  if (text !== undefined) tag.textContent = text;
  return tag;
}

export function nameCommitButton(group) {
  const visible = [...group.querySelectorAll('text')].map(text => text.textContent).filter(Boolean);
  group.setAttribute('aria-label', visible.join(' '));
}

export function renderGraph(svg, repo, { selected = null, onSelect, showUnreachable = false } = {}) {
  const graph = layoutGraph(repo, { selected, showUnreachable });
  const active = selected ?? graph.headId;
  const doc = svg.ownerDocument;
  const previousFocus = svg.contains(doc.activeElement) ? doc.activeElement.closest('[data-commit-id]')?.getAttribute('data-commit-id') : null;
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const targets = new Map();
  let tabStop = byId.has(previousFocus) ? previousFocus : byId.has(active) ? active : graph.nodes[0]?.id;
  const make = (name, attrs = {}, text) => element(doc, name, attrs, text);
  const fragment = doc.createDocumentFragment();
  svg.setAttribute('viewBox', `0 0 ${graph.width} ${graph.height}`);
  svg.setAttribute('role', 'group');
  svg.setAttribute('aria-label', 'Git 提交图。历史从左向右，方向键浏览，回车或空格选择提交。');
  svg.style.width = '100%';
  svg.style.minWidth = graph.width + 'px';
  svg.style.height = graph.height + 'px';
  fragment.append(make('rect', { width: graph.width, height: graph.height, fill: paper, 'aria-hidden': true }));
  for (const edge of graph.edges) {
    fragment.append(make('path', { d: edge.path, fill: 'none', stroke: edge.color,
      'stroke-width': 2.6, 'stroke-linecap': 'round', 'aria-hidden': true }));
  }

  function moveFocus(id) {
    if (!targets.has(id)) return;
    targets.get(tabStop)?.setAttribute('tabindex', '-1');
    tabStop = id;
    const target = targets.get(id);
    target.setAttribute('tabindex', '0');
    target.focus();
  }

  function neighboringLane(node, direction) {
    let best;
    let score = Infinity;
    for (const other of graph.nodes) {
      if (other.lane !== node.lane + direction) continue;
      const distance = Math.abs(other.x - node.x);
      if (distance < score) { best = other.id; score = distance; }
    }
    return best;
  }

  for (const node of graph.nodes) {
    const isSelected = node.id === active;
    const referenceNames = node.badges.map(badge => badge.label).join('、');
    const label = [node.id, node.message, referenceNames].filter(Boolean).join(' · ');
    const group = make('g', { 'data-commit-id': node.id, role: 'button',
      tabindex: node.id === tabStop ? 0 : -1, 'aria-pressed': isSelected, 'aria-description': label });
    targets.set(node.id, group);
    group.style.cursor = 'pointer';
    group.style.outline = 'none'; // The focus ring below follows the commit itself.
    group.append(make('title', {}, label));
    group.append(make('circle', { cx: node.x, cy: node.y, r: 19, fill: 'transparent' }));
    const focusRing = make('circle', { cx: node.x, cy: node.y, r: 15, fill: 'none', stroke: '#313832',
      'stroke-width': 1.5, 'stroke-dasharray': '2 3', opacity: 0 });
    group.append(focusRing);
    if (isSelected) group.append(make('circle', { cx: node.x, cy: node.y, r: 12, fill: 'none', stroke: '#a35727', 'stroke-width': 1.6 }));
    group.append(make('circle', { cx: node.x, cy: node.y, r: 7.5, fill: node.isHead ? '#223d33' : paper, stroke: node.color, 'stroke-width': 2.5 }));
    if (node.isHead) group.append(make('circle', { cx: node.x, cy: node.y, r: 2.1, fill: paper }));
    const textStyle = { 'text-anchor': 'middle', x: node.x, 'aria-hidden': true };
    if (node.caption) group.append(make('text', { ...textStyle, y: node.y + 27, fill: '#262f29',
      'font-family': sans, 'font-size': 12.5, 'font-weight': 600 }, node.caption));
    // Separate the caption and short hash in the text representation too.
    if (node.caption) group.append(doc.createTextNode(' '));
    group.append(make('text', { ...textStyle, y: node.y + (node.caption ? 44 : 27), fill: '#555f54',
      'font-family': mono, 'font-size': 11 }, node.shortId));
    for (const badge of node.badges) {
      const ref = make('g', { 'aria-hidden': true });
      ref.append(make('title', {}, badge.label));
      ref.append(make('rect', { x: badge.x, y: badge.y, width: badge.width, height: 20, rx: 5,
        fill: badge.head ? '#244b3c' : '#ebece3', stroke: badge.head ? '#244b3c' : '#b7c2af' }));
      ref.append(make('text', { ...textStyle, y: badge.y + 14, fill: badge.head ? '#fffdf4' : '#354639',
        'font-family': mono, 'font-size': 11.5 }, badge.text));
      group.append(ref);
    }
    nameCommitButton(group);
    group.addEventListener('focus', () => { focusRing.setAttribute('opacity', '1'); });
    group.addEventListener('blur', () => { focusRing.setAttribute('opacity', '0'); });
    group.addEventListener('click', () => { moveFocus(node.id); onSelect?.(node.id); });
    group.addEventListener('keydown', e => {
      let next;
      switch (e.key) {
        case 'Enter': case ' ': e.preventDefault(); onSelect?.(node.id); return;
        case 'ArrowLeft': next = node.parents[0]; break;
        case 'ArrowRight': next = node.children.find(child => byId.get(child).lane === node.lane) ?? node.children[0]; break;
        case 'ArrowUp': next = neighboringLane(node, -1); break;
        case 'ArrowDown': next = neighboringLane(node, 1); break;
        case 'Home': next = graph.nodes[0]?.id; break;
        case 'End': next = graph.headId ?? graph.nodes.at(-1)?.id; break;
        default: return;
      }
      e.preventDefault();
      moveFocus(next);
    });
    fragment.append(group);
  }
  if (!graph.nodes.length) fragment.append(make('text', { x: graph.width / 2, y: 64, 'text-anchor': 'middle',
    fill: '#555f54', 'font-family': sans, 'font-size': 13 }, '暂无可见提交'));
  svg.replaceChildren(fragment);
  if (previousFocus && tabStop) targets.get(tabStop)?.focus({ preventScroll: true });
  return graph;
}
