import { putAudio, patchRecord, putPiece, getRecord } from './storage.js';

export function encodeWav(samples, sourceRate, targetRate = 16000) {
  const length = Math.floor(samples.length * targetRate / sourceRate);
  const buffer = new ArrayBuffer(44 + length * 2), view = new DataView(buffer);
  const text = (at, s) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); view.setUint32(4, buffer.byteLength - 8, true); text(8, 'WAVE'); text(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, targetRate, true); view.setUint32(28, targetRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, length * 2, true);
  for (let i = 0; i < length; i++) {
    // Averaging samples avoids the strongest aliasing when a browser cannot run a 16 kHz context.
    const from = i * sourceRate / targetRate, to = (i + 1) * sourceRate / targetRate;
    let sum = 0, weight = 0;
    for (let j = Math.floor(from); j < Math.ceil(to) && j < samples.length; j++) {
      const w = Math.max(0, Math.min(j + 1, to) - Math.max(j, from)); sum += samples[j] * w; weight += w;
    }
    const n = Math.max(-1, Math.min(1, sum / (weight || 1)));
    view.setInt16(44 + i * 2, Math.round(n * (n < 0 ? 32768 : 32767)), true);
  }
  return buffer;
}

export class Capture {
  constructor({ onChange, onPiece, onError, onEnd }) { Object.assign(this, { onChange, onPiece, onError, onEnd, active: false, paused: false, tasks: new Set(), volatileAudio: [], volatilePieces: [], seq: 0, pieceIndex: 0, pcmParts: [], pcmLength: 0, pcmOffset: 0, elapsed: 0, acks: new Map() }); }
  get duration() { return this.elapsed + (this.active && !this.paused && !this.stopping ? (performance.now() - this.runAt) / 1000 : 0); }
  task(promise) { this.tasks.add(promise); promise.catch(e => this.onError(e)).finally(() => this.tasks.delete(promise)); }
  async start(record) {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error('录音需要 localhost 或 HTTPS，请用提供的本机地址打开。');
    if (!window.MediaRecorder) throw new Error('此浏览器不能录音，请改用较新的 Chrome 或 Edge。');
    this.recordId = record.id;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }, video: false });
      const Audio = window.AudioContext || window.webkitAudioContext;
      try { this.context = new Audio({ sampleRate: 16000 }); } catch { this.context = new Audio(); }
      await this.context.resume();
      await this.context.audioWorklet.addModule('/pcm-worklet.js');
      const source = this.context.createMediaStreamSource(this.stream);
      this.node = new AudioWorkletNode(this.context, 'pcm-collector');
      const silent = this.context.createGain(); silent.gain.value = 0;
      source.connect(this.node).connect(silent).connect(this.context.destination);
      this.node.port.onmessage = ({ data }) => {
        if (data.ack) { this.acks.get(data.ack)?.(); this.acks.delete(data.ack); return; }
        if (!data.samples?.length) return;
        this.pcmParts.push(data.samples); this.pcmLength += data.samples.length;
        const rms = Math.sqrt(data.samples.reduce((sum, n) => sum + n * n, 0) / data.samples.length);
        this.level = Math.min(1, Math.sqrt(rms) * 2); this.onChange();
        if (this.pcmLength >= this.context.sampleRate * 12) this.flushPCM();
      };
      const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t));
      this.recorder = new MediaRecorder(this.stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 64000 });
      this.recorder.ondataavailable = e => {
        if (!e.data.size) return;
        const seq = this.seq++, audio = { seq, blob: e.data };
        this.volatileAudio.push(audio);
        this.task((async () => {
          await putAudio(record.id, seq, e.data);
          this.volatileAudio = this.volatileAudio.filter(a => a !== audio);
          await patchRecord(record.id, { duration: this.duration, audioCount: seq + 1 });
          this.onChange();
        })());
      };
      this.recorder.onerror = () => { this.onError(new Error('录音器发生错误，已收到的片段仍可回放。')); this.finish('interrupted').catch(e => this.onError(e)); };
      this.stream.getAudioTracks()[0].addEventListener('ended', () => { if (this.active && !this.stopping) { this.onError(new Error('麦克风已断开，正在保存收到的音频。')); this.finish('interrupted').catch(e => this.onError(e)); } });
      this.active = true; this.runAt = performance.now(); this.recorder.start(2000);
      await patchRecord(record.id, { state: 'recording', mime: this.recorder.mimeType });
      this.timer = setInterval(() => this.onChange(), 250);
      try { this.wake = await navigator.wakeLock?.request('screen'); } catch {}
      this.onChange();
    } catch (e) { this.active = false; this.cleanup(); throw e; }
  }
  command(type) {
    const token = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { this.acks.delete(token); reject(new Error('音频采集线程没有响应，已收到的录音片段仍保留。')); }, 3000);
      this.acks.set(token, () => { clearTimeout(timeout); resolve(); });
      this.node.port.postMessage({ type, token });
    });
  }
  flushPCM() {
    if (!this.pcmLength) return;
    const samples = new Float32Array(this.pcmLength); let at = 0;
    for (const part of this.pcmParts) { samples.set(part, at); at += part.length; }
    const start = this.pcmOffset, duration = samples.length / this.context.sampleRate;
    this.pcmOffset += duration; this.pcmParts = []; this.pcmLength = 0;
    const piece = { recordId: this.recordId, index: this.pieceIndex++, start, duration, wav: encodeWav(samples, this.context.sampleRate), state: 'pending', error: '' };
    this.volatilePieces.push(piece);
    this.task(putPiece(piece).then(() => { this.volatilePieces = this.volatilePieces.filter(p => p !== piece); this.onPiece(this.recordId); }));
  }
  async toggle() {
    if (!this.active || this.stopping) return;
    if (this.paused) {
      await this.context.resume(); await this.command('resume'); this.recorder.resume(); this.runAt = performance.now(); this.paused = false;
    } else {
      this.elapsed = this.duration; this.paused = true; this.recorder.pause(); await this.command('pause'); this.flushPCM(); this.level = 0;
    }
    await patchRecord(this.recordId, { state: this.paused ? 'paused' : 'recording', duration: this.duration }); this.onChange();
  }
  async finish(state = 'done') {
    if (!this.active || this.stopping) return;
    this.elapsed = this.duration; this.stopping = true;
    try { await this.command('pause'); } catch (e) { this.onError(e); }
    this.flushPCM();
    await new Promise(resolve => {
      this.recorder.addEventListener('stop', resolve, { once: true });
      if (this.recorder.state === 'inactive') resolve(); else this.recorder.stop();
    });
    await Promise.allSettled([...this.tasks]);
    this.cleanup(); this.active = false;
    const failures = this.volatileAudio.length + this.volatilePieces.length;
    try { await patchRecord(this.recordId, { state, duration: this.elapsed, saveWarning: failures ? '有片段未写入本机，请立即下载原音频，勿关闭页面。' : '' }); }
    finally { this.onChange(); this.onEnd?.(this); }
    return getRecord(this.recordId);
  }
  cleanup() { clearInterval(this.timer); this.stream?.getTracks().forEach(t => t.stop()); this.context?.close().catch(() => {}); this.wake?.release().catch(() => {}); this.level = 0; }
}
