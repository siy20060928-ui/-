const categories = [
  ['points', '内容要点', '#19705c'], ['teacherPoints', '老师明确强调', '#b66518'],
  ['inferences', 'AI 推测 · 仅供复习', '#7760ac'], ['conclusions', '会议结论', '#276e9d'], ['todos', '会议待办', '#a6566b'],
];

export function mountMap(host, record, onSource) {
  host.replaceChildren();
  const summary = record.summary;
  if (!summary) { const empty = document.createElement('div'); empty.className = 'empty-state'; empty.textContent = '先在“要点概述”中整理原文，再把内容展开成思维导图。'; host.append(empty); return () => {}; }
  const toolbar = document.createElement('div'); toolbar.className = 'map-tools';
  const zoomLabel = document.createElement('span');
  const viewport = document.createElement('div'); viewport.className = 'map-viewport'; viewport.tabIndex = 0; viewport.setAttribute('aria-label', '思维导图，可拖动空白处平移，使用按钮缩放');
  const canvas = document.createElement('div'); canvas.className = 'map-canvas';
  const tree = document.createElement('div'); tree.className = 'map-tree';
  const root = document.createElement('div'); root.className = 'map-root'; root.textContent = record.title;
  const branches = document.createElement('div'); branches.className = 'map-branches';
  let zoom = 1, x = 24, y = 24, drag;
  const transform = () => { canvas.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`; zoomLabel.textContent = Math.round(zoom * 100) + '%'; };
  const button = (label, fn) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.addEventListener('click', fn); toolbar.append(b); };
  button('缩小', () => { zoom = Math.max(0.4, zoom - 0.15); transform(); });
  toolbar.append(zoomLabel);
  button('放大', () => { zoom = Math.min(1.8, zoom + 0.15); transform(); });
  button('复位', () => { zoom = 1; x = y = 24; transform(); });
  const help = document.createElement('span'); help.className = 'map-help'; help.textContent = '点击分类收起 · 点击要点查看出处 · 拖动空白平移'; toolbar.append(help);
  for (const [key, label, color] of categories) {
    if (!summary[key]?.length) continue;
    const branch = document.createElement('div'); branch.className = 'map-branch'; branch.style.setProperty('--branch', color);
    const head = document.createElement('button'); head.className = 'map-category'; head.textContent = label; head.setAttribute('aria-expanded', 'true');
    const children = document.createElement('div'); children.className = 'map-leaves';
    for (const point of summary[key]) {
      const leaf = document.createElement('button'); leaf.className = 'map-leaf'; leaf.textContent = point.text;
      leaf.title = '定位到原文出处'; leaf.addEventListener('click', () => onSource(point.sourceIds?.[0])); children.append(leaf);
    }
    head.addEventListener('click', () => { children.hidden = !children.hidden; head.setAttribute('aria-expanded', String(!children.hidden)); });
    branch.append(head, children); branches.append(branch);
  }
  if (!branches.children.length) { const p = document.createElement('p'); p.textContent = '暂无可展开的要点，请重新整理原文。'; branches.append(p); }
  tree.append(root, branches); canvas.append(tree); viewport.append(canvas); host.append(toolbar, viewport); transform();
  viewport.addEventListener('pointerdown', e => { if (e.target.closest('button')) return; drag = { px: e.clientX, py: e.clientY, x, y }; viewport.setPointerCapture(e.pointerId); });
  viewport.addEventListener('pointermove', e => { if (drag) { x = drag.x + e.clientX - drag.px; y = drag.y + e.clientY - drag.py; transform(); } });
  const stop = () => { drag = null; }; viewport.addEventListener('pointerup', stop); viewport.addEventListener('pointercancel', stop);
  viewport.addEventListener('keydown', e => {
    const offsets = { ArrowLeft: [30, 0], ArrowRight: [-30, 0], ArrowUp: [0, 30], ArrowDown: [0, -30] };
    if (offsets[e.key] && e.target === viewport) { e.preventDefault(); x += offsets[e.key][0]; y += offsets[e.key][1]; transform(); }
  });
  return () => {};
}
