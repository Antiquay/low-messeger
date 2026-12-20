'use strict';

const LowTransport = (() => {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const MAX_MEDIA = 32 * 1024 * 1024;
  const MAX_SIGNAL = 256 * 1024;
  const MAX_INVITE = 256 * 1024;
  const CHUNK = 12 * 1024;
  const headers = { 'X-Low': '1' };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const types = ['text', 'image/png', 'image/jpeg', 'image/gif', 'image/webp',
    'video/mp4', 'video/webm', 'video/ogg', 'signal'];

  function generateKey() {
    return Array.from(crypto.getRandomValues(new Uint8Array(32)),
      n => n.toString(16).padStart(2, '0')).join('');
  }

  function importKey(value) {
    const hex = value.trim();
    if (!/^[\da-f]{64}$/i.test(hex)) throw Error('Enter all 64 hex digits of the private key.');
    const raw = Uint8Array.from(hex.match(/../g), pair => parseInt(pair, 16));
    return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  }

  async function seal(key, purpose, plain) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt({
      name: 'AES-GCM', iv, additionalData: enc.encode('Low/1/' + purpose)
    }, key, plain);
    const packet = new Uint8Array(12 + cipher.byteLength);
    packet.set(iv);
    packet.set(new Uint8Array(cipher), 12);
    return packet;
  }

  async function open(key, purpose, packet) {
    if (packet.byteLength < 29) throw Error('Incomplete encrypted packet.');
    try {
      return new Uint8Array(await crypto.subtle.decrypt({
        name: 'AES-GCM', iv: packet.subarray(0, 12),
        additionalData: enc.encode('Low/1/' + purpose)
      }, key, packet.subarray(12)));
    } catch {
      throw Error('Cannot decrypt. Check the private key and the full message.');
    }
  }

  class Session {
    constructor(role, key) {
      this.key = key;
      this.role = role;
      this.seen = new Set();
    }

    async pack(type, data, scope = '') {
      if (!types.includes(type) || data.length > MAX_MEDIA ||
          (type === 'signal' && data.length + 29 > MAX_SIGNAL)) throw Error('Unsupported or oversized message.');
      const kind = type === 'signal' ? 'signal' : 'packet';
      const plain = new Uint8Array(1 + data.length);
      plain[0] = types.indexOf(type);
      plain.set(data, 1);
      return { kind, data: await seal(this.key, scope + this.role + '/' + kind, plain) };
    }

    async unpack(kind, packet, mine, scope = '') {
      const sender = mine ? this.role : (this.role === 'host' ? 'guest' : 'host');
      const token = packet.subarray(0, 12).join('.');
      if (this.seen.has(token)) return null;
      const plain = await open(this.key, scope + sender + '/' + kind, packet);
      const type = types[plain[0]];
      if (!type || (type === 'signal') !== (kind === 'signal')) throw Error('Invalid message type.');
      this.seen.add(token);
      if (this.seen.size > 4096) this.seen.delete(this.seen.values().next().value);
      return { type, data: plain.subarray(1) };
    }
  }

  function base64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  }

  async function transform(bytes, stream) {
    const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
    const parts = [];
    let total = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_INVITE) {
        await reader.cancel();
        throw Error('Invite is too large.');
      }
      parts.push(value);
    }
    const result = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      result.set(part, offset);
      offset += part.length;
    }
    return result;
  }

  // The key stays outside the invitation. Bind the answer to this specific
  // invitation and the direction so a forwarded offer cannot act as a reply.
  async function encodeInvite(key, id, description) {
    const kind = description.type === 'offer' ? 'invite' : 'reply';
    const raw = enc.encode(JSON.stringify({ id, sdp: description.sdp }));
    const gzip = typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
    const bytes = gzip ? await transform(raw, new CompressionStream('gzip')) : raw;
    const prefix = 'low1.' + kind + '.' + (gzip ? 'gz' : 'raw');
    const text = prefix + '.' + base64(await seal(key, prefix, bytes));
    if (text.length > MAX_INVITE) throw Error('Too many connection candidates. Try TURN only.');
    return text;
  }

  async function decodeInvite(key, value, expected, expectedId) {
    if (value.length > MAX_INVITE) throw Error('Invite is too large.');
    const [version, kind, codec, body, ...extra] = value.replace(/\s/g, '').split('.');
    if (version !== 'low1' || kind !== expected || !['gz','raw'].includes(codec)
        || !body || !/^[A-Za-z0-9_-]+$/.test(body) || extra.length) {
      throw Error('Paste a complete Low ' + expected + ' or open its .low file.');
    }
    let bytes;
    try {
      bytes = Uint8Array.from(atob(body.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
    } catch {
      throw Error('This ' + expected + ' is incomplete. Try sharing the .low file.');
    }
    let raw = await open(key, [version, kind, codec].join('.'), bytes);
    if (codec === 'gz') {
      if (typeof DecompressionStream !== 'function') throw Error('Open Low in a browser with gzip support.');
      raw = await transform(raw, new DecompressionStream('gzip'));
    }
    const { id, sdp } = JSON.parse(dec.decode(raw));
    if (typeof id !== 'string' || id.length !== 36 || typeof sdp !== 'string' || !sdp.startsWith('v=0')) {
      throw Error('Invalid Low connection details.');
    }
    if (expectedId && expectedId !== id) throw Error('This reply belongs to a different invite.');
    return { id, description: { type: kind === 'invite' ? 'offer' : 'answer', sdp } };
  }

  function rtcConfig({ stun = '', turn = '', username = '', credential = '', relayOnly = false }) {
    const iceServers = [];
    if (!relayOnly && stun.trim()) {
      if (!/^stuns?:[^\s/]+$/i.test(stun.trim())) throw Error('Check the STUN address in Settings.');
      iceServers.push({ urls: stun.trim() });
    }
    const urls = turn.trim().split(/\s+/).filter(Boolean);
    if (urls.some(url => !/^turns?:[^\s/]+$/i.test(url))) {
      throw Error('Each TURN address must start with turn: or turns:');
    }
    if (relayOnly && !urls.length) throw Error('Add a TURN server in Settings or disable TURN only.');
    if (urls.length) {
      if (!username.trim() || !credential) throw Error('Enter your TURN username and credential in Settings.');
      iceServers.push({ urls, username: username.trim(), credential });
    }
    return { iceServers, iceTransportPolicy: relayOnly ? 'relay' : 'all', bundlePolicy: 'max-bundle' };
  }

  async function gather(pc, timeout = 12000) {
    if (pc.iceGatheringState === 'complete') return;
    await new Promise(resolve => {
      const done = () => {
        pc.removeEventListener('icegatheringstatechange', check);
        clearTimeout(timer);
        resolve();
      };
      const check = () => { if (pc.iceGatheringState === 'complete') done(); };
      const timer = setTimeout(done, timeout);
      pc.addEventListener('icegatheringstatechange', check);
      check();
    });
  }

  // Reserve audio and video without asking for devices. replaceTrack lets
  // calls and screen sharing reuse the original ICE route and DTLS session.
  class MediaLink {
    constructor(config) {
      this.pc = new RTCPeerConnection(config);
      this.relayOnly = config.iceTransportPolicy === 'relay';
      this.remote = {};
      this.ontrack = () => {};
      this.pc.ontrack = ({ track }) => {
        this.remote[track.kind] = track;
        this.ontrack(track);
      };
    }

    async local(offer, gatherTimeout) {
      const pc = this.pc;
      if (offer) {
        await pc.setRemoteDescription(offer);
        for (const t of pc.getTransceivers()) t.direction = 'sendrecv';
      } else {
        for (const type of ['audio','video']) pc.addTransceiver(type, { direction: 'sendrecv' });
      }
      await pc.setLocalDescription(offer ? await pc.createAnswer() : await pc.createOffer());
      await gather(pc, gatherTimeout);
      if (pc.signalingState === 'closed') throw Error('Connection closed.');
      const { type, sdp } = pc.localDescription;
      const relay = / typ relay(?:\s|$)/.test(sdp);
      const publicRoute = / typ (srflx|prflx)(?:\s|$)/.test(sdp);
      if (this.relayOnly && !relay) throw Error('TURN gave no route. Check the address and credentials.');
      if (!sdp.includes('a=candidate:')) throw Error('No WebRTC route. Check network settings or configure TURN.');
      this.routes = { relay, publicRoute };
      return { type, sdp };
    }

    setAnswer(description) {
      return this.pc.setRemoteDescription(description);
    }

    replace(kind, track) {
      const t = this.pc.getTransceivers().find(t => t.receiver.track.kind === kind);
      if (!t) throw Error('Peer has no ' + kind + ' channel.');
      return t.sender.replaceTrack(track);
    }

    close() {
      this.pc.close();
    }
  }

  class Assembler {
    constructor(limit) {
      this.limit = limit;
      this.data = null;
    }
    push(buffer) {
      if (!(buffer instanceof ArrayBuffer)) throw Error('Expected binary data.');
      if (!this.data) {
        if (buffer.byteLength !== 4) throw Error('Missing packet length.');
        const length = new DataView(buffer).getUint32(0);
        if (length < 29 || length > this.limit) throw Error('Invalid packet length.');
        this.data = new Uint8Array(length);
        this.offset = 0;
        return null;
      }
      const n = buffer.byteLength;
      if (!n || n > CHUNK || n > this.data.length - this.offset) throw Error('Invalid packet fragment.');
      this.data.set(new Uint8Array(buffer), this.offset);
      this.offset += n;
      if (this.offset < this.data.length) return null;
      const complete = this.data;
      this.data = null;
      return complete;
    }
  }

  // The channels are reliable and ordered. Serialize whole packets per
  // channel, giving call control its own queue during large video transfers.
  class Pipe {
    constructor(channel, limit, receive, fail) {
      this.channel = channel;
      this.limit = limit;
      this.outgoing = Promise.resolve();
      const assembler = new Assembler(limit);
      let incoming = Promise.resolve();
      channel.binaryType = 'arraybuffer';
      channel.bufferedAmountLowThreshold = 128 * 1024;
      channel.onmessage = event => {
        try {
          const packet = assembler.push(event.data);
          if (packet) incoming = incoming.then(() => receive(packet)).catch(fail);
        } catch (e) { fail(e); }
      };
    }

    send(data) {
      this.outgoing = this.outgoing.then(async () => {
        const channel = this.channel;
        if (data.length < 29 || data.length > this.limit) throw Error('Packet too large.');
        const header = new DataView(new ArrayBuffer(4));
        header.setUint32(0, data.length);
        channel.send(header.buffer);
        for (let offset = 0; offset < data.length; offset += CHUNK) {
          if (channel.bufferedAmount > 512 * 1024) await this.drain();
          if (channel.readyState !== 'open') throw Error('Peer disconnected during transfer.');
          channel.send(data.subarray(offset, offset + CHUNK));
        }
      });
      return this.outgoing;
    }

    drain() {
      const ch = this.channel;
      return new Promise((resolve, reject) => {
        const finish = () => {
          clearTimeout(timer);
          ch.removeEventListener('bufferedamountlow', finish);
          ch.removeEventListener('close', finish);
          if (ch.readyState === 'open' && ch.bufferedAmount <= ch.bufferedAmountLowThreshold) resolve();
          else reject(Error('Transfer stopped. Reconnect and try again.'));
        };
        const timer = setTimeout(finish, 45000);
        ch.addEventListener('bufferedamountlow', finish);
        ch.addEventListener('close', finish);
        if (ch.bufferedAmount <= ch.bufferedAmountLowThreshold || ch.readyState !== 'open') finish();
      });
    }
  }

  class Direct {
    constructor(config, callbacks) {
      this.callbacks = callbacks;
      this.media = new MediaLink(config);
      this.pipes = {};
      this.connected = false;
      this.closed = false;
      const pc = this.media.pc;
      for (const [id,kind] of ['packet','signal'].entries()) {
        const channel = pc.createDataChannel('low-' + kind, { negotiated: true, id, ordered: true });
        this.pipes[kind] = new Pipe(channel, kind === 'signal' ? MAX_SIGNAL : MAX_MEDIA + 29,
          packet => callbacks.receive(kind, packet, false), err => this.fail(err));
        channel.onopen = () => this.update();
        channel.onclose = () => this.fail(Error('Your friend disconnected. Create a fresh invite to reconnect.'));
        channel.onerror = () => this.fail(Error('Data channel error. Try Relay chat on both devices.'));
      }
      pc.onconnectionstatechange = () => this.update();
    }

    update() {
      if (this.closed) return;
      const state = this.media.pc.connectionState;
      if (state === 'failed' || state === 'closed') {
        this.fail(Error('WebRTC connection failed. Try Relay chat on both devices.'));
        return;
      }
      const ready = state === 'connected' &&
        Object.values(this.pipes).every(p => p.channel.readyState === 'open');
      if (ready !== this.connected) {
        this.connected = ready;
        this.callbacks.status(ready);
      }
    }

    async send({ kind, data }) {
      if (!this.connected) throw Error('Peer is offline.');
      try {
        await this.pipes[kind].send(data);
      } catch (e) {
        this.fail(e);
        throw e;
      }
    }

    fail(error) {
      if (this.closed) return;
      this.close();
      this.callbacks.failed(error);
    }

    close() {
      this.closed = true;
      this.connected = false;
      this.media.close();
    }
  }

  // Optional fallback for networks where ICE cannot find a route. Piping
  // Server joins an HTTPS POST and GET on one path. Only an independent,
  // random room ID and a counter appear in the URL. The secret never does.
  const WEB_RELAY = 'https://ppng.io/low-v1-';
  const CHANNEL_LIMIT = MAX_MEDIA + 30;
  const isNonce = value => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);

  function relayCode() {
    return 'low-relay1.' + crypto.randomUUID() + '.' + generateKey();
  }

  function parseCode(code) {
    if (typeof code !== 'string' || code.length > 160) throw Error('Invalid relay code.');
    const [version, room, secret, ...extra] = code.replace(/\s/g, '').split('.');
    if (version !== 'low-relay1' || !isNonce(room) || !/^[0-9a-f]{64}$/i.test(secret) || extra.length) {
      throw Error('Paste a complete private relay code starting with low-relay1.');
    }
    return { room, secret };
  }

  async function limitedBody(response, limit) {
    if (!response.ok) throw Error('Relay returned HTTP ' + response.status + '. Try a fresh relay code.');
    if (!response.body) throw Error('Empty relay response.');
    const reader = response.body.getReader();
    const parts = [];
    let length = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw Error('Oversized relay response.');
      }
      parts.push(value);
    }
    const result = new Uint8Array(length);
    let offset = 0;
    for (const part of parts) {
      result.set(part, offset);
      offset += part.length;
    }
    return result;
  }

  class RelayIO {
    constructor() {
      this.closed = false;
      this.pending = new Set();
    }

    async transfer(path, body, limit = 512, timeout = 30000) {
      if (this.closed) throw Error('Relay stopped.');
      const controller = new AbortController();
      this.pending.add(controller);
      const timer = setTimeout(() => controller.abort(), timeout);
      try {
        const response = await fetch(WEB_RELAY + this.room + '-' + path, {
          method: body ? 'POST' : 'GET', body,
          cache: 'no-store', credentials: 'omit', redirect: 'error',
          referrerPolicy: 'no-referrer', signal: controller.signal
        });
        // The sender receives headers while still waiting for a receiver.
        // Consume its status stream before advancing to the next packet.
        const result = await limitedBody(response, body ? 8192 : limit);
        if (body) {
          const status = dec.decode(result);
          if (/\[ERROR\]|aborted|failed/i.test(status) || !/(sent|received) successfully/i.test(status)) {
            throw Error('Relay transfer interrupted. Both people should use a new code.');
          }
        }
        return result;
      } catch (e) {
        if (controller.signal.aborted) {
          const error = Error('Relay timed out. Create a new code with both tabs open.');
          error.name = 'TimeoutError';
          throw error;
        }
        if (e instanceof TypeError) throw Error('Cannot reach ppng.io. Check Internet access or try direct pairing.');
        throw e;
      } finally {
        clearTimeout(timer);
        this.pending.delete(controller);
      }
    }

    close() {
      this.closed = true;
      for (const controller of this.pending) controller.abort();
      this.pending.clear();
    }
  }

  class WebRelay extends RelayIO {
    constructor(role, callbacks) {
      super();
      this.role = role;
      this.other = role === 'host' ? 'guest' : 'host';
      this.callbacks = callbacks;
      this.outgoing = Promise.resolve();
      this.tx = 0;
      this.rx = 0;
    }

    // Both clients have already exchanged this dedicated credential inside
    // a paired session. Use it only to deliver a fresh, one-session invite.
    async resume(contact) {
      const { room, secret } = parseCode(contact);
      this.room = room;
      const key = await importKey(secret);
      const scope = 'contact/' + room;
      let code;
      if (this.role === 'host') {
        code = relayCode();
        await this.transfer('reconnect', await seal(key, scope, enc.encode(code)), 0, 240000);
      } else {
        const packet = await this.transfer('reconnect', undefined, 256, 240000);
        code = dec.decode(await open(key, scope, packet));
      }
      if (!this.closed) await this.start(code);
    }

    async start(code) {
      const { room, secret } = parseCode(code);
      this.room = room;
      const key = await importKey(secret);
      const purpose = 'web-relay/' + room + '/';
      const write = async (path, scope, text) => {
        await this.transfer(path, await seal(key, purpose + scope, enc.encode(text)));
      };
      const read = async (path, scope, timeout) => {
        const data = await this.transfer(path, undefined, 256, timeout);
        return dec.decode(await open(key, purpose + scope, data));
      };
      // Authenticate both roles before enabling the composer. Fresh challenges
      // bind every subsequent message to this one pairing attempt.
      let guest, host;
      if (this.role === 'host') {
        guest = await read('join', 'join', 240000);
        if (!isNonce(guest)) throw Error('Invalid relay request.');
        host = crypto.randomUUID();
        await write('welcome', 'welcome/' + guest, host);
        const ack = await read('ack', 'ack/' + host + '/' + guest);
        if (ack !== 'ready') throw Error('Your friend could not confirm the relay code.');
      } else {
        guest = crypto.randomUUID();
        await write('join', 'join', guest);
        host = await read('welcome', 'welcome/' + guest);
        if (!isNonce(host)) throw Error('Invalid relay response.');
        await write('ack', 'ack/' + host + '/' + guest, 'ready');
      }
      if (this.closed) return;
      this.context = purpose + host + '/' + guest + '/';
      this.session = new Session(this.role, key);
      this.callbacks.ready(this.session);
      this.keepAlive();
      this.listen().catch(e => this.fail(e));
    }

    keepAlive() {
      clearTimeout(this.pulse);
      if (!this.closed) {
        this.pulse = setTimeout(() => {
          this.sendMessage('signal', enc.encode('{"action":"alive"}')).catch(() => {});
        }, 40000);
      }
    }

    async listen() {
      while (!this.closed) {
        const path = this.other + '-' + this.rx++;
        const packet = await this.transfer(path, undefined, CHANNEL_LIMIT, 180000);
        if (this.closed) return;
        if (packet.length < 30 || packet[0] > 1 || (packet[0] === 1 && packet.length > MAX_SIGNAL + 1)) {
          throw Error('Invalid relay packet.');
        }
        await this.callbacks.receive(packet[0] ? 'signal' : 'packet', packet.subarray(1),
          false, this.context + path + '/');
      }
    }

    sendMessage(type, bytes) {
      this.outgoing = this.outgoing.then(async () => {
        if (this.closed) throw Error('Relay stopped.');
        clearTimeout(this.pulse);
        const path = this.role + '-' + this.tx++;
        const { kind, data } = await this.session.pack(type, bytes, this.context + path + '/');
        const packet = new Uint8Array(1 + data.length);
        packet[0] = Number(kind === 'signal');
        packet.set(data, 1);
        await this.transfer(path, packet, 0, packet.length > 65536 ? 180000 : 45000);
        this.keepAlive();
      });
      this.outgoing.catch(e => this.fail(e));
      return this.outgoing;
    }

    fail(e) {
      if (this.closed) return;
      this.close();
      this.callbacks.failed(e);
    }

    close() {
      clearTimeout(this.pulse);
      super.close();
    }
  }

  async function getMode() {
    if (['file:', 'https:'].includes(window.location?.protocol)) return 'internet';
    const res = await fetch('/mode', { headers });
    if (!res.ok) throw Error('Local Low service unavailable.');
    return res.text();
  }

  class Tcp {
    constructor(callbacks) {
      this.callbacks = callbacks;
      this.generation = '0';
      this.closed = false;
    }

    async poll() {
      let cursor = 0;
      while (!this.closed) {
        let delay = 400;
        try {
          const res = await fetch('/next/' + cursor, { headers });
          if (this.closed) return;
          if (!res.ok) throw Error('Local Low service unavailable.');
          const link = res.headers.get('X-Link');
          if (link !== this.generation) {
            if (Number(this.generation) % 2) this.callbacks.status(false);
            this.generation = link;
            if (Number(link) % 2) this.callbacks.status(true);
          }
          if (res.status === 200) {
            const kind = res.headers.get('X-Kind');
            const packet = new Uint8Array(await res.arrayBuffer());
            cursor = Number(res.headers.get('X-Event'));
            if (kind !== 'spent' && !this.closed) {
              await this.callbacks.receive(kind.replace(/^mine-/, ''), packet, kind.startsWith('mine-'), '', cursor);
            }
            delay = 0;
          }
        } catch (e) {
          if (!this.closed) this.callbacks.error(e);
          if (e instanceof TypeError && this.generation !== '0') {
            this.generation = '0';
            this.callbacks.status(false);
          }
        }
        await wait(delay);
      }
    }

    async send({ kind, data }) {
      const res = await fetch('/send/' + kind, {
        method: 'POST', headers: { ...headers, 'X-Link': this.generation }, body: data
      });
      if (!res.ok) throw Error('Peer unavailable. Send again when connected.');
    }

    close() { this.closed = true; }
  }

  return { MAX_MEDIA, MAX_INVITE, types, generateKey, importKey, Session, encodeInvite,
    decodeInvite, rtcConfig, MediaLink, Direct, Tcp, WebRelay, relayCode, parseCode, getMode,
    seal, open, isNonce, RelayIO, Assembler, Pipe };
})();
