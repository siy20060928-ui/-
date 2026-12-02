// This fixture validates wiring and failure behavior. It does not measure ASR or model quality.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/main.mjs';
import { configuration } from '../server/service.mjs';
import { encodeWav } from '../web/capture.js';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const output = path.resolve(process.env.QA_OUTPUT || 'test-results');
await fs.mkdir(output, { recursive: true });
const tone = new Float32Array(16000 * 40);
for (let i = 0; i < tone.length; i++) tone[i] = .1 * Math.sin(i / 16000 * Math.PI * 440 * 2);
const wavePath = path.join(output, 'test-tone.wav');
await fs.writeFile(wavePath, Buffer.from(encodeWav(tone, 16000)));
const results = [], errors = [], calls = [], verificationLimits = [];
let down = false;
const fixture = http.createServer(async (req, res) => {
  const buffers = []; for await (const chunk of req) buffers.push(chunk);
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/v1/audio/transcriptions') {
    if (down) { res.writeHead(503); res.end('{"error":"fixture failure"}'); return; }
    const request = new Request('http://fixture.local', { method: 'POST', headers: req.headers, body: Buffer.concat(buffers) });
    const form = await request.formData(); calls.push({ kind: 'asr', model: form.get('model'), bytes: form.get('file').size });
    res.end(JSON.stringify({ text: '这两个特征是考试重点，请大家记下来。' })); return;
  }
  if (req.url === '/v1/chat/completions') {
    const input = JSON.parse(Buffer.concat(buffers).toString());
    const { mode, segments } = JSON.parse(input.messages[1].content), id = segments[0].id;
    calls.push({ kind: 'summary', mode });
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ overview: '测试接口返回的概要（仅用于自动化验收）。', points: [{ text: '掌握两个特征', sourceIds: [id] }], teacherPoints: [{ text: '两个特征是明确强调的考点', sourceIds: [id], quote: '这两个特征是考试重点' }], inferences: [{ text: '可以对比两个概念进行复习，这是测试接口给出的推测。', sourceIds: [id] }], conclusions: mode === 'meeting' ? [{ text: '确定使用三楼活动室', sourceIds: [id] }] : [], todos: mode === 'meeting' ? [{ text: '确认投影仪', sourceIds: [id], owner: '小林', due: '周四前' }] : [] }) } }] })); return;
  }
  res.writeHead(404); res.end('{}');
});
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve('http://localhost:' + server.address().port)));
const fixtureUrl = await listen(fixture);
const app = createApp(configuration({ NEWAPI_URL: fixtureUrl + '/v1', NEWAPI_KEY: 'browser-fixture-only' }), fetch, { backupDir: path.join(output, 'saved-backups') });
const noKeyApp = createApp(configuration({}), fetch, { backupDir: path.join(output, 'saved-backups') });
const live = await listen(app), noKey = await listen(noKeyApp);
const browser = await chromium.launch({ channel: 'chrome', headless: true, downloadsPath: path.join(output, 'downloads'), args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--use-file-for-fake-audio-capture=' + wavePath, '--autoplay-policy=no-user-gesture-required'] });
const record = page => page.evaluate(async () => (await (await import('/storage.js')).listRecords())[0]);
const visible = async (page, selector) => page.locator(selector).waitFor({ state: 'visible', timeout: 20000 });
const check = name => { results.push({ name, passed: true }); console.log('PASS ' + name); };
const track = page => { page.on('pageerror', e => errors.push(e.message)); };
async function inspectDownload(page, download, name) {
  const bytes = Buffer.from(await page.evaluate(async url => [...new Uint8Array(await (await fetch(url)).arrayBuffer())], download.url()));
  const failure = await download.failure();
  if (failure) {
    const limit = '本机自动化 Chrome 发出了下载事件，但最终系统保存被取消（' + failure + '）。测试另行核对浏览器生成的完整文件字节；操作系统下载落盘仍需手动验收。';
    if (!verificationLimits.includes(limit)) verificationLimits.push(limit);
  } else assert.deepEqual(await fs.readFile(await download.path()), bytes);
  await fs.writeFile(path.join(output, name), bytes);
  return bytes;
}

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['microphone'], acceptDownloads: true });
  const page = await context.newPage(); track(page);
  await page.goto(noKey); await visible(page, '#service-notice');
  await page.locator('#record').click(); await visible(page, '#toast'); assert.match(await page.locator('#toast').innerText(), /同意/);
  check('未确认录音同意时不会申请麦克风');
  await page.locator('#sample').click(); await page.waitForSelector('.transcript-row');
  assert.equal(await page.locator('.time-button:not([disabled])').count(), 0);
  await page.locator('#tab-summary').click(); await page.locator('#summarize').click(); await visible(page, '#settings-dialog');
  await page.locator('#settings-dialog [data-close]').first().click();
  await page.locator('#extract').click(); await page.waitForSelector('.summary-overview');
  assert.match(await page.locator('.summary-origin').innerText(), /非 AI/);
  check('缺密钥不伪造 AI；示例无音频不生成可回听时间戳；本地摘录来源明确');
  await page.locator('#tab-map').click(); await page.waitForSelector('.map-root');
  const category = page.locator('.map-category').first(); await category.click(); assert.equal(await category.getAttribute('aria-expanded'), 'false'); await category.click();
  await page.locator('.map-tools button').nth(1).click(); assert.match(await page.locator('.map-tools').innerText(), /115%/);
  await page.locator('.map-leaf').first().click(); assert.equal(await page.locator('#tab-transcript').getAttribute('aria-selected'), 'true');
  check('思维导图收起、缩放、出处定位');
  await page.locator('.edit-button').first().click(); await page.locator('#edit-text').fill('第一段校对后的原文 <img src=x onerror=alert(1)>'); await page.locator('#edit-form button[type=submit]').click();
  await page.waitForFunction(() => document.querySelector('.transcript-text')?.textContent.includes('校对后'));
  assert.equal(await page.locator('.transcript img').count(), 0);
  await page.locator('#import').click(); await page.locator('#import-text').fill('没有时间戳的追加内容'); await page.locator('#import-form button[type=submit]').click();
  await page.waitForFunction(() => document.querySelectorAll('.transcript-row').length === 5);
  const latest = await record(page); assert.equal(latest.segments.at(-1).start, null);
  await page.reload(); await page.waitForSelector('.transcript-row'); assert.equal(await page.locator('.transcript-row').count(), 5);
  check('原文校对与追加、内容安全、刷新后本机持久化');
  const downloadEvent = page.waitForEvent('download'); await page.locator('#export').click(); const download = await downloadEvent;
  assert.match(download.suggestedFilename(), /\.md$/);
  assert.match((await inspectDownload(page, download, 'exported-notes.md')).toString('utf8'), /# 示例/);
  check('笔记导出事件与完整 Markdown 文件内容');
  await page.locator('.edit-button').first().click(); await page.locator('#edit-text').fill('今天我们学习公共物品的两个特征：非竞争性与非排他性。灯塔是常见的例子。'); await page.locator('#edit-form button[type=submit]').click(); await page.locator('#edit-dialog').waitFor({ state: 'hidden' });
  await page.locator('#tab-summary').click(); await page.locator('#extract').click(); await page.waitForSelector('.summary-overview');
  await page.locator('#toast').evaluate(node => { node.hidden = true; });
  await page.screenshot({ path: path.join(output, 'desktop.png'), fullPage: true });
  await page.locator('#tab-map').click(); await page.waitForSelector('.map-root'); await page.screenshot({ path: path.join(output, 'mindmap.png'), fullPage: true }); await page.locator('#tab-summary').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: path.join(output, 'mobile.png'), fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  check('桌面与390px移动端布局无横向溢出');
  await page.locator('#delete').click(); await page.locator('#delete-form button[type=submit]').click(); await visible(page, '#welcome'); assert.equal((await page.evaluate(async () => (await import('/storage.js')).listRecords())).length, 0);
  check('删除记录和本机数据');
  await page.locator('#consent').check(); await page.locator('#record').click(); await visible(page, '#pause');
  await page.waitForFunction(() => document.querySelector('#record-clock').textContent >= '00:02'); await page.locator('#finish').click(); await visible(page, '#player-wrap');
  assert.equal(calls.length, 0); assert.equal((await record(page)).segments.length, 0);
  assert.ok((await page.evaluate(async () => { const s = await import('/storage.js'); const r = (await s.listRecords())[0]; return s.listPieces(r.id); })).some(p => p.state === 'pending'));
  check('未配置且未授予发送许可时仍可录音保存，内容不发送外部服务');
  await context.close();

  const liveContext = await browser.newContext({ viewport: { width: 1280, height: 960 }, permissions: ['microphone'], acceptDownloads: true });
  const capturePage = await liveContext.newPage(); track(capturePage);
  await capturePage.goto(live); await capturePage.locator('#consent').check(); await capturePage.locator('#cloud-consent').check(); await capturePage.locator('#new-title').fill('浏览器录音链路验收'); await capturePage.locator('#record').click(); await visible(capturePage, '#pause');
  await capturePage.waitForFunction(() => document.querySelector('#record-clock').textContent >= '00:03');
  const second = await liveContext.newPage(); track(second); await second.goto(live); await second.locator('#consent').check(); await second.locator('#record').click(); await visible(second, '#toast'); assert.match(await second.locator('#toast').innerText(), /另一个/); await second.close();
  check('跨标签页麦克风互斥');
  await capturePage.locator('#pause').click(); await capturePage.waitForFunction(() => document.querySelector('#pause').textContent === '继续录音');
  const pausedAt = await capturePage.locator('#record-clock').innerText();
  await new Promise(resolve => setTimeout(resolve, 1600)); assert.equal(await capturePage.locator('#record-clock').innerText(), pausedAt);
  check('真实 MediaRecorder 与 AudioWorklet 采集，暂停不计入录音时长');
  await capturePage.locator('#pause').click(); await capturePage.waitForFunction(() => document.querySelector('#pause').textContent === '暂停');
  await capturePage.waitForFunction(() => document.querySelector('#record-clock').textContent >= '00:16', { timeout: 25000 });
  await capturePage.locator('#mark').click(); await capturePage.locator('#finish').click(); await visible(capturePage, '#player-wrap');
  await capturePage.waitForFunction(async () => { const s = await import('/storage.js'); return (await s.listRecords())[0].segments.length >= 2; }, { timeout: 20000 });
  const captured = await record(capturePage); assert.ok(captured.duration >= 16 && captured.duration < 20); assert.ok(captured.audioCount >= 5); assert.ok(captured.marks.length === 1); assert.ok(calls.some(call => call.kind === 'asr' && call.bytes > 1000));
  check('继续、结束、分片保存、真实 HTTP multipart 网关协议（测试服务）、标记');
  const audioDownload = capturePage.waitForEvent('download'); await capturePage.locator('#download-audio').click(); const audioFile = await audioDownload; assert.match(audioFile.suggestedFilename(), /\.webm$/); const audioBytes = await inspectDownload(capturePage, audioFile, 'recorded-audio.webm'); assert.ok(audioBytes.length > 1000); assert.equal(audioBytes.subarray(0, 4).toString('hex'), '1a45dfa3');
  await capturePage.locator('#player').evaluate(async a => { await a.play(); });
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.ok(await capturePage.locator('#player').evaluate(a => a.currentTime > 0));
  await capturePage.locator('.time-button:not([disabled])').nth(1).click();
  await new Promise(resolve => setTimeout(resolve, 400));
  const playbackAt = await capturePage.locator('#player').evaluate(a => a.currentTime);
  assert.ok(playbackAt >= captured.segments[1].start - .5, '点击时间戳应回听对应片段，实际 ' + playbackAt);
  await capturePage.locator('#player').evaluate(a => a.pause());
  check('原音频可播放、导出完整 WebM，并按分片时间戳定位回听');
  await capturePage.locator('#tab-summary').click(); await capturePage.locator('#summarize').click();
  await capturePage.waitForSelector('.summary-overview'); assert.equal((await record(capturePage)).summary.teacherPoints.length, 0);
  await capturePage.locator('#tab-transcript').click(); await capturePage.locator('.edit-button').first().click(); await capturePage.locator('#edit-speaker').selectOption('teacher'); await capturePage.locator('#edit-form button[type=submit]').click(); await capturePage.locator('#edit-dialog').waitFor({ state: 'hidden' });
  await capturePage.locator('#tab-summary').click(); await capturePage.locator('#summarize').click();
  await capturePage.waitForFunction(async () => (await (await import('/storage.js')).listRecords())[0].summary?.teacherPoints.length === 1);
  assert.match(await capturePage.locator('.teacher-section').innerText(), /考试重点/); assert.match(await capturePage.locator('.inference-section').innerText(), /仅供复习/);
  check('真实 HTTP AI 协议（测试服务）、老师身份与原话校验、推测独立标注');
  await capturePage.reload(); await visible(capturePage, '#player-wrap'); assert.ok((await record(capturePage)).segments.length >= 2); assert.equal((await record(capturePage)).summary.teacherPoints.length, 1);
  check('录音、原文、整理结果刷新后恢复');

  await capturePage.locator('#new-record').click(); await capturePage.locator('#cloud-consent').check(); await capturePage.locator('#consent').check(); down = true;
  await capturePage.locator('#record').click(); await visible(capturePage, '#pause');
  await capturePage.waitForFunction(() => document.querySelector('#record-clock').textContent >= '00:02'); await capturePage.locator('#finish').click(); await visible(capturePage, '#player-wrap');
  await capturePage.waitForFunction(() => document.querySelector('#queue-state').textContent.includes('失败'));
  assert.ok((await record(capturePage)).audioCount > 0);
  down = false; await capturePage.locator('#retry').click();
  await capturePage.waitForFunction(async () => (await (await import('/storage.js')).listRecords())[0].segments.length > 0);
  check('服务失败不丢原声，片段保留后可重试');
  await capturePage.locator('#new-record').click(); await capturePage.locator('[data-mode=meeting]').click(); await capturePage.locator('#welcome-import').click(); await capturePage.locator('#import-text').fill('会议确定使用三楼活动室。请小林周四前确认投影仪。'); await capturePage.locator('#import-form button[type=submit]').click(); await capturePage.locator('#import-dialog').waitFor({ state: 'hidden' });
  await capturePage.locator('#tab-summary').click(); await capturePage.locator('#summarize').click();
  await capturePage.waitForFunction(async () => (await (await import('/storage.js')).listRecords())[0].summary?.todos.length === 1);
  assert.match(await capturePage.locator('#summary-content').innerText(), /小林/);
  await capturePage.locator('.todo-check input').check();
  await capturePage.waitForFunction(async () => (await (await import('/storage.js')).listRecords())[0].summary?.todos[0].done === true);
  await capturePage.reload(); await capturePage.locator('#tab-summary').click(); await visible(capturePage, '.todo-check input'); assert.equal(await capturePage.locator('.todo-check input').isChecked(), true);
  check('会议结论、负责人、期限和待办完成状态持久化');
  await liveContext.close();

  const faultContext = await browser.newContext({ permissions: ['microphone'], acceptDownloads: true });
  await faultContext.addInitScript(() => {
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => { const stream = await original(constraints); window.__qaStream = stream; return stream; };
  });
  const faultPage = await faultContext.newPage(); track(faultPage); await faultPage.goto(noKey); await faultPage.locator('#consent').check(); await faultPage.locator('#record').click(); await visible(faultPage, '#pause');
  await faultPage.waitForFunction(() => document.querySelector('#record-clock').textContent >= '00:02');
  await faultPage.evaluate(() => { const track = window.__qaStream.getAudioTracks()[0]; track.stop(); track.dispatchEvent(new Event('ended')); });
  await visible(faultPage, '#recovery'); await visible(faultPage, '#player-wrap');
  const faulted = await record(faultPage); assert.equal(faulted.state, 'interrupted');
  await faultPage.locator('#record').click(); await visible(faultPage, '#pause'); await faultPage.locator('#finish').click(); await faultPage.locator('#pause').waitFor({ state: 'hidden' });
  check('麦克风断开保留录音并释放占用，可再次录音（故障注入）');
  await faultPage.locator('#record').click(); await visible(faultPage, '#pause'); await faultPage.waitForFunction(() => document.querySelector('#record-clock').textContent >= '00:03'); await faultPage.reload();
  await visible(faultPage, '#recovery'); await visible(faultPage, '#player-wrap');
  check('页面意外中断后可恢复已存片段（故障注入）');
  await faultContext.close();

  const quotaContext = await browser.newContext({ permissions: ['microphone'], acceptDownloads: true });
  await quotaContext.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(...args) { if (this.name === 'audio') throw new DOMException('Test storage full', 'QuotaExceededError'); return put.apply(this, args); };
  });
  const quotaPage = await quotaContext.newPage(); track(quotaPage); await quotaPage.goto(noKey); await quotaPage.locator('#consent').check(); await quotaPage.locator('#record').click(); await visible(quotaPage, '#pause');
  await quotaPage.waitForFunction(() => document.querySelector('#record-clock').textContent >= '00:02'); await quotaPage.locator('#finish').click(); await visible(quotaPage, '#save-warning');
  const rescueDownload = quotaPage.waitForEvent('download'); await quotaPage.locator('#download-audio').click(); const rescue = await rescueDownload; const rescuedBytes = await inspectDownload(quotaPage, rescue, 'rescued-audio.webm'); assert.ok(rescuedBytes.length > 1000); assert.equal(rescuedBytes.subarray(0, 4).toString('hex'), '1a45dfa3');
  check('本机保存失败时警示并可生成完整原音频供导出（故障注入）');
  await quotaPage.locator('#backup').click(); await quotaPage.locator('#confirm-backup').click(); await visible(quotaPage, '#backup-result');
  const savedFiles = await fs.readdir(path.join(output, 'saved-backups'));
  assert.equal(savedFiles.length, 3); const savedAudio = await fs.readFile(path.join(output, 'saved-backups', savedFiles.find(f => f.endsWith('.webm')))); assert.deepEqual(savedAudio, rescuedBytes); assert.ok(savedFiles.some(f => f.endsWith('.json'))); assert.ok(savedFiles.some(f => f.endsWith('.md')));
  check('本机备份实际写入原音频、笔记、JSON，救回文件与录音字节一致');
  await quotaContext.close();
  const deniedContext = await browser.newContext();
  await deniedContext.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Test denied', 'NotAllowedError'); }; });
  const deniedPage = await deniedContext.newPage(); track(deniedPage); await deniedPage.goto(noKey); await deniedPage.locator('#consent').check(); await deniedPage.locator('#record').click(); await visible(deniedPage, '#toast'); assert.match(await deniedPage.locator('#toast').innerText(), /麦克风权限/);
  check('麦克风权限拒绝时给出可操作提示（故障注入）');
  await deniedContext.close();
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(output, 'browser-results.json'), JSON.stringify({ note: 'ASR / LLM 使用独立测试服务；音频输入为生成的440Hz测试音，不是真实识别效果验收。', results, verificationLimits, gatewayCalls: calls, browserErrors: errors }, null, 2));
  for (const limit of verificationLimits) console.log('VERIFICATION LIMIT: ' + limit);
  console.log(`${results.length} browser checks passed; artifacts: ${output}`);
} catch (e) {
  await fs.writeFile(path.join(output, 'browser-failure.json'), JSON.stringify({ error: e.stack, results, browserErrors: errors }, null, 2));
  throw e;
} finally { await browser.close(); app.close(); noKeyApp.close(); fixture.close(); }
