import * as store from './storage.js';
import { Capture } from './capture.js';
import { clock, createRecord, parseTranscript, localExtract, asMarkdown } from './model.js';
import { mountMap } from './map.js';

const $ = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];
const state = { records: [], selected: null, mode: 'class', filter: 'all', tab: 'transcript', service: null, capture: null, queues: new Set(), queueErrors: new Set(), memoryAudio: new Map(), busy: false, editing: null, audioKey: '', release: null };
const newNode = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
let toastTimer, refreshTimer;
function toast(text) { $('#toast').textContent = text; $('#toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 5500); }
function error(e, persistent = false) {
  const text = e?.name === 'NotAllowedError' ? '没有获得麦克风权限。请在地址栏的站点设置中允许麦克风，再开始录音。' : e?.name === 'NotFoundError' ? '没有找到麦克风，请连接设备后重试。' : e?.name === 'QuotaExceededError' ? '本机空间不足，部分片段可能未保存。请立即下载原音频，勿关闭页面。' : e?.message || '操作失败，请重试。';
  if (persistent) { $('#persistent-error').textContent = text; $('#persistent-error').hidden = false; }
  toast(text);
}
const bind = (selector, event, fn) => $(selector).addEventListener(event, e => { try { Promise.resolve(fn(e)).catch(error); } catch (err) { error(err); } });
const current = () => state.records.find(r => r.id === state.selected);
function requestRefresh() { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => refresh().catch(error), 180); }
async function refresh() {
  state.records = await store.listRecords();
  if (!state.selected && state.records.length) state.selected = state.records[0].id;
  renderList(); renderDetail(); drawCapture();
}
function renderList() {
  const query = $('#search').value.toLocaleLowerCase();
  const records = state.records.filter(r => (state.filter === 'all' || r.mode === state.filter) && (!query || (r.title + r.segments.map(s => s.text).join(' ')).toLocaleLowerCase().includes(query)));
  $('#record-count').textContent = state.records.length;
  $('#record-list').replaceChildren();
  if (!records.length) $('#record-list').append(newNode('div', 'list-empty', query ? '没有找到匹配的记录' : '你的课堂与会议，都会留在这里'));
  for (const record of records) {
    const button = newNode('button', 'record-item' + (state.selected === record.id ? ' selected' : ''));
    button.title = record.title;
    button.append(newNode('strong', '', record.title), newNode('small', '', `${record.mode === 'class' ? '课堂' : '会议'} · ${new Date(record.createdAt).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })} · ${record.demo ? '示例' : clock(record.duration)}`));
    button.addEventListener('click', () => { state.selected = record.id; state.tab = 'transcript'; refresh().catch(error); });
    $('#record-list').append(button);
  }
}

async function fetchStatus() {
  try {
    const response = await fetch('/api/status', { signal: AbortSignal.timeout(6000) });
    if (!response.ok) throw new Error('本机服务无响应，请检查启动窗口。');
    state.service = await response.json();
  } catch { state.service = { configured: false, offline: true }; }
  $('#service-notice').hidden = Boolean(state.service.configured);
  $('#service-status').textContent = state.service.offline ? '本机服务未连接' : state.service.configured ? '真实服务已配置' : '真实服务未配置';
  $('#service-status').classList.toggle('ready', Boolean(state.service.configured));
  $('#settings-status').replaceChildren(newNode('div', 'notice', state.service.offline ? '无法连接本机服务器，请重新启动。' : state.service.configured ? `已读取服务配置。ASR：${state.service.asrModel}；AI：${state.service.llmModel}。是否可用仍需实际调用验证。` : '尚未配置真实服务，当前可录音回放、导入原文和本地摘录。'));
}
async function api(endpoint, body, type = 'application/json') {
  if (!$('#cloud-consent').checked) throw new Error('请先勾选“允许向配置的服务发送音频与原文”。');
  const response = await fetch('/api/' + endpoint, { method: 'POST', headers: { 'Content-Type': type, 'X-Tingzheni': '1' }, body: type === 'application/json' ? JSON.stringify(body) : body, signal: AbortSignal.timeout(190_000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || '真实服务调用失败，请稍后重试。');
  return data;
}

async function pump(id, manual = false) {
  if (state.queues.has(id) || (!manual && state.queueErrors.has(id)) || !$('#cloud-consent').checked || !state.service?.configured) return;
  state.queues.add(id); state.queueErrors.delete(id); requestRefresh();
  const run = async () => {
    if (manual) for (const piece of await store.listPieces(id)) if (piece.state === 'failed' || piece.state === 'working') await store.putPiece({ ...piece, state: 'pending', error: '' });
    for (;;) {
      if (!$('#cloud-consent').checked) break;
      const piece = (await store.listPieces(id)).find(p => p.state === 'pending');
      if (!piece || !(await store.getRecord(id))) break;
      try {
        await store.putPiece({ ...piece, state: 'working' });
        requestRefresh();
        const result = await api('transcribe', piece.wav, 'audio/wav');
        // Consent revocation stops new requests; an already submitted request can still finish.
        await store.acceptTranscription(piece, result.segments, result.model);
      } catch (e) {
        await store.putPiece({ ...piece, state: 'failed', error: e.message });
        state.queueErrors.add(id); toast('转写未完成，音频已保留，可点击“重试转写”。'); break;
      }
      requestRefresh();
    }
  };
  try { if (navigator.locks) await navigator.locks.request('tingzheni-asr-' + id, { ifAvailable: true }, lock => lock ? run() : undefined); else await run(); }
  catch (e) { error(e, true); }
  finally { state.queues.delete(id); requestRefresh(); }
}

async function acquireMicrophoneLock() {
  if (!navigator.locks) return;
  await new Promise((resolve, reject) => {
    navigator.locks.request('tingzheni-microphone', { ifAvailable: true }, async lock => {
      if (!lock) { reject(new Error('另一个“听着呢”页面正在录音，请先在那里结束录音。')); return; }
      const held = new Promise(release => { state.release = release; }); resolve(); await held;
    }).catch(reject);
  });
}
function releaseMicrophoneLock() { state.release?.(); state.release = null; }
function newDraft() {
  if (state.capture?.active) { state.selected = state.capture.recordId; refresh().catch(error); toast('当前录音仍在进行，请先结束并保存。'); return; }
  state.selected = null; state.tab = 'transcript'; state.audioKey = '';
  $('#player').pause(); $('#player').removeAttribute('src');
  $('#detail').hidden = true; $('#welcome').hidden = false; $('#new-title').value = ''; renderList(); $('#new-title').focus();
}
async function startRecording() {
  if (state.busy || state.capture?.active) return;
  if (!$('#consent').checked) throw new Error('请先确认已经取得参与者录音同意。');
  state.busy = true; drawCapture(); $('#persistent-error').hidden = true;
  const record = createRecord(state.mode, $('#new-title').value);
  try {
    await acquireMicrophoneLock();
    await store.putRecord(record); state.selected = record.id; state.tab = 'transcript';
    const capture = new Capture({ onChange: () => { drawCapture(); }, onPiece: id => { pump(id).catch(error); requestRefresh(); }, onError: e => { error(e, true); requestRefresh(); }, onEnd: cap => { if (cap.volatileAudio.length) state.memoryAudio.set(cap.recordId, [...cap.volatileAudio]); releaseMicrophoneLock(); state.audioKey = ''; requestRefresh(); } });
    state.capture = capture;
    await capture.start(record); await refresh();
    if (!state.service?.configured || !$('#cloud-consent').checked) toast('正在录音，原声会保存在本机。转写需要服务配置和发送许可。');
  } catch (e) { releaseMicrophoneLock(); if (!state.capture?.active) await store.patchRecord(record.id, { state: 'draft' }); throw e; }
  finally { state.busy = false; drawCapture(); }
}
async function finishRecording() {
  if (state.busy || !state.capture?.active) return;
  state.busy = true; drawCapture();
  const capture = state.capture;
  try {
    await capture.finish();
    if (capture.volatileAudio.length) state.memoryAudio.set(capture.recordId, [...capture.volatileAudio]);
    state.selected = capture.recordId;
    state.audioKey = ''; await refresh();
    toast(capture.volatileAudio.length ? '录音已结束，有片段尚未存入本机。请立即下载原音频，勿关闭页面。' : '录音已结束，原声已保存。若有未完成的转写，可稍后重试。');
    pump(capture.recordId).catch(error);
  } finally { state.busy = false; releaseMicrophoneLock(); drawCapture(); }
}
function drawCapture() {
  const cap = state.capture, active = Boolean(cap?.active), paused = Boolean(cap?.paused);
  $('#capture-card').classList.toggle('live', active && !paused);
  $('#record').hidden = active; $('#record').disabled = state.busy;
  $('#record-label').textContent = state.busy && !active ? '正在准备…' : '开始录音';
  for (const id of ['pause', 'finish', 'mark']) { $('#' + id).hidden = !active; $('#' + id).disabled = state.busy || cap?.stopping; }
  $('#pause').textContent = paused ? '继续录音' : '暂停';
  $('#new-title').disabled = active || state.busy; $('#consent').disabled = active;
  all('[data-mode]').forEach(b => { b.disabled = active || state.busy; });
  $('#capture-state').textContent = cap?.stopping && active ? '正在保存片段…' : active ? (paused ? '已暂停，点击继续录音' : '正在录音，请保持此页面打开') : '准备好，就开始';
  $('#record-clock').textContent = clock(active ? cap.duration : 0);
  $('#saved-state').textContent = active ? cap.volatileAudio.length ? '正在保存片段…' : '每 2 秒存入本机' : '音频仅存本机';
  all('#meter i').forEach((bar, i) => { bar.style.height = `${4 + (active && !paused ? (cap.level || 0) * (10 + 16 * Math.abs(Math.sin(i * 1.3))) : 0)}px`; });
}

function setTab(tab) {
  state.tab = tab;
  all('[data-tab]').forEach(button => {
    const selected = button.dataset.tab === tab; button.setAttribute('aria-selected', String(selected)); button.tabIndex = selected ? 0 : -1;
    $('#panel-' + button.dataset.tab).hidden = !selected;
  });
  if (tab === 'map' && current()) mountMap($('#map'), current(), revealSource);
}
function renderDetail() {
  const record = current(); $('#detail').hidden = !record; $('#welcome').hidden = Boolean(record);
  if (!record) return;
  if (state.backupId !== record.id) $('#backup-result').hidden = true;
  $('#mode-badge').textContent = record.mode === 'class' ? '课堂笔记' : '会议纪要';
  $('#demo-badge').hidden = !record.demo;
  $('#detail-date').textContent = new Date(record.createdAt).toLocaleString('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  if (document.activeElement !== $('#detail-title')) $('#detail-title').value = record.title;
  $('#detail-state').textContent = `${clock(record.duration)} · ${record.segments.length} 段原文 · ${record.demo ? '手写测试数据' : '本机保存'}${state.capture?.active && state.capture.recordId === record.id ? ' · 录音中' : ''}`;
  $('#recovery').hidden = record.state !== 'interrupted';
  $('#save-warning').hidden = !record.saveWarning; $('#save-warning').textContent = record.saveWarning || '';
  const active = Boolean(state.capture?.active && state.capture.recordId === record.id);
  $('#backup').disabled = active || state.backingUp;
  $('#delete').disabled = active || state.queues.has(record.id);
  $('#download-audio').disabled = (!record.audioCount && !state.memoryAudio.has(record.id)) || active;
  $('#segment-count').textContent = record.segments.length;
  renderTranscript(record); renderSummary(record); setTab(state.tab);
  renderQueue(record).catch(error);
  updateAudio(record, active).catch(error);
}
let audioUrl;
async function updateAudio(record, active) {
  const key = record.id + ':' + record.audioCount + ':' + active;
  if (key === state.audioKey) return;
  state.audioKey = key;
  $('#player').pause(); $('#player-wrap').hidden = true;
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = null; $('#player').removeAttribute('src'); $('#player').load();
  if ((!record.audioCount && !state.memoryAudio.has(record.id)) || active) return;
  const blob = await store.audioBlob(record, state.memoryAudio.get(record.id));
  if (state.audioKey !== key || !blob.size) return;
  audioUrl = URL.createObjectURL(blob); $('#player').src = audioUrl; $('#player').playbackRate = Number($('#speed').value); $('#player-wrap').hidden = false;
  $('#audio-duration').textContent = '原声 · ' + clock(record.duration);
}
async function renderQueue(record) {
  const pieces = await store.listPieces(record.id);
  if (state.selected !== record.id) return;
  const failed = pieces.filter(p => p.state === 'failed'), pending = pieces.filter(p => p.state === 'pending' || p.state === 'working');
  $('#queue-state').textContent = failed.length ? `${failed.length} 段转写失败，${pending.length} 段等待。${failed[0].error} 音频片段已保留，配置好服务后可重试。` : pending.length ? `${pending.length} 段${state.queues.has(record.id) ? '正在排队转写' : '等待转写'}${!$('#cloud-consent').checked ? '，尚未允许向服务发送' : !state.service?.configured ? '，需要配置真实服务' : ''}。` : state.capture?.active && state.capture.recordId === record.id ? '约每 12 秒提交一次转写，服务返回后会显示文字。' : '';
  $('#retry').disabled = state.queues.has(record.id) || !pieces.some(p => p.state !== 'done');
  $('#retry').textContent = state.queues.has(record.id) ? '转写中…' : '重试转写';
}
function renderTranscript(record) {
  $('#transcript').replaceChildren();
  $('#transcript-hint').textContent = record.demo ? '示例文字，没有对应音频；不会模拟识别或 AI' : '“约”表示片段起点；校对可确认说话人';
  if (!record.segments.length) {
    $('#transcript').append(newNode('div', 'empty-state', state.capture?.active && state.capture.recordId === record.id ? '正在留下原声。配置并允许使用真实服务后，转写会出现在这里。' : '还没有原文。可配置服务转写录音，或导入已有文字。')); return;
  }
  for (const segment of record.segments) {
    const row = newNode('article', 'transcript-row'); row.dataset.segmentId = segment.id;
    const timestamp = newNode('button', 'time-button', segment.start === null ? '无时间戳' : `${segment.timing === 'chunk' ? '约 ' : ''}${clock(segment.start)}`);
    timestamp.disabled = segment.start === null || !record.audioCount || Boolean(state.capture?.active && state.capture.recordId === record.id);
    timestamp.title = record.demo ? '示例没有音频' : segment.timing === 'chunk' ? '定位到这一转写片段的起点' : '定位回听';
    timestamp.addEventListener('click', () => seek(segment.start));
    const content = newNode('div'); content.append(newNode('p', 'transcript-text', segment.text));
    const meta = newNode('div', 'transcript-meta');
    meta.append(newNode('span', '', segment.speaker === 'teacher' ? '老师 · 由用户确认' : '说话人待确认'), newNode('span', '', segment.source === 'asr' ? (segment.timing === 'service' ? 'ASR · 服务时间戳' : 'ASR · 片段时间戳') : '手动文本'));
    if (record.marks?.some(m => segment.start !== null && m >= segment.start && m <= (segment.end ?? segment.start + 12))) meta.append(newNode('span', '', '★ 录音时标记'));
    content.append(meta);
    const edit = newNode('button', 'edit-button', '校对'); edit.addEventListener('click', () => editSegment(segment));
    row.append(timestamp, content, edit); $('#transcript').append(row);
  }
}
function seek(seconds) {
  const record = current(), audio = $('#player');
  if (!record?.audioCount || $('#player-wrap').hidden) { toast('这段原文没有可回听的音频。'); return; }
  audio.currentTime = Math.min(seconds, Math.max(0, (Number.isFinite(audio.duration) ? audio.duration : record.duration) - 0.05));
  audio.play().catch(() => toast('请先点击播放器的播放按钮。'));
}
function revealSource(id) {
  setTab('transcript');
  const row = all('.transcript-row').find(row => row.dataset.segmentId === id);
  if (!row) return;
  row.scrollIntoView({ behavior: 'smooth', block: 'center' }); row.classList.add('highlight'); setTimeout(() => row.classList.remove('highlight'), 2800);
  const segment = current()?.segments.find(s => s.id === id); if (segment?.start !== null && current()?.audioCount) seek(segment.start);
}
function renderSummary(record) {
  const host = $('#summary-content'); host.replaceChildren();
  $('#summarize').disabled = !record.segments.length || state.summarizing;
  $('#summarize').textContent = state.summarizing ? '正在整理…' : 'AI 整理';
  $('#extract').disabled = !record.segments.length || state.summarizing;
  const summary = record.summary;
  if (!summary) { host.append(newNode('div', 'empty-state', '让原文变得更好找。使用真实 AI 服务提炼要点，或点击“本地摘录”按顺序收集原文；本地摘录不会推测考点或会议决定。')); return; }
  if (record.summaryRevision !== record.revision) host.append(newNode('div', 'notice', '原文已更新，下方整理对应较早版本。请重新整理后再使用。'));
  const origin = newNode('div', 'summary-origin'); origin.append(newNode('span', '', summary.source === 'ai' ? `真实 AI 服务 · ${summary.model}` : '本地摘录 · 非 AI · 按原文顺序'), newNode('span', '', '请结合原文核对')); host.append(origin);
  host.append(newNode('p', 'summary-overview', summary.overview || '暂无概要。'));
  const sections = [['points', summary.source === 'ai' ? '内容要点' : '原文摘录', ''], ...(record.mode === 'class' ? [['teacherPoints', '老师明确强调', '需要老师身份标注和逐字原话'], ['inferences', 'AI 推测', '仅供复习，尚未经老师确认']] : [['conclusions', '会议结论', '只记录原文已确定的决定'], ['todos', '会议待办', '负责人和期限以原文为准']])];
  for (const [key, title, hint] of sections) {
    const section = newNode('section', 'summary-section' + (key === 'teacherPoints' ? ' teacher-section' : key === 'inferences' ? ' inference-section' : ''));
    const heading = newNode('h3', '', title); if (hint) heading.append(newNode('small', '', hint)); section.append(heading);
    if (!summary[key]?.length) section.append(newNode('p', 'subtle', key === 'teacherPoints' ? '暂未核验到老师明确强调的考点。请先校对说话人，勿将 AI 推测当作老师原话。' : summary.source === 'local' ? '本地摘录不生成这一类内容。' : '原文中没有足够依据，暂不列出。'));
    for (const [index, item] of (summary[key] || []).entries()) {
      const node = newNode('div', 'summary-item');
      if (key === 'todos') {
        const label = newNode('label', 'todo-check' + (item.done ? ' done' : '')), checkbox = newNode('input'); checkbox.type = 'checkbox'; checkbox.checked = Boolean(item.done);
        label.append(checkbox, newNode('span', '', item.text)); node.append(label);
        if (item.owner || item.due) node.append(newNode('div', 'subtle', [item.owner && '负责人：' + item.owner, item.due && '期限：' + item.due].filter(Boolean).join(' · ')));
        checkbox.addEventListener('change', () => {
          store.patchRecord(record.id, r => ({ summary: { ...r.summary, todos: r.summary.todos.map((t, i) => i === index ? { ...t, done: checkbox.checked } : t) } })).then(refresh).catch(error);
        });
      } else node.append(newNode('span', '', item.text));
      for (const id of item.sourceIds || []) {
        const source = record.segments.find(s => s.id === id); if (!source) continue;
        const button = newNode('button', 'source-button', source.start === null ? '查看原文' : '原文 ' + clock(source.start)); button.addEventListener('click', () => revealSource(id)); node.append(button);
      }
      if (item.quote) node.append(newNode('blockquote', '', '“' + item.quote + '”'));
      section.append(node);
    }
    host.append(section);
  }
}

async function generateSummary(local) {
  const record = current(); if (!record?.segments.length) throw new Error('请先导入或转写原文。');
  if (state.summarizing) return;
  if (!local && !state.service?.configured) { $('#settings-dialog').showModal(); throw new Error('请先配置真实 AI 服务，或使用标明“非 AI”的本地摘录。'); }
  state.summarizing = true; renderSummary(record);
  try {
    const summary = local ? localExtract(record) : await api('summarize', { mode: record.mode, segments: record.segments });
    await store.patchRecord(record.id, { summary, summaryRevision: record.revision });
    await refresh(); toast(local ? '已按原文顺序摘录，未调用 AI。' : '整理完成，可点击出处核对原文。');
  } finally { state.summarizing = false; if (current()) renderSummary(current()); }
}
function openImport() { $('#import-text').value = ''; $('#import-dialog').showModal(); }
function editSegment(segment) { state.editing = { recordId: state.selected, segmentId: segment.id }; $('#edit-text').value = segment.text; $('#edit-speaker').value = segment.speaker; $('#edit-dialog').showModal(); }
function download(blob, filename) { const url = URL.createObjectURL(blob), a = newNode('a'); a.href = url; a.download = filename.replace(/[\\/:*?"<>|]/g, '-'); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30_000); }
async function downloadAudio() {
  const record = current(); if (!record) return;
  const blob = await store.audioBlob(record, state.memoryAudio.get(record.id));
  if (!blob.size) throw new Error('此记录没有音频。');
  download(blob, record.title + (blob.type.includes('mp4') ? '.m4a' : blob.type.includes('ogg') ? '.ogg' : '.webm'));
}
async function backupRecord() {
  const record = current(); if (!record || state.backingUp) return;
  if (state.capture?.active && state.capture.recordId === record.id) throw new Error('请先结束录音后再备份。');
  state.backingUp = true; $('#confirm-backup').disabled = true;
  const saved = [];
  try {
    const files = [{ ext: 'md', body: new Blob([asMarkdown(record)]) }, { ext: 'json', body: new Blob([JSON.stringify(record, null, 2)]) }];
    const audio = await store.audioBlob(record, state.memoryAudio.get(record.id));
    if (audio.size) files.unshift({ ext: audio.type.includes('mp4') ? 'm4a' : audio.type.includes('ogg') ? 'ogg' : 'webm', body: audio });
    for (const file of files) {
      const response = await fetch('/api/backup?' + new URLSearchParams({ ext: file.ext, title: record.title }), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Tingzheni': '1' }, body: file.body, signal: AbortSignal.timeout(120_000) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || '本机备份失败。'); saved.push(result.savedPath);
    }
    state.backupId = record.id; $('#backup-dialog').close(); $('#backup-result').hidden = false; $('#backup-result').textContent = '已保存本机备份：' + saved.join('；'); toast('记录及已有原音频已保存到项目的 backups 文件夹。');
  } catch (e) { if (saved.length) { $('#backup-result').hidden = false; $('#backup-result').textContent = '部分文件已保存：' + saved.join('；') + '。其余文件未完成，请重试。'; } throw e; }
  finally { state.backingUp = false; $('#confirm-backup').disabled = false; }
}
async function loadSample() {
  if (state.capture?.active) throw new Error('请先结束当前录音，再试用示例。');
  const record = createRecord(state.mode, state.mode === 'class' ? '示例 · 公共经济学课堂' : '示例 · 社团活动筹备会');
  const lines = state.mode === 'class' ? [
    '[00:00] 今天我们学习公共物品的两个特征：非竞争性与非排他性。灯塔是常见的例子。',
    '[00:18] 老师：这两个特征是考试重点，大家要能分别解释，并举例说明搭便车问题。',
    '[00:36] 公共物品可能导致市场供给不足，因此需要讨论政府介入，但政府介入也有成本。',
    '[00:52] 下节课我们比较税收筹资和使用者付费。今天的课后任务是阅读教材第三章。',
  ] : [
    '[00:00] 我们讨论周六社团分享会。预计参加人数为三十人，活动预算上限为五百元。',
    '[00:18] 大家确认使用三楼活动室，时间定在周六下午两点。',
    '[00:34] 请小林在周四前确认投影仪并把场地照片发到群里。小周负责整理报名表，周五中午前给出人数。',
    '[00:55] 海报可以考虑用绿色，但今天还没有决定，等设计稿出来再讨论。',
  ];
  record.segments = parseTranscript(lines.join('\n'));
  if (record.mode === 'class') record.segments = record.segments.map(s => ({ ...s, speaker: 'teacher' }));
  record.state = 'done'; record.demo = true; record.revision = 1;
  await store.putRecord(record); state.selected = record.id; state.tab = 'transcript'; await refresh(); toast('已载入手写示例原文。没有模拟录音、ASR 或 AI 返回。');
}

bind('#new-record', 'click', newDraft);
bind('#record', 'click', startRecording);
bind('#finish', 'click', finishRecording);
bind('#pause', 'click', async () => {
  if (state.busy) return; state.busy = true; drawCapture();
  try { await state.capture.toggle(); await refresh(); } finally { state.busy = false; drawCapture(); }
});
bind('#mark', 'click', async () => { const cap = state.capture; if (!cap?.active) return; const at = cap.duration; await store.patchRecord(cap.recordId, r => ({ marks: [...r.marks, at] })); toast('已标记 ' + clock(at)); });
all('[data-mode]').forEach(button => button.addEventListener('click', () => {
  if (state.capture?.active) return;
  state.mode = button.dataset.mode;
  all('[data-mode]').forEach(b => { b.classList.toggle('selected', b === button); b.setAttribute('aria-pressed', String(b === button)); });
  $('#new-title').placeholder = state.mode === 'class' ? '例如：公共经济学 · 第三讲' : '例如：社团活动 · 筹备讨论';
}));
all('[data-filter]').forEach(button => button.addEventListener('click', () => { state.filter = button.dataset.filter; all('[data-filter]').forEach(b => b.classList.toggle('selected', b === button)); renderList(); }));
all('[data-tab]').forEach(button => button.addEventListener('click', () => setTab(button.dataset.tab)));
$('.tabs').addEventListener('keydown', e => { if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return; e.preventDefault(); const buttons = all('[data-tab]'), index = buttons.findIndex(b => b.dataset.tab === state.tab), next = buttons[(index + (e.key === 'ArrowRight' ? 1 : 2)) % 3]; setTab(next.dataset.tab); next.focus(); });
all('[data-close]').forEach(button => button.addEventListener('click', () => $('#' + button.dataset.close).close()));
for (const selector of ['#settings', '#service-status', '#configure-service']) bind(selector, 'click', () => $('#settings-dialog').showModal());
bind('#refresh-status', 'click', async () => { await fetchStatus(); toast('配置状态已刷新。修改 .env 后需要重启本机服务。'); });
bind('#cloud-consent', 'change', async () => { if ($('#cloud-consent').checked && state.selected) await pump(state.selected); if (current()) await renderQueue(current()); });
bind('#search', 'input', renderList);
bind('#sample', 'click', loadSample);
bind('#import', 'click', openImport);
bind('#welcome-import', 'click', openImport);
bind('#import-form', 'submit', async e => {
  e.preventDefault(); const text = $('#import-text').value.trim(); if (!text) return;
  const segments = parseTranscript(text); if (!segments.length) return;
  let record = current();
  if (!record) { record = createRecord(state.mode, $('#new-title').value || '导入的' + (state.mode === 'class' ? '课堂原文' : '会议原文')); record.state = 'done'; await store.putRecord(record); state.selected = record.id; }
  await store.patchRecord(record.id, r => ({ segments: [...r.segments, ...segments], revision: r.revision + 1 }));
  $('#import-dialog').close(); state.tab = 'transcript'; await refresh();
});
bind('#edit-form', 'submit', async e => {
  e.preventDefault(); const text = $('#edit-text').value.trim(); if (!text || !state.editing) return;
  const { recordId, segmentId } = state.editing;
  await store.patchRecord(recordId, r => ({ segments: r.segments.map(s => s.id === segmentId ? { ...s, text, speaker: $('#edit-speaker').value, edited: true } : s), revision: r.revision + 1 }));
  $('#edit-dialog').close(); await refresh();
});
bind('#detail-title', 'change', async () => { const record = current(); if (!record) return; await store.patchRecord(record.id, { title: $('#detail-title').value.trim() || record.title }); await refresh(); });
bind('#retry', 'click', async () => {
  if (!state.service?.configured) { $('#settings-dialog').showModal(); return; }
  if (!$('#cloud-consent').checked) throw new Error('请先勾选向服务发送音频与原文的许可。');
  if (state.selected) await pump(state.selected, true);
});
bind('#summarize', 'click', () => generateSummary(false));
bind('#extract', 'click', () => generateSummary(true));
bind('#export', 'click', () => { const record = current(); if (record) download(new Blob([asMarkdown(record)], { type: 'text/markdown;charset=utf-8' }), record.title + '.md'); });
bind('#download-audio', 'click', downloadAudio);
bind('#backup', 'click', () => $('#backup-dialog').showModal());
bind('#confirm-backup', 'click', backupRecord);
bind('#delete', 'click', () => $('#delete-dialog').showModal());
bind('#delete-form', 'submit', async e => {
  e.preventDefault(); const id = state.selected;
  if (state.capture?.active && state.capture.recordId === id || state.queues.has(id)) throw new Error('请等录音或转写结束后再删除。');
  await store.removeRecord(id); state.memoryAudio.delete(id); state.selected = null; state.audioKey = ''; $('#delete-dialog').close(); await refresh();
});
bind('#speed', 'change', () => { $('#player').playbackRate = Number($('#speed').value); });
$('#player').addEventListener('timeupdate', () => {
  const at = $('#player').currentTime, record = current(); if (!record) return;
  const eligible = record.segments.filter(s => s.start !== null && s.start <= at), id = eligible.at(-1)?.id;
  all('.transcript-row').forEach(row => row.classList.toggle('highlight', row.dataset.segmentId === id));
});
window.addEventListener('beforeunload', e => { if (state.capture?.active || state.memoryAudio.size) { e.preventDefault(); e.returnValue = ''; } });
document.addEventListener('visibilitychange', () => { if (!document.hidden) requestRefresh(); });

async function init() {
  await store.openStore();
  const locks = await navigator.locks?.query();
  const otherRecorder = locks?.held.some(lock => lock.name === 'tingzheni-microphone');
  for (const record of await store.listRecords()) {
    if (['recording', 'paused'].includes(record.state) && !otherRecorder) await store.patchRecord(record.id, { state: 'interrupted' });
    if (!otherRecorder) for (const piece of await store.listPieces(record.id)) if (piece.state === 'working') await store.putPiece({ ...piece, state: 'pending' });
  }
  await fetchStatus(); await refresh();
}
init().catch(e => error(e, true));
