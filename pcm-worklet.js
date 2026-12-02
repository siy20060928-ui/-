class PCMCollector extends AudioWorkletProcessor {
  constructor() {
    super(); this.enabled = true; this.buffer = new Float32Array(4096); this.used = 0;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'pause' || data.type === 'flush') this.flush();
      if (data.type === 'pause') this.enabled = false;
      if (data.type === 'resume') this.enabled = true;
      if (data.token) this.port.postMessage({ ack: data.token });
    };
  }
  flush() {
    if (!this.used) return;
    const samples = this.buffer.slice(0, this.used);
    this.port.postMessage({ samples }, [samples.buffer]); this.used = 0;
  }
  process(inputs) {
    const channels = inputs[0];
    if (!this.enabled || !channels?.length) return true;
    for (let i = 0; i < channels[0].length; i++) {
      let sum = 0; for (const channel of channels) sum += channel[i];
      this.buffer[this.used++] = sum / channels.length;
      if (this.used === this.buffer.length) this.flush();
    }
    return true;
  }
}
registerProcessor('pcm-collector', PCMCollector);
