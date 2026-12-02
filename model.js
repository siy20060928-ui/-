export const clock = seconds => {
  const s = Math.max(0, Math.floor(seconds || 0));
  return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
export function createRecord(mode, title = '') {
  const now = new Date().toISOString();
  return { id: crypto.randomUUID(), mode, title: title.trim() || `未命名${mode === 'class' ? '课堂' : '会议'}`, createdAt: now, updatedAt: now, duration: 0, state: 'draft', segments: [], summary: null, summaryRevision: -1, revision: 0, marks: [], audioCount: 0 };
}
export function parseTranscript(text) {
  return text.split(/\r?\n/).filter(s => s.trim()).map((line, i) => {
    const match = line.trim().match(/^\[?(?:(\d{1,3}):)?(\d{1,2}):(\d{2})(?:\.\d+)?\]?\s+(.+)$/);
    return { id: `manual-${crypto.randomUUID()}`, text: match ? match[4].trim() : line.trim(), start: match ? Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null, end: null, timing: match ? 'manual' : 'none', source: 'manual', speaker: 'unknown' };
  });
}
export function localExtract(record) {
  const points = record.segments.slice(0, 12).map(s => ({ text: s.text, sourceIds: [s.id] }));
  return { source: 'local', overview: points.slice(0, 2).map(p => p.text).join('\n'), points, teacherPoints: [], inferences: [], conclusions: [], todos: [], generatedAt: new Date().toISOString() };
}
export function asMarkdown(record) {
  const out = [`# ${record.title}`, `${record.mode === 'class' ? '课堂' : '会议'} · ${record.createdAt} · ${clock(record.duration)}`];
  const summary = record.summary;
  if (summary) {
    out.push(`\n整理来源：${summary.source === 'ai' ? '真实 AI 服务 / ' + summary.model : '本地摘录（非 AI，按原文顺序）'}${record.summaryRevision !== record.revision ? '；原文已更新，整理待刷新' : ''}`, '\n## 概要\n' + summary.overview);
    for (const [key, title] of [['points', '要点'], ['teacherPoints', '老师明确强调（说话人由用户标注）'], ['inferences', 'AI 推测（仅供复习）'], ['conclusions', '会议结论'], ['todos', '会议待办']]) {
      if (!summary[key]?.length) continue;
      out.push('\n## ' + title);
      for (const item of summary[key]) out.push(`- ${key === 'todos' ? `[${item.done ? 'x' : ' '}] ` : ''}${item.text}${item.owner ? ` · ${item.owner}` : ''}${item.due ? ` · ${item.due}` : ''}${item.quote ? `\n  原话：${item.quote}` : ''}\n  出处：${item.sourceIds.map(id => { const s = record.segments.find(s => s.id === id); return s ? `${s.start === null ? '无时间戳' : clock(s.start)} ${s.text}` : id; }).join('；')}`);
    }
  }
  out.push('\n## 录音原文');
  for (const s of record.segments) out.push(`\n${s.start === null ? '[无时间戳]' : '[' + clock(s.start) + ']'} ${s.speaker === 'teacher' ? '[老师：用户标注]' : '[说话人待确认]'} ${s.text}`);
  return out.join('\n');
}
