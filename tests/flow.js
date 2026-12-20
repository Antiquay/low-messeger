'use strict';

// Drive the shipped UI twice. This is a deterministic state-machine test
// with fake devices, DOM, ICE and SCTP. See browser.html for real WebRTC.
async function checkFlow(sources, log) {
  const check = (v, message) => { if (!v) throw Error(message); };
  async function until(fn, msg) {
    for (let i = 0; i < 500; i++) {
      if (fn()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw Error('Timed out waiting for ' + msg);
  }
  const peers = [];
  class Peer {
    constructor(config) {
      this.config = config;
      this.channels = [];
      this.transceivers = [];
      this.connectionState = 'new';
      this.iceGatheringState = 'complete';
      peers.push(this);
    }
    createDataChannel(name, { id }) {
      const ch = { label: name, readyState: 'connecting', bufferedAmount: 0 };
      ch.send = value => {
        const data = value instanceof ArrayBuffer ? value : value.slice().buffer;
        Promise.resolve().then(() => this.other.channels[id].onmessage({ data }));
      };
      this.channels[id] = ch;
      return ch;
    }
    addTransceiver(kind) {
      const t = { receiver: { track: { kind } }, sender: {
        async replaceTrack(track) { this.track = track; }
      }};
      this.transceivers.push(t);
      return t;
    }
    getTransceivers() { return this.transceivers; }
    async createOffer() { return { type: 'offer' }; }
    async createAnswer() { return { type: 'answer' }; }
    async setLocalDescription({ type }) {
      this.localDescription = { type, sdp: 'v=0\r\na=candidate:1 1 udp 7 203.0.113.1 10001 typ srflx\r\n' };
    }
    async setRemoteDescription({ type }) {
      if (type === 'offer') {
        this.other = peers.at(-2);
        this.other.other = this;
        this.addTransceiver('audio');
        this.addTransceiver('video');
      }
      for (const t of this.transceivers) this.ontrack({ track: t.receiver.track });
      if (type === 'answer') {
        for (const pc of [this,this.other]) {
          pc.connectionState = this.other.blocked ? 'failed' : 'connected';
          pc.onconnectionstatechange();
          if (this.other.blocked) continue;
          for (const ch of pc.channels) {
            ch.readyState = 'open';
            ch.onopen();
          }
        }
      }
    }
    close() { this.connectionState = 'closed'; }
  }
  class Stream {
    constructor(tracks) { this.tracks = tracks; }
    getTracks() { return this.tracks; }
    getAudioTracks() { return this.tracks.filter(t => t.kind === 'audio'); }
    getVideoTracks() { return this.tracks.filter(t => t.kind === 'video'); }
  }

  function tab(request, remote) {
    const devices = [];
    const blobs = [];
    const BlobType = globalThis.Blob || class {
      constructor([data], { type }) { this.bytes = data.slice(); this.type = type; }
      async arrayBuffer() { return this.bytes.buffer; }
    };
    function track(kind) {
      const t = { kind, enabled: true, readyState: 'live', stop() { this.readyState = 'ended'; } };
      devices.push(t);
      return t;
    }
    const mediaDevices = {
      async getUserMedia({video}) { return new Stream(video ? [track('audio'), track('video')] : [track('audio')]); },
      async getDisplayMedia() { return new Stream([track('video')]); }
    };
    const elements = {};
    function element() {
      return {
        value: '', dataset: {}, children: [], textContent: '', hidden: false,
        append(...items) { this.children.push(...items); },
        setAttribute() {}, focus() {}, async play() {}
      };
    }
    const $ = id => (elements[id] ??= element());
    $('setup').hidden = $('chat').hidden = $('prefs').hidden = true;
    $('stun').value = 'stun:stun.example.org:3478';
    const document = { body: element(), getElementById: $, createElement: element };
    const window = { crypto, location: { protocol: request ? 'http:' : 'file:' }, addEventListener(name, callback) { this[name] = callback; } };
    const bindings = {
      window, document, navigator: { mediaDevices }, crypto, RTCPeerConnection: Peer,
      MediaStream: Stream, TextEncoder, TextDecoder, btoa, atob,
      Blob: BlobType, URL: {
        createObjectURL(blob) { blobs.push(blob); return 'blob:mock-' + blobs.length; },
        revokeObjectURL() {}
      },
      fetch: request || remote || (async () => { throw Error('Portable client called local API'); })
    };
    new Function(...Object.keys(bindings), sources.join('\n'))(...Object.values(bindings));
    return { $, devices, blobs, close: window.pagehide, submit: () => $('pair').onsubmit({ preventDefault() {} }) };
  }
  const host = tab(), guest = tab();
  const h = host.$, g = guest.$;
  await until(() => !h('setup').hidden && !g('setup').hidden, 'initialization');
  await h('create').onclick();
  check(h('output').value.startsWith('low1.invite.'), 'host invite was not created');
  g('join').onclick();
  g('key').value = tweak(h('key').value);
  function tweak(key) { return (key[0] === 'a' ? 'b' : 'a') + key.slice(1); }
  g('input').value = h('output').value;
  await guest.submit();
  check(g('notice').dataset.error === 'true' && peers.length === 1, 'wrong key accepted');
  g('key').value = h('key').value;
  await guest.submit();
  check(g('output').value.startsWith('low1.reply.'), 'guest reply failed');
  h('input').value = g('output').value;
  await host.submit();
  check(!h('chat').hidden && !g('chat').hidden, 'chat hidden after connecting: ' + h('notice').textContent + ' - ' + g('notice').textContent);
  check(!h('key').value && !g('key').value && !h('output').value, 'invite fields not cleared');
  check(!host.devices.length && !guest.devices.length, 'pairing requested media');
  log('Two UI instances paired after correcting the key, without device access');

  for (const [from,to] of [[h,g],[g,h]]) {
    from('msg').value = 'Hello <b>Low</b>';
    await from('compose').onsubmit({ preventDefault() {} });
    await until(() => to('log').children.at(-1)?.children[0].textContent === 'peer > ', 'message');
    check(to('log').children.at(-1).children[1] === 'Hello <b>Low</b>', 'text rendered incorrectly');
  }
  log('Chat in both directions, including literal HTML text');

  async function call(from,to,kind) {
    from(kind).onclick();
    await until(() => !to('accept').hidden, 'incoming call');
    to('accept').onclick();
    await until(() => !from('mute').hidden && !to('mute').hidden, 'call acceptance');
    from('mute').onclick();
    check(from('mute').textContent === 'unmute', 'microphone mute failed');
    from('share').onclick();
    await until(() => from('share').textContent === 'stop sharing' && !to('remote').hidden, 'screen');
    from('share').onclick();
    await until(() => from('share').textContent === '/share' && to('remote').hidden === (kind === 'voice'), 'restore camera');
    from('end').onclick();
    await until(() => !to('voice').hidden, 'call end');
    check(peers.every(p => p.connectionState === 'connected'), 'ending call broke chat');
    check([...host.devices,...guest.devices].every(t => t.readyState === 'ended'), 'device still active');
  }
  h('video').onclick();
  await until(() => !g('accept').hidden, 'decline option');
  check(!guest.devices.length && !peers[0].transceivers[0].sender.track, 'media sent before acceptance');
  g('end').onclick();
  await until(() => !h('voice').hidden, 'decline completion');
  await call(h,g,'voice');
  await call(g,h,'video');
  log('Call decline, audio, video, mute, screen sharing and cleanup on the same connection');

  host.close();
  guest.close();

  // Pair two portable tabs after the original offer/answer ICE path fails.
  // Match a single POST to a single GET, independent of which arrives first.
  const posts = [];
  const waiting = new Map();
  let corrupt = false;
  const response = bytes => ({
    ok: true, body: { getReader() {
      let i = 0;
      return {
        async read() {
          if (i >= bytes.length) return { done: true };
          const value = bytes.slice(i, i + 19);
          i += value.length;
          return { done: false, value };
        },
        async cancel() {}
      };
    } }
  });
  const relayFetch = (url, opts) => new Promise((resolve, reject) => {
    check(url.startsWith('https://ppng.io/low-v1-'), 'unexpected destination');
    check(opts.credentials === 'omit' && opts.redirect === 'error' &&
      opts.referrerPolicy === 'no-referrer', 'relay request leaks browser context');
    const req = { resolve, ...opts };
    if (opts.method === 'POST') posts.push({ url, body: opts.body });
    const first = waiting.get(url);
    if (!first) {
      waiting.set(url, req);
      opts.signal.addEventListener('abort', () => {
        if (waiting.get(url) !== req) return;
        waiting.delete(url);
        reject(Error('aborted'));
      }, { once: true });
      return;
    }
    check(first.method !== req.method, 'repeated relay path');
    waiting.delete(url);
    const [post,get] = first.body ? [first,req] : [req,first];
    const packet = post.body.slice();
    if (corrupt) packet[packet.length - 1] ^= 1;
    get.resolve(response(packet));
    post.resolve(response(new TextEncoder().encode('[INFO] Sent successfully!')));
  });
  const alpha = tab(null,relayFetch), beta = tab(null,relayFetch);
  const a = alpha.$, b = beta.$;
  try {
    await until(() => !a('setup').hidden && !b('setup').hidden, 'browser startup');
    await a('create').onclick();
    b('join').onclick();
    b('key').value = a('key').value;
    b('input').value = a('output').value;
    await beta.submit();
    a('input').value = b('output').value;
    peers.at(-1).blocked = true;
    await alpha.submit();
    check(!a('fallback').hidden && !b('fallback').hidden, 'no fallback on direct failure');
    a('webRelay').onclick();
    b('webRelay').onclick();
    b('joinCode').value = 'invalid';
    await b('relayForm').onsubmit({ preventDefault() {} });
    check(!posts.length && !waiting.size, 'unexpected network contact');
    const hostStart = a('makeCode').onclick();
    const code = a('key').value;
    check(code.startsWith('low-relay1.'), 'missing private code');
    b('joinCode').value = code;
    const guestStart = b('relayForm').onsubmit({ preventDefault() {} });
    await until(() => !a('chat').hidden && !b('chat').hidden, 'one-code relay fallback');
    await Promise.all([hostStart,guestStart]);
    check(!a('key').value && !b('joinCode').value, 'relay code left visible after join');
    check(a('mode').textContent === 'HTTPS relay' && b('mode').textContent === 'HTTPS relay', 'relay mode missing');
    for (const [from,to] of [[a,b],[b,a]]) {
      from('msg').value = 'Relay-only private test';
      await from('compose').onsubmit({preventDefault() {}});
      await until(() => to('log').children.at(-1)?.children[0].textContent === 'peer > ', 'HTTPS chat');
      check(to('log').children.at(-1).children[1] === 'Relay-only private test', 'wrong relay content');
    }
    const secret = code.split('.')[2];
    check(posts.length === 5 && posts.every(p => !p.url.includes(secret) &&
      !new TextDecoder().decode(p.body).includes('Relay-only private test')), 'relay privacy regression');
    check(new Set(posts.map(p => p.url)).size === posts.length, 'reused rendezvous path');
    log('Direct failure, opt-in HTTPS fallback, key confirmation, encrypted two-way chat');
    for (const [from,to,type] of [[a,beta,'image/png'],[b,alpha,'video/mp4']]) {
      const expected = Uint8Array.from({ length: 4096 }, (_,i) => i % 251);
      const count = to.blobs.length;
      from('file').files = [{ type, size: expected.length, arrayBuffer: async () => expected.buffer }];
      await from('file').onchange();
      await until(() => to.blobs.length > count, 'received ' + type);
      const file = to.blobs.at(-1);
      const actual = new Uint8Array(await file.arrayBuffer());
      check(file.type === type && actual.length === expected.length &&
        actual.every((v,i) => v === expected[i]), 'altered media on the HTTPS relay');
    }
    check(!alpha.devices.length && !beta.devices.length, 'relay chat opened a microphone or camera');
    a('voice').onclick();
    await until(() => !b('accept').hidden, 'HTTPS relay call offer');
    b('accept').onclick();
    await until(() => !a('mute').hidden && !b('mute').hidden, 'HTTPS relay call acceptance');
    peers.at(-1).connectionState = 'failed';
    peers.at(-1).onconnectionstatechange();
    await until(() => !a('voice').hidden && !b('voice').hidden, 'call route failure cleanup');
    check(!a('send').disabled && !b('send').disabled, 'failed WebRTC call broke relay chat');
    check([...alpha.devices,...beta.devices].every(t => t.readyState === 'ended'), 'device active after failed call');
    log('Photo and video bytes, separate WebRTC call failure and device cleanup');
    const before = b('log').children.length;
    corrupt = true;
    a('msg').value = 'damaged message';
    await a('compose').onsubmit({preventDefault() {}});
    await until(() => b('send').disabled, 'reject modified relay ciphertext');
    check(b('log').children.length === before && b('notice').dataset.error === 'true',
      'damaged packet displayed or error missing');
    corrupt = false;
  } finally {
    alpha.close();
    beta.close();
  }
  check(!waiting.size, 'abandoned relay request');
  const creator = tab(null,relayFetch), visitor = tab(null,relayFetch);
  try {
    const c = creator.$, v = visitor.$;
    await until(() => !c('setup').hidden && !v('setup').hidden, 'second relay setup');
    c('webRelay').onclick();
    v('webRelay').onclick();
    const started = c('makeCode').onclick();
    const [version,room,key] = c('key').value.split('.');
    v('joinCode').value = [version,room,tweak(key)].join('.');
    const joined = v('relayForm').onsubmit({preventDefault() {}});
    await started;
    check(c('chat').hidden && v('chat').hidden && c('notice').dataset.error === 'true',
      'relay accepted an incorrect private key');
    v('reset').onclick();
    await joined;
    check(!v('choices').hidden && !waiting.size, 'cancelled relay kept waiting');
    log('Reject modified HTTPS packets and incorrect relay keys, cancel pending connection');
  } finally {
    creator.close();
    visitor.close();
  }

  // Exercise the HTTP packet protocol and bidirectional key confirmation.
  const history = [[], []];
  let generation = '1';
  function api(index) {
    return async (path, request) => {
      if (path === '/mode') return { ok: true, text: async () => index ? 'relay-guest' : 'relay-host' };
      if (path.startsWith('/send/')) {
        if (request.headers['X-Link'] !== generation) return { ok: false };
        const kind = path.slice(6);
        history[1 - index].push([kind, request.body]);
        if (kind === 'packet') history[index].push(['mine-packet',request.body]);
        return { ok: true };
      }
      const cursor = Number(path.slice(6));
      const [kind, data] = history[index][cursor] || [];
      const fields = { 'X-Kind': kind, 'X-Event': String(cursor + 1), 'X-Link': generation };
      return { ok: true, status: data ? 200 : 204, headers: { get: k => fields[k] },
        arrayBuffer: async () => data.buffer };
    };
  }
  const left = tab(api(0)), right = tab(api(1));
  const l = left.$, r = right.$;
  try {
    await until(() => !l('setup').hidden && !r('setup').hidden, 'relay setup');
    l('key').value = r('key').value = 'a0'.repeat(32);
    await Promise.all([left.submit(), right.submit()]);
    await until(() => !l('voice').disabled && !r('voice').disabled, 'relay key confirmation');
    l('msg').value = 'through the relay';
    await l('compose').onsubmit({ preventDefault() {} });
    await until(() => r('log').children.length && l('log').children.length, 'relayed chat');
    check(r('log').children[0].children[1] === 'through the relay', 'relay message mismatch');
    l('voice').onclick();
    await until(() => !r('accept').hidden, 'relay call');
    r('accept').onclick();
    await until(() => !l('mute').hidden && !r('mute').hidden, 'relay call acceptance');
    generation = '2';
    await until(() => l('voice').disabled && r('voice').disabled, 'relay drop');
    check([...left.devices,...right.devices].every(t => t.readyState === 'ended'), 'devices survived disconnect');
    generation = '3';
    await until(() => !l('voice').disabled && !r('voice').disabled, 'reconnection');
    log('Relay key confirmation, encrypted chat, calls and reconnect cleanup');
  } finally {
    left.close();
    right.close();
  }
}
