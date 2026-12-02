import { spawn } from 'node:child_process';
import { createApp } from './main.mjs';
import { configuration } from './service.mjs';

const port = Number(process.env.PORT || 3210);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须是 1–65535 的整数。');
const url = `http://localhost:${port}`;
const openBrowser = () => {
  if (process.platform === 'win32') {
    const child = spawn('cmd.exe', ['/d', '/c', 'start', '', url], { windowsHide: true, stdio: 'ignore' });
    child.on('error', () => console.log('请在浏览器打开 ' + url));
  } else console.log('请在浏览器打开 ' + url);
};
const server = createApp(configuration());
server.requestTimeout = 200000;
server.on('error', async e => {
  if (e.code === 'EADDRINUSE') {
    try {
      const response = await fetch(url + '/api/status', { signal: AbortSignal.timeout(2500) });
      const status = await response.json();
      if (response.ok && status.storage === 'browser' && status.chunkSeconds === 12) { openBrowser(); console.log('听着呢已经在运行。'); return; }
    } catch {}
  }
  console.error('启动失败：' + e.message + '。可以在 .env 修改 PORT。'); process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => { console.log('听着呢已启动：' + url + '\n保持此窗口打开；按 Ctrl+C 停止。'); openBrowser(); });
