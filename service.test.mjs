import test from 'node:test';
import assert from 'node:assert/strict';
import { configuration, transcribe, summarize, validateSummary } from '../server/service.mjs';
import { createApp } from '../server/main.mjs';
import { encodeWav } from '../web/capture.js';
import { parseTranscript, localExtract } from '../web/model.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const config = configuration({ NEWAPI_URL: 'http://127.0.0.1:9999/v1', NEWAPI_KEY: 'unit-test-key' });
const wav = () => Buffer.from(encodeWav(new Float32Array(16000).fill(0.05), 16000));
const segments = [
  { id: 's1', text: '这两个特征是考试重点，请大家记下来。', speaker: 'teacher' },
  { id: 's2', text: '请小林周四前确认投影仪。', speaker: 'unknown' },
];
const raw = () => ({ overview: '测试概要', points: [{ text: '两个特征', sourceIds: ['s1'] }], teacherPoints: [{ text: '掌握两个特征', sourceIds: ['s1'], quote: '这两个特征是考试重点' }], inferences: [], conclusions: [], todos: [{ text: '确认投影仪', sourceIds: ['s2'], owner: '小林', due: '周四前' }] });

test('缺密钥时显式失败，不返回模拟转写', async () => {
  await assert.rejects(transcribe(configuration({}), wav()), /尚未配置/);
  assert.equal(configuration({ NEWAPI_KEY: 'key' }).ready, false);
});
test('真实兼容接口发送 multipart WAV、模型、服务端密钥，纯文本只得到片段时间戳', async () => {
  const result = await transcribe(config, wav(), async (url, init) => {
    assert.equal(url, config.base + '/audio/transcriptions');
    assert.equal(init.headers.Authorization, 'Bearer unit-test-key');
    assert.equal(init.body.get('model'), 'fdl-asr');
    assert.equal(init.body.get('file').type, 'audio/wav');
    assert.equal(init.body.get('file').size, 32044);
    return Response.json({ text: '真实接口测试返回' });
  });
  assert.deepEqual(result.segments, [{ text: '真实接口测试返回', start: 0, end: 1, timing: 'chunk' }]);
});
test('保留服务有效时间戳，拒绝超出音频范围的时间', async () => {
  const result = await transcribe(config, wav(), async () => Response.json({ text: '一二', segments: [{ text: '一', start: .1, end: .4 }, { text: '二', start: 8, end: 9 }] }));
  assert.equal(result.segments.length, 1); assert.equal(result.segments[0].timing, 'service');
});
test('无效 WAV 和超过30秒的音频不会发往服务', async () => {
  const fail = () => { assert.fail('不应调用外部服务'); };
  await assert.rejects(transcribe(config, Buffer.from('invalid'), fail), /有效的 WAV/);
  await assert.rejects(transcribe(config, Buffer.from(encodeWav(new Float32Array(16000 * 31), 16000)), fail), /30 秒/);
});
test('老师考点必须有已标注说话人、真实引用、强调用语和有效出处', () => {
  assert.equal(validateSummary(raw(), segments, 'class').teacherPoints.length, 1);
  assert.equal(validateSummary(raw(), segments.map(s => ({ ...s, speaker: 'unknown' })), 'class').teacherPoints.length, 0);
  const invented = raw(); invented.teacherPoints[0].quote = '下次一定会考这个';
  assert.equal(validateSummary(invented, segments, 'class').teacherPoints.length, 0);
  const uncertain = raw(); uncertain.teacherPoints[0].quote = '这不是考试重点';
  assert.equal(validateSummary(uncertain, [{ id: 's1', text: '这不是考试重点', speaker: 'teacher' }], 'class').teacherPoints.length, 0);
  invented.teacherPoints[0].sourceIds = ['not-real'];
  assert.equal(validateSummary(invented, segments, 'class').teacherPoints.length, 0);
});
test('会议保留真实负责人和期限，清空编造字段，课堂与会议分类独立', () => {
  const summary = validateSummary(raw(), segments, 'meeting');
  assert.equal(summary.todos[0].owner, '小林'); assert.equal(summary.todos[0].due, '周四前'); assert.equal(summary.teacherPoints.length, 0);
  const invented = raw(); invented.todos[0].owner = '开发组'; invented.todos[0].due = '明天';
  const sanitized = validateSummary(invented, segments, 'meeting');
  assert.equal(sanitized.todos[0].owner, ''); assert.equal(sanitized.todos[0].due, '');
  assert.equal(validateSummary(raw(), segments, 'class').todos.length, 0);
});
test('AI 格式错误、内容截断和网关失败都明确报错', async () => {
  await assert.rejects(summarize(config, segments, 'class', async () => Response.json({ choices: [{ message: { content: 'not-json' } }] })), /有效的整理/);
  await assert.rejects(summarize(config, segments, 'class', async () => Response.json({ choices: [{ finish_reason: 'length' }] })), /截断/);
  await assert.rejects(transcribe(config, wav(), async () => new Response('secret internal error', { status: 401 })), e => e.message.includes('401') && !e.message.includes('secret'));
});
test('整理请求遵循真实接口，来源校验后输出', async () => {
  const result = await summarize(config, segments, 'meeting', async (url, init) => {
    assert.equal(url, config.base + '/chat/completions');
    const body = JSON.parse(init.body); assert.equal(body.model, 'qwen3.8-27b'); assert.equal(JSON.parse(body.messages[1].content).mode, 'meeting');
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(raw()) } }] });
  });
  assert.equal(result.source, 'ai'); assert.equal(result.todos[0].owner, '小林');
});
test('手动原文不捏造时间戳，本地摘录清楚标记来源，超长段落不静默截断', async () => {
  const parsed = parseTranscript('第一段没有时间\n[01:23] 有时间的一段\n1:02:03 小时格式');
  assert.equal(parsed[0].start, null); assert.equal(parsed[1].start, 83); assert.equal(parsed[2].start, 3723);
  const summary = localExtract({ segments: parsed });
  assert.equal(summary.source, 'local'); assert.equal(summary.teacherPoints.length, 0);
  await assert.rejects(summarize(config, [{ id: 'long', text: '字'.repeat(10001) }], 'class'), /拆成多段/);
});
test('HTTP 边界：页面、健康状态、密钥不泄漏、非法来源与路径被阻止', async t => {
  const app = createApp(config, async () => Response.json({ text: '测试' }));
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.address().port;
  const page = await fetch(base); assert.equal(page.status, 200); assert.match(await page.text(), /听着呢/);
  const status = await (await fetch(base + '/api/status')).json(); assert.equal(status.configured, true); assert.ok(!JSON.stringify(status).includes('unit-test-key'));
  assert.equal((await fetch(base + '/.env')).status, 404);
  assert.equal((await fetch(base + '/api/transcribe', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav() })).status, 403);
  assert.equal((await fetch(base + '/api/transcribe', { method: 'POST', headers: { 'Origin': 'https://evil.invalid', 'X-Tingzheni': '1', 'Content-Type': 'audio/wav' }, body: wav() })).status, 403);
  const response = await fetch(base + '/api/transcribe', { method: 'POST', headers: { 'Origin': base, 'X-Tingzheni': '1', 'Content-Type': 'audio/wav' }, body: wav() });
  assert.equal(response.status, 200); assert.equal((await response.json()).segments[0].text, '测试');
});
test('用户主动本机备份可在缺密钥时保存文件，文件名不能逃出备份目录', async t => {
  const output = process.env.QA_OUTPUT || fileURLToPath(new URL('../test-results/', import.meta.url));
  await fs.mkdir(output, { recursive: true });
  const backupDir = await fs.mkdtemp(path.join(output, 'backup-unit-'));
  const app = createApp(configuration({}), fetch, { backupDir });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve)); t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.address().port;
  const response = await fetch(base + '/api/backup?' + new URLSearchParams({ ext: 'md', title: '../../test' }), { method: 'POST', headers: { Origin: base, 'X-Tingzheni': '1' }, body: '# 本机备份测试' });
  assert.equal(response.status, 201); const result = await response.json();
  assert.equal(path.dirname(result.savedPath), backupDir); assert.equal(await fs.readFile(result.savedPath, 'utf8'), '# 本机备份测试');
  assert.equal((await fetch(base + '/api/backup?ext=exe', { method: 'POST', headers: { Origin: base, 'X-Tingzheni': '1' }, body: 'x' })).status, 400);
});
