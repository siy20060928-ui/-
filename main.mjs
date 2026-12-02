import http from 'node:http';
import { readFile, mkdir, writeFile, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { configuration, transcribe, summarize, ServiceError } from './service.mjs';

const root = fileURLToPath(new URL('../web/', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const assets = new Set(['/', '/index.html', '/boot.js', '/app.js', '/style.css', '/storage.js', '/capture.js', '/pcm-worklet.js', '/model.js', '/map.js', '/icon.svg']);

async function body(req, max) {
  const chunks = []; let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > max) throw new ServiceError('请求太大。', 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function json(res, status, value) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); }

export function createApp(config = configuration(), fetcher = fetch, options = {}) {
  const backupDir = options.backupDir || fileURLToPath(new URL('../backups/', import.meta.url));
  const publicUrl = process.env.PUBLIC_URL || (process.env.CODESPACE_NAME && process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN ? `https://${process.env.CODESPACE_NAME}-${process.env.PORT || 3210}.${process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}` : '');
  let publicOrigin = '';
  try { if (publicUrl) publicOrigin = new URL(publicUrl).origin; } catch {}
  let inFlight = 0;
  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self' blob:; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    try {
      // Loopback only. Host validation and same-origin POSTs prevent drive-by use of the local API key.
      const host = req.headers.host || '';
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) && !(publicOrigin && host === new URL(publicOrigin).host)) throw new ServiceError('访问地址未配置。', 403);
      if (req.method === 'POST' && ((req.headers.origin !== `http://${host}` && (!publicOrigin || req.headers.origin !== publicOrigin)) || req.headers['x-tingzheni'] !== '1')) throw new ServiceError('请求来源无效。', 403);
      const url = new URL(req.url, `http://${host}`);
      if (url.pathname === '/api/status' && req.method === 'GET') return json(res, 200, { configured: config.ready, asrModel: config.asrModel, llmModel: config.llmModel, storage: 'browser', chunkSeconds: 12 });
      if (url.pathname === '/api/backup' && req.method === 'POST') {
        if (inFlight >= 4) throw new ServiceError('已有任务处理中，请稍后重试。', 429);
        const extension = url.searchParams.get('ext');
        if (!['md', 'json', 'webm', 'm4a', 'ogg'].includes(extension)) throw new ServiceError('备份文件类型无效。');
        const title = (url.searchParams.get('title') || '听着呢').replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').slice(0, 60);
        const filename = `${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}-${title}.${extension}`;
        const target = path.join(backupDir, filename), temp = target + '.partial';
        inFlight++;
        try {
          const bytes = await body(req, 128 * 1024 * 1024);
          await mkdir(backupDir, { recursive: true });
          await writeFile(temp, bytes, { flag: 'wx' }); await rename(temp, target);
          return json(res, 201, { savedPath: target, bytes: bytes.length });
        } catch (e) {
          await unlink(temp).catch(() => {});
          if (e instanceof ServiceError) throw e;
          throw new ServiceError('本机备份未能写入文件夹，请检查磁盘空间或文件夹权限。原浏览器记录仍保留。', 500);
        } finally { inFlight--; }
      }
      if (req.method === 'POST' && ['/api/transcribe', '/api/summarize'].includes(url.pathname)) {
        if (inFlight >= 4) throw new ServiceError('已有任务处理中，请稍后重试。', 429);
        if (!config.ready) throw new ServiceError('尚未配置真实服务。请按说明填写 .env 后重启。', 503);
        inFlight++;
        try {
          if (url.pathname === '/api/transcribe') {
            if (!req.headers['content-type']?.startsWith('audio/wav')) throw new ServiceError('需要 WAV 音频。', 415);
            return json(res, 200, await transcribe(config, await body(req, 1024 * 1024), fetcher));
          }
          if (!req.headers['content-type']?.startsWith('application/json')) throw new ServiceError('需要 JSON。', 415);
          let data;
          try { data = JSON.parse((await body(req, 1024 * 1024)).toString('utf8')); } catch (e) { if (e instanceof ServiceError) throw e; throw new ServiceError('JSON 格式错误。'); }
          return json(res, 200, await summarize(config, data.segments, data.mode, fetcher));
        } finally { inFlight--; }
      }
      if (req.method !== 'GET' || !assets.has(url.pathname)) throw new ServiceError('没有这个页面。', 404);
      const file = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    } catch (e) { if (!res.headersSent) json(res, e.status || 500, { error: e instanceof ServiceError ? e.message : '服务暂时出错，请稍后重试。' }); else res.end(); }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3210);
  const config = configuration();
  const server = createApp(config);
  server.requestTimeout = 200_000;
  server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `端口 ${port} 已被使用，请在 .env 修改 PORT。` : e.message); process.exitCode = 1; });
  server.listen(port, '127.0.0.1', () => console.log(`听着呢已启动：http://localhost:${port}\n真实 ASR / AI：${config.ready ? '已配置（请实际验证服务权限）' : '未配置；可录音、导入原文、本地摘录和回放'}\n仅监听本机。按 Ctrl+C 停止。`));
}
