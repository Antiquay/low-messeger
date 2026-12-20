'use strict';

// HTTPS calls use their own short-lived paths on the same relay as chat.
// No audio or video packet passes through the chat queue or message history.
const LowRelayMedia = (() => {
  const T = LowTransport;
  const RATE = 16000, PERIOD = 360, FRAME_LIMIT = 80000;
  const MAX_PACKET = 4 + RATE * 2 + 2 * (4 + FRAME_LIMIT) + 28;
  const processor = `
    class LowInput extends AudioWorkletProcessor {
      constructor() {
        super();
        this.block = new Float32Array(2048);
        this.used = 0;
      }
      process(inputs) {
        const channel = inputs[0][0];
        if (channel) {
          for (const sample of channel) {
            this.block[this.used++] = sample;
            if (this.used === this.block.length) {
              this.port.postMessage(this.block);
              this.used = 0;
            }
          }
        }
        // Leave the output silent. Only the other person's audio plays locally.
        return true;
      }
    }
    registerProcessor('low-input', LowInput);
  `;

  // A bounded second of mono audio, plus at most two JPEGs. Use the actual
  // hardware sample rate since some browsers require it for microphone input.
  class Input {
    constructor(rate) {
      this.rate = rate;
      this.samples = new Float32Array(RATE);
      this.clear();
    }
    clear() {
      this.start = this.size = this.sum = this.count = this.phase = 0;
    }
    add(data) {
      for (const sample of data) {
        this.sum += sample;
        this.count++;
        this.phase += RATE;
        while (this.phase >= this.rate) {
          this.phase -= this.rate;
          this.samples[(this.start + this.size) % RATE] = this.sum / this.count;
          if (this.size === RATE) this.start = (this.start + 1) % RATE;
          else this.size++;
        }
        if (this.phase < RATE) this.sum = this.count = 0;
      }
    }
    take(frames) {
      const bytes = new Uint8Array(4 + 2 * this.size + frames.reduce((n,f) => n + 4 + f.length, 0));
      const view = new DataView(bytes.buffer);
      bytes[0] = 1;
      bytes[1] = frames.length;
      view.setUint16(2, this.size);
      let offset = 4;
      for (let i = 0; i < this.size; i++) {
        const value = this.samples[(this.start + i) % RATE];
        view.setInt16(offset, Math.round(Math.max(-1, Math.min(1, value)) * 32767), true);
        offset += 2;
      }
      this.size = this.start = 0;
      for (const frame of frames) {
        view.setUint32(offset, frame.length);
        bytes.set(frame, offset + 4);
        offset += 4 + frame.length;
      }
      return bytes;
    }
  }

  function decode(bytes) {
    const bad = () => { throw Error('Invalid relay call data.'); };
    if (bytes.length < 4 || bytes[0] !== 1 || bytes[1] > 2) bad();
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = view.getUint16(2);
    if (count > RATE || 4 + count * 2 > bytes.length) bad();
    const audio = new Float32Array(count);
    let offset = 4;
    for (let i = 0; i < count; i++, offset += 2) audio[i] = view.getInt16(offset, true) / 32768;
    const frames = [];
    for (let n = 0; n < bytes[1]; n++) {
      if (offset + 4 > bytes.length) bad();
      const length = view.getUint32(offset);
      offset += 4;
      if (length < 4 || length > FRAME_LIMIT || offset + length > bytes.length ||
          bytes[offset] !== 255 || bytes[offset + 1] !== 216 ||
          bytes[offset + length - 2] !== 255 || bytes[offset + length - 1] !== 217) bad();
      frames.push(bytes.subarray(offset, offset + length));
      offset += length;
    }
    if (offset !== bytes.length) bad();
    return { audio, frames };
  }

  class Media {
    // Open in the user's click handler so playback also works after a long
    // ring or a delayed switch from WebRTC. Do not connect any input yet.
    static prepare() {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) return null;
      try {
        const ctx = new Audio();
        ctx.resume().catch(() => {});
        return ctx;
      } catch { return null; }
    }

    constructor({ $, relay, id, nonce, ctx, mic, connected, interrupted, failed, canSee, sharing }) {
      if (!T.isNonce(id) || !T.isNonce(nonce) || !ctx) throw Error('Missing relay call details.');
      this.$ = $;
      this.io = new T.RelayIO();
      this.io.room = id + '-' + nonce;
      this.key = relay.session.key;
      this.scope = relay.context + 'call/1/' + id + '/' + nonce + '/';
      this.role = relay.role;
      this.other = relay.other;
      this.ctx = ctx;
      this.mic = mic;
      this.connected = connected;
      this.interrupted = interrupted;
      this.failed = failed;
      this.canSee = canSee;
      this.sharing = sharing;
      this.input = new Input(ctx.sampleRate);
      this.frames = [];
      this.pictureTimers = new Set();
      this.next = 0;
      this.epoch = 0;
    }

    async start() {
      const ctx = this.ctx;
      if (ctx.audioWorklet && window.AudioWorkletNode) {
        const url = URL.createObjectURL(new Blob([processor], { type: 'text/javascript' }));
        try {
          await ctx.audioWorklet.addModule(url);
          if (this.io.closed) return;
          this.node = new window.AudioWorkletNode(ctx, 'low-input', { channelCount: 1, channelCountMode: 'explicit' });
          this.node.port.onmessage = event => this.collect(event.data);
          this.node.onprocessorerror = () => this.fail();
        } catch { /* Older browsers can use the main thread audio callback. */ }
        finally { URL.revokeObjectURL(url); }
      }
      if (this.io.closed) return;
      if (!this.node) {
        this.node = ctx.createScriptProcessor(2048, 1, 1);
        this.node.onaudioprocess = event => this.collect(event.inputBuffer.getChannelData(0));
      }
      this.source = ctx.createMediaStreamSource(new MediaStream([this.mic]));
      this.source.connect(this.node);
      this.node.connect(ctx.destination);
      const enable = this.$('enableAudio');
      ctx.onstatechange = () => { enable.hidden = this.io.closed || ctx.state === 'running'; };
      ctx.onstatechange();
      enable.onclick = () => ctx.resume().catch(() => this.fail());
      this.capture();
      this.ready = true;
      this.stream();
    }

    fail() {
      if (!this.io.closed) this.failed();
    }

    collect(samples) {
      if (this.mic.enabled && !this.io.closed) this.input.add(samples);
    }

    resetVideo() {
      this.frames.length = 0;
    }

    // A lost HTTP response can leave the two counters out of step. Both
    // sides advance to fresh paths via the encrypted chat control channel.
    // Old requests can then be cancelled without replaying microphone data.
    restart() {
      clearTimeout(this.sendTimer);
      const old = this.io;
      this.io = new T.RelayIO();
      this.io.room = old.room;
      this.epoch++;
      old.close();
      this.input.clear();
      this.resetVideo();
      if (this.ready) this.stream();
    }

    stream() {
      this.tx = 0;
      this.receive(this.io).catch(() => this.fail());
      this.schedule(PERIOD);
    }

    async transfer(io, path, body) {
      try {
        return await io.transfer(path, body, MAX_PACKET, 10000);
      } catch {
        if (!io.closed) this.interrupted(this.epoch + 1);
        return null;
      }
    }

    async capture() {
      const local = this.$('local');
      const stream = local.srcObject;
      try {
        if (stream && !local.hidden && local.readyState >= 2 && local.videoWidth && local.videoHeight) {
          const canvas = this.canvas ||= document.createElement('canvas');
          const screen = this.sharing();
          const scale = Math.min(1, (screen ? 800 : 480) / local.videoWidth, (screen ? 500 : 300) / local.videoHeight);
          canvas.width = Math.max(1, Math.round(local.videoWidth * scale));
          canvas.height = Math.max(1, Math.round(local.videoHeight * scale));
          canvas.getContext('2d').drawImage(local, 0, 0, canvas.width, canvas.height);
          const encode = quality => new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
          let jpeg = await encode(screen ? 0.63 : 0.5);
          if (jpeg?.size > FRAME_LIMIT) jpeg = await encode(0.32);
          if (jpeg && jpeg.size <= FRAME_LIMIT) {
            const frame = new Uint8Array(await jpeg.arrayBuffer());
            if (!this.io.closed && stream === local.srcObject && stream.getVideoTracks()[0]?.readyState === 'live') {
              this.frames.push(frame);
              if (this.frames.length > 2) this.frames.shift();
            }
          }
        }
      } catch { /* A video frame can disappear when changing tracks. Keep audio going. */ }
      if (!this.io.closed) this.frameTimer = setTimeout(() => this.capture(), PERIOD / 2);
    }

    // Only one upload and one download at a time. If delivery slows down,
    // discard old samples and frames instead of accumulating minutes of lag.
    schedule(delay) {
      this.sendTimer = setTimeout(() => this.send().catch(() => this.fail()), delay);
    }

    async send() {
      const io = this.io;
      const start = Date.now();
      if (!this.mic.enabled) this.input.clear();
      const path = 'media-' + this.role + '-' + this.epoch + '-' + this.tx++;
      const plain = this.input.take(this.frames.splice(0));
      const encrypted = await T.seal(this.key, this.scope + path, plain);
      if (io.closed) return;
      await this.transfer(io, path, encrypted);
      if (!io.closed) this.schedule(Math.max(0, PERIOD - (Date.now() - start)));
    }

    async receive(io) {
      let rx = 0;
      while (!io.closed) {
        const path = 'media-' + this.other + '-' + this.epoch + '-' + rx++;
        const packet = await this.transfer(io, path);
        if (!packet || io.closed) return;
        const data = decode(await T.open(this.key, this.scope + path, packet));
        if (io.closed) return;
        this.play(data);
        if (rx === 1) this.connected();
      }
    }

    play({ audio, frames }) {
      const ctx = this.ctx;
      const now = ctx.currentTime;
      if (this.next > now + 1) return;
      if (this.next <= now) this.next = now + 0.12;
      const delay = 1000 * (this.next - now);
      const duration = audio.length ? audio.length / RATE : PERIOD / 1000;
      if (audio.length && ctx.state === 'running') {
        const buffer = ctx.createBuffer(1, audio.length, RATE);
        buffer.getChannelData(0).set(audio);
        const output = ctx.createBufferSource();
        output.buffer = buffer;
        output.connect(ctx.destination);
        output.start(this.next);
        this.next += duration;
      }
      if (!this.canSee()) return;
      frames.forEach((frame, i) => {
        if (this.pictureTimers.size >= 10) return;
        const timer = setTimeout(() => {
          this.pictureTimers.delete(timer);
          if (!this.canSee() || this.io.closed) return;
          const image = this.$('relayRemote');
          if (this.picture) URL.revokeObjectURL(this.picture);
          this.picture = URL.createObjectURL(new Blob([frame], { type: 'image/jpeg' }));
          image.src = this.picture;
          image.hidden = false;
        }, delay + i * duration * 1000 / frames.length);
        this.pictureTimers.add(timer);
      });
    }

    hideVideo() {
      for (const timer of this.pictureTimers) clearTimeout(timer);
      this.pictureTimers.clear();
      const image = this.$('relayRemote');
      image.hidden = true;
      image.removeAttribute('src');
      if (this.picture) URL.revokeObjectURL(this.picture);
      this.picture = null;
    }

    close() {
      this.io.close();
      clearTimeout(this.frameTimer);
      clearTimeout(this.sendTimer);
      this.ctx.onstatechange = null;
      this.$('enableAudio').onclick = null;
      this.$('enableAudio').hidden = true;
      this.source?.disconnect();
      if (this.node?.port) this.node.port.close();
      if (this.node) this.node.onaudioprocess = null;
      this.node?.disconnect();
      this.hideVideo();
      this.input.clear();
      this.frames.length = 0;
    }
  }
  return Media;
})();
