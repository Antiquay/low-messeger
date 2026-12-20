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
      if (Peer.noCandidates) {
        this.localDescription.sdp = 'v=0\r\n';
        Peer.noCandidates = false;
      }
    }
    async setRemoteDescription({ type }) {
      if (type === 'offer') {
        this.stalled = Peer.stallNextAnswer;
        Peer.stallNextAnswer = false;
        this.other = peers.at(-2);
        this.other.other = this;
        this.addTransceiver('audio');
        this.addTransceiver('video');
      }
      for (const t of this.transceivers) this.ontrack({ track: t.receiver.track });
      if (type === 'answer') {
        for (const pc of [this,this.other]) {
          pc.connectionState = this.other.stalled ? 'connecting' : this.other.blocked ? 'failed' : 'connected';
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

  function tab(request, remote, storage = simulatedStorage(), protocol) {
    const devices = [];
    const blobs = [];
    const BlobType = globalThis.Blob || class {
      constructor([data], { type }) { this.bytes = data.slice(); this.type = type; }
      async arrayBuffer() { return this.bytes.buffer; }
      async text() { return String(this.bytes); }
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
    function element(tag) {
      return {
        tag, value: '', dataset: {}, children: [], textContent: '', hidden: false,
        append(...items) {
          for (const item of items) {
            if (typeof item === 'object') item.parent = this;
            this.children.push(item);
          }
        },
        replaceChildren(...items) { this.textContent = ''; this.children = []; this.append(...items); },
        querySelector(selector) { return this.children.find(c => selector.split(',').includes(c.tag)); },
        remove() { this.parent.children.splice(this.parent.children.indexOf(this),1); },
        get firstChild() { return this.children[0]; },
        getContext() { return { fillRect() {}, drawImage() {} }; },
        toDataURL() { return 'data:image/jpeg;base64,/9j/2Q=='; },
        toBlob(cb, type) {
          const bytes = Uint8Array.of(255,216,255,1,2,3,255,217);
          cb({ size: bytes.length, type, arrayBuffer: async () => bytes.buffer });
        },
        setAttribute() {}, removeAttribute(name) { delete this[name]; }, focus() {}, async play() {}
      };
    }
    const $ = id => (elements[id] ??= element());
    for (const id of ['account','authForm','setup','chat','reader','prefs','storageOff','requestView','workspace','backActive']) $(id).hidden = true;
    $('stun').value = 'stun:stun.example.org:3478';
    $('callRoute').value = 'auto';
    for (const id of ['local','remote','sound','enableAudio','relayRemote']) $(id).hidden = true;
    const document = { body: element(), getElementById: $, createElement: element };
    const window = { ...storage, crypto, confirm: () => true,
      location: { protocol: protocol || (request ? 'http:' : 'file:'), reload() { window.reloaded = true; } },
      addEventListener(name, callback) { this[name] = callback; } };
    const bindings = {
      window, document, navigator: { mediaDevices }, crypto, RTCPeerConnection: Peer,
      location: window.location, createImageBitmap: async () => ({ width: 120, height: 140, close() {} }),
      MediaStream: Stream, TextEncoder, TextDecoder, btoa, atob,
      setTimeout: (callback, ms) => setTimeout(callback, window.shortIce && ms === 8000 ? 50 : ms),
      Blob: BlobType, URL: {
        createObjectURL(blob) { blobs.push(blob); return 'blob:mock-' + blobs.length; },
        revokeObjectURL() {}
      },
      fetch: request || remote || (async () => { throw Error('Portable client called local API'); })
    };
    new Function(...Object.keys(bindings), sources.join('\n'))(...Object.values(bindings));
    return { $, window, storage, devices, blobs, close: window.pagehide, submit: () => $('pair').onsubmit({ preventDefault() {} }) };
  }

  // Supply opposite microphone levels and different device sample rates so
  // an accidental local loopback or a rate conversion error is visible.
  function syntheticAudio(instance, level, rate, worklet = false) {
    const contexts = [];
    Object.assign(instance.$('local'), { videoWidth: 640, videoHeight: 360, readyState: 2 });
    if (worklet) instance.window.AudioWorkletNode = class {
      constructor(ctx, name) {
        check(name === 'low-input' && ctx.Processor, 'worklet missing');
        this.ctx = ctx;
        this.port = { close() { this.closed = true; } };
        const processor = new ctx.Processor();
        processor.port = { postMessage: block => this.port.onmessage({ data: block.slice() }) };
        ctx.pulse = () => {
          for (let i = 0; i < 48; i++) processor.process([[new Float32Array(128).fill(level)]]);
        };
      }
      connect() { this.ctx.pulse(); }
      disconnect() { this.ctx.stopped = this.port.closed; }
    };
    instance.window.AudioContext = class {
      constructor() {
        this.sampleRate = rate;
        this.state = 'running';
        this.opened = Date.now();
        this.heard = [];
        if (worklet) this.audioWorklet = { addModule: async url => {
          const blob = instance.blobs[Number(url.split('-').at(-1)) - 1];
          const load = new Function('AudioWorkletProcessor','registerProcessor', await blob.text());
          load(class {}, (name, Processor) => { if (name === 'low-input') this.Processor = Processor; });
        } };
        contexts.push(this);
      }
      get currentTime() { return (Date.now() - this.opened) / 1000; }
      async resume() { this.state = 'running'; this.onstatechange?.(); }
      async close() { this.state = 'closed'; }
      createMediaStreamSource(stream) {
        check(stream.getAudioTracks().length === 1, 'no input track');
        return { connect() {}, disconnect() {} };
      }
      createScriptProcessor() {
        check(!worklet, 'unexpected worklet fallback');
        const node = { connect: () => this.pulse(), disconnect: () => { this.stopped = true; } };
        this.pulse = () => node.onaudioprocess({ inputBuffer: {
          getChannelData: () => new Float32Array(rate / 10).fill(level)
        } });
        return node;
      }
      createBuffer(channels, count, sampleRate) {
        check(channels === 1 && sampleRate === 16000, 'incorrect playback format');
        const pcm = new Float32Array(count);
        return { getChannelData: () => pcm };
      }
      createBufferSource() {
        const output = { connect() {}, start: () => this.heard.push(output.buffer.getChannelData(0)) };
        return output;
      }
    };
    return contexts;
  }
  const submit = form => form.onsubmit({ preventDefault() {} });
  const password = 'Test-only example passphrase';
  async function login(instance, id, first = true, photo = false) {
    const el = instance.$;
    await until(() => !el('authForm').hidden, 'account screen');
    check(el('setup').hidden && el('newProfile').hidden !== first, 'account not first or wrong auth mode');
    el('username').value = '@' + id;
    el('nickname').value = id.toUpperCase();
    el('password').value = el('confirmPassword').value = password;
    if (photo) {
      el('authFile').files = [{type:'image/png',size:128}];
      await el('authFile').onchange();
    }
    await submit(el('authForm'));
    check(!el('setup').hidden && el('account').hidden && !el('password').value, 'login failed ' + el('authError').textContent);
  }
  const host = tab(), guest = tab();
  const h = host.$, g = guest.$;
  await Promise.all([login(host,'blue'),login(guest,'green')]);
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
  let corrupt = false, corruptMedia = false, dropMedia = false;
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
    if (dropMedia && opts.method === 'POST' && url.includes('-media-')) {
      dropMedia = false;
      reject(Error('Lost upload'));
      return;
    }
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
    if (corrupt || (corruptMedia && url.includes('-media-'))) packet[packet.length - 1] ^= 1;
    get.resolve(response(packet));
    post.resolve(response(new TextEncoder().encode('[INFO] Sent successfully!')));
  });
  const alpha = tab(null,relayFetch), beta = tab(null,relayFetch);
  const a = alpha.$, b = beta.$;
  try {
    await Promise.all([login(alpha,'moon',true,true),login(beta,'star')]);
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
    await until(() => a('saveState').textContent.includes('reconnect ready') && b('saveState').textContent.includes('reconnect ready'), 'saved contact');
    check(b('peer').children[0].children[0]?.src === 'data:image/jpeg;base64,/9j/2Q==' &&
      b('peer').children[1].children[1].textContent === '@moon', 'profile picture or handle missing');
    a('editName').value = 'New Moon';
    await submit(a('editProfile'));
    await until(() => b('peer').children[1].children[0].textContent === 'New Moon', 'nickname update');
    check(posts.length >= 8 && posts.every(p => !p.url.includes(secret) && !p.url.includes('moon') &&
      !new TextDecoder().decode(p.body).includes('@moon') &&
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
    const soundA = syntheticAudio(alpha, 0.25, 48000, true);
    const soundB = syntheticAudio(beta, -0.5, 44100);
    const mediaPosts = () => posts.filter(p => p.url.includes('-media-'));
    const relayUp = () => [a,b].every(el => el('state').textContent === 'connected · relay');
    const stopped = () => !a('voice').hidden && !b('voice').hidden;
    function checkStopped() {
      check(stopped() && !a('send').disabled && !b('send').disabled, 'call damaged chat');
      check([...alpha.devices,...beta.devices].every(t => t.readyState === 'ended'), 'devices still active');
      check([...soundA,...soundB].every(c => c.state === 'closed' && (!c.pulse || c.stopped)), 'audio leaked');
      check([a,b].every(el => el('relayRemote').hidden && !el('relayRemote').src), 'last video frame retained');
      check(![...waiting.keys()].some(path => path.includes('-media-')), 'media request still pending');
    }
    check(!a('callRoute').hidden && !b('callRoute').hidden, 'HTTPS call route selector missing');
    a('video').onclick();
    await until(() => !b('accept').hidden, 'relay-capable call');
    check(!soundB.length && !mediaPosts().length, 'media before acceptance');
    b('accept').onclick();
    await until(() => !a('mute').hidden && !b('mute').hidden, 'WebRTC connected');
    check(!mediaPosts().length, 'relay in use on a working WebRTC call');
    peers.at(-1).connectionState = 'failed';
    peers.at(-1).onconnectionstatechange();
    await until(relayUp, 'both sides switching to HTTPS after a failed route');
    await until(() => !a('relayRemote').hidden && !b('relayRemote').hidden, 'two-way relay camera');
    for (const [contexts, expected, length] of [[soundA,-0.5,1600],[soundB,0.25,2048]]) {
      const pcm = contexts.at(-1).heard[0];
      check(pcm?.length === length && pcm.every(x => Math.abs(x - expected) < 0.001), 'incorrect remote audio');
    }
    check(mediaPosts().every(p => !p.url.includes(secret) && p.body.length > 28 &&
      !p.body.some((_,i) => [255,216,255,1,2,3,255,217].every((v,k) => p.body[i+k] === v))), 'plaintext call data');
    a('mute').onclick();
    soundA.at(-1).pulse();
    const uploads = mediaPosts().length;
    await until(() => mediaPosts().length >= uploads + 4, 'muted call still live');
    check(soundB.at(-1).heard.length === 1, 'muted microphone delivered audio');
    a('mute').onclick();
    soundA.at(-1).pulse();
    await until(() => soundB.at(-1).heard.length === 2, 'unmute');
    const devices = alpha.devices.length + beta.devices.length;
    dropMedia = true;
    await until(() => !dropMedia && relayUp() && mediaPosts().some(p => /-media-(host|guest)-1-/.test(p.url)),
      'recovery after a lost media transfer');
    soundB.at(-1).pulse();
    await until(() => soundA.at(-1).heard.length === 2, 'audio resumed on new paths');
    check(alpha.devices.length + beta.devices.length === devices, 'recovery reopened devices');
    b('end').onclick();
    await until(stopped, 'relay video hangup');
    checkStopped();
    log('WebRTC failure switched to encrypted relay video, resampled voice, mute, recovery and hangup');

    a('callRoute').value = 'relay';
    const peerCount = peers.length, beforeDecline = mediaPosts().length;
    a('voice').onclick();
    await until(() => !b('accept').hidden, 'relay call decline');
    b('end').onclick();
    await until(stopped, 'relay call declined');
    check(mediaPosts().length === beforeDecline && soundB.length === 1, 'declined call collected media');
    checkStopped();
    b('relayOnly').checked = true;
    b('relayOnly').onchange();
    a('voice').onclick();
    await until(() => !a('voice').hidden && a('notice').textContent.includes('0.6'), 'TURN-only rejection');
    check(b('accept').hidden && soundB.length === 1 && mediaPosts().length === beforeDecline,
      'relay call bypassed TURN-only policy');
    b('relayOnly').checked = false;
    b('relayOnly').onchange();
    checkStopped();
    a('voice').onclick();
    await until(() => !b('accept').hidden, 'relay-only call');
    b('accept').onclick();
    await until(relayUp, 'relay-only voice call');
    check(peers.length === peerCount && a('relayRemote').hidden && b('relayRemote').hidden,
      'relay-only voice call used WebRTC or opened video');
    b('share').onclick();
    await until(() => !a('relayRemote').hidden && !b('share').disabled, 'voice call screen sharing over relay');
    b('share').onclick();
    await until(() => a('relayRemote').hidden && !b('share').disabled, 'stop relay screen share');
    a('end').onclick();
    await until(stopped, 'voice hangup');
    checkStopped();
    log('Relay-only calls skipped WebRTC, respected decline and supported voice and screen sharing');

    a('callRoute').value = 'auto';
    alpha.window.shortIce = true;
    a('voice').onclick();
    await until(() => !b('accept').hidden, 'stalled ICE offer');
    Peer.stallNextAnswer = true;
    b('accept').onclick();
    await until(relayUp, 'connecting timeout switched to relay');
    check(peers.length === peerCount + 2 && peers.at(-1).stalled, 'stalled route was never attempted');
    corruptMedia = true;
    await until(stopped, 'damaged media rejected');
    corruptMedia = false;
    alpha.window.shortIce = false;
    checkStopped();
    check([a,b].some(el => el('notice').textContent.includes('interrupted')), 'missing failure reason');
    check(new Set(mediaPosts().map(p => p.url)).size === mediaPosts().length, 'reused media path');
    check(a('log').children.length === 4 && b('log').children.length === 4, 'live media entered chat history');
    log('Stalled connection recovered, altered relay media ended only the call and left no saved media');
    Peer.noCandidates = true;
    b('video').onclick();
    await until(() => !a('accept').hidden && a('state').textContent.includes('relay'), 'no-candidate relay offer');
    a('accept').onclick();
    await until(relayUp, 'no-candidate video call on a new path');
    await until(() => !a('relayRemote').hidden && !b('relayRemote').hidden, 'camera after media error');
    const activeMic = beta.devices.filter(t => t.kind === 'audio').at(-1);
    activeMic.stop();
    activeMic.onended();
    await until(stopped, 'microphone removed');
    checkStopped();
    check(b('notice').textContent.includes('Microphone disconnected'), 'missing device error');
    log('Fresh relay video after ICE returned no candidates and safe microphone removal');
    const before = b('log').children.length;
    corrupt = true;
    a('msg').value = 'damaged message';
    await a('compose').onsubmit({preventDefault() {}});
    await until(() => b('send').disabled, 'reject modified relay ciphertext');
    check(b('log').children.length === before && b('notice').dataset.error === 'true',
      'damaged packet displayed or error missing');
    corrupt = false;
    await Promise.all([a('signOut').onclick(), b('signOut').onclick()]);
    check(alpha.window.reloaded && beta.window.reloaded && !a('log').children.length &&
      !b('log').children.length, 'sign out did not clear the view');
  } finally {
    alpha.close();
    beta.close();
  }
  check(!waiting.size, 'abandoned relay request');
  // Reload both browser profiles and rejoin without using the old invite.
  const firstRoom = posts[0].url.slice(0, -5);
  const beforeLogin = posts.length;
  const moon = tab(null,relayFetch,alpha.storage,'https:');
  const star = tab(null,relayFetch,beta.storage,'https:');
  const m = moon.$, s = star.$;
  try {
    await Promise.all([login(moon,'moon',false), login(star,'star',false)]);
    check(m('saved').hidden === false && s('saved').hidden === false, 'saved chats hidden');
    check(m('myProfile').children[1].children[0].textContent === 'New Moon', 'profile update lost');
    s('findFriend').value = '@nobody';
    s('findFriend').oninput();
    check(!s('friendList').children.length, 'unrelated alias found');
    s('findFriend').value = '@MOON';
    s('findFriend').oninput();
    check(s('friendList').children.length === 1 && m('friendList').children.length === 1, 'saved handle search');
    await Promise.all([s('friendList').firstChild.onclick(),m('friendList').firstChild.onclick()]);
    check(!s('reader').hidden && s('historyLog').children.length === 4 &&
      s('historyLog').children[0].children[1] === 'Relay-only private test' &&
      s('historyLog').children[2].children[1].tag === 'img' &&
      s('historyLog').children[3].children[1].tag === 'video', 'missing text or media after relaunch');
    check(posts.length === beforeLogin && !waiting.size, 'opening history contacted the relay');
    check(!m('reconnect').hidden && !s('reconnect').hidden, 'missing reconnect button');
    await Promise.all([s('reconnect').onclick(),m('reconnect').onclick()]);
    await until(() => !m('chat').hidden && !s('chat').hidden, 'saved reconnect');
    check(posts.slice(beforeLogin).every(p => !p.url.startsWith(firstRoom) && !p.url.includes('moon') &&
      !p.url.includes('star') && !new TextDecoder().decode(p.body).includes('low-relay1.')),
      'reused original invite room or sent plaintext credentials');
    check(!s('key').value && !m('key').value && s('log').children.length === 5, 'history not restored into chat');
    s('msg').value = 'hello after reconnect';
    await submit(s('compose'));
    await until(() => m('log').children.at(-1)?.children[1] === 'hello after reconnect', 'chat after reconnect');
    await until(() => s('saveState').textContent.includes('reconnect ready') &&
      m('saveState').textContent.includes('reconnect ready'), 'reconnect stored');
    log('GitHub Pages mode, profile updates, sign-out, offline history, @id search and fresh code-free reconnect');
    moon.storage.full = true;
    m('msg').value = 'full disk';
    await submit(m('compose'));
    await until(() => s('log').children.at(-1)?.children[1] === 'full disk', 'send with full storage');
    check(m('saveState').dataset.error === 'true' && !m('send').disabled, 'failed write was silent or broke chat');
    moon.storage.full = false;
    await Promise.all([m('lock').onclick(),s('lock').onclick()]);
    check(m('chat').hidden && !m('setup').hidden && !m('log').children.length &&
      m('friendList').children.length === 1, 'disconnect did not return to same saved friend');
    await s('friendList').firstChild.onclick();
    check(s('historyLog').children.length === 6, 'reconnect duplicated or dropped history');
    await s('clearChat').onclick();
    check(!s('historyLog').children.length && !s('reconnect').hidden, 'clear removed reconnect');
    await s('forgetFriend').onclick();
    check(!s('saved').hidden && !s('friendList').children.length, 'forget left saved contact');
  } finally { moon.close(); star.close(); }
  check(!waiting.size, 'reconnected client retained a request');
  const blocked = tab(null, relayFetch, {});
  await until(() => !blocked.$('storageOff').hidden, 'blocked storage explanation');
  blocked.$('guest').onclick();
  check(!blocked.$('setup').hidden && blocked.$('version').textContent.includes('history off'), 'guest saving state');
  blocked.close();
  log('Disconnect, history controls and storage-unavailable guest fallback');
  const creator = tab(null,relayFetch), visitor = tab(null,relayFetch);
  try {
    await Promise.all([login(creator,'left'),login(visitor,'right')]);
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

  const beforeNames = posts.length;
  const sender = tab(null,relayFetch,simulatedStorage(),'https:');
  const receiver = tab(null,relayFetch,simulatedStorage(),'https:');
  let again, afterLogout;
  try {
    const x = sender.$, y = receiver.$;
    x('rememberMe').checked = true;
    await Promise.all([login(sender,'orca'),login(receiver,'llama')]);
    check(!waiting.size && posts.length === beforeNames, 'inbox contacted without consent');
    check(!x('workspace').hidden && x('workspace').dataset.pane === 'list', 'missing chat list');
    x('recipient').value = '@orca';
    await submit(x('lookupForm'));
    check(!waiting.size, 'request sent to self');
    y('allowRequests').checked = true;
    await y('allowRequests').onchange();
    await until(() => waiting.size === 1, 'username listener');
    x('findFriend').value = '@LLAMA';
    const declined = submit(x('searchForm'));
    await until(() => !y('requestView').hidden && !y('acceptRequest').hidden, 'incoming username request');
    await until(() => !!x('safetyCode').textContent, 'safety code');
    check(x('safetyCode').textContent === y('safetyCode').textContent &&
      y('requestTitle').textContent.includes('@orca'), 'safety code or username mismatch');
    check(x('chat').hidden && y('chat').hidden && !x('friendList').children.length, 'chat before consent');
    await y('cancelRequest').onclick();
    await declined;
    check(x('chat').hidden && x('notice').textContent.includes('declined') && !y('friendList').children.length, 'decline ignored');
    x('newChat').onclick();
    x('recipient').value = 'llama';
    const accepted = submit(x('lookupForm'));
    await until(() => !y('requestView').hidden && !y('acceptRequest').hidden, 'second username request');
    await Promise.all([y('acceptRequest').onclick(), accepted]);
    await until(() => !x('chat').hidden && !y('chat').hidden, 'new chat after acceptance');
    await until(() => x('saveState').textContent.includes('reconnect ready') &&
      y('saveState').textContent.includes('reconnect ready'), 'remembered username connection');
    check(!x('key').value && !y('key').value && !x('joinCode').value && !y('joinCode').value, 'manual key input required');
    check(!sender.devices.length && !receiver.devices.length, 'request accessed microphone or camera');
    y('chatBack').onclick();
    x('msg').value = 'Hey from the side panel!';
    await submit(x('compose'));
    const detail = (el, cls) => el('friendList').firstChild?.children.find(n => n.className === cls);
    await until(() => detail(y,'preview')?.textContent === 'Hey from the side panel!', 'chat list preview');
    check(detail(y,'badge')?.textContent === '1' && detail(y,'handle')?.textContent === '@orca', 'badge or handle missing');
    await y('friendList').firstChild.onclick();
    await until(() => !detail(y,'badge'), 'mark read');
    check(y('workspace').dataset.pane === 'detail', 'open chat on mobile');
    check(posts.slice(beforeNames).every(p => !/orca|llama/i.test(p.url) &&
      !/@orca|@llama|side panel|low-relay1\./i.test(new TextDecoder().decode(p.body))), 'name or content exposed on relay');
    log('Username lookup, request consent, matching safety code, encrypted text, chat list previews and unread state');
    await Promise.all([x('lock').onclick(), y('lock').onclick()]);
    sender.close();
    const sameName = tab(null,relayFetch,simulatedStorage(),'https:');
    try {
      await login(sameName,'orca');
      sameName.$('recipient').value = '@llama';
      const request = submit(sameName.$('lookupForm'));
      await until(() => !y('requestView').hidden && y('requestTitle').textContent.includes('@orca'), 'same-name request');
      check(y('requestKind').textContent === 'new chat request' &&
        y('requestHint').textContent.includes('different pairing') && !y('verify').hidden,
        'same-name stranger impersonated the saved contact');
      await y('cancelRequest').onclick();
      await request;
      check(y('friendList').children.length === 1 && sameName.$('chat').hidden, 'identity collision linked saved history');
    } finally { sameName.close(); }
    again = tab(null,relayFetch,sender.storage,'https:');
    const z = again.$;
    await until(() => !z('setup').hidden, 'remembered login across reload');
    check(z('account').hidden && z('friendList').children.length === 1 && z('staySignedIn').checked, 'remembered list');
    await z('friendList').firstChild.onclick();
    check(!z('pingFriend').hidden && z('historyLog').children.length === 1, 'saved friend message option');
    const existing = z('pingFriend').onclick();
    await until(() => !y('requestView').hidden && y('requestKind').textContent === 'saved friend', 'verified friend request');
    await Promise.all([y('acceptRequest').onclick(), existing]);
    await until(() => !z('chat').hidden && !y('chat').hidden, 'saved friend username message');
    y('msg').value = 'Welcome back';
    await submit(y('compose'));
    await until(() => z('log').children.at(-1)?.children[1] === 'Welcome back', 'return message');
    check(z('friendList').children.length === 1 && y('friendList').children.length === 1, 'reconnect created a duplicate');
    await Promise.all([z('lock').onclick(), y('lock').onclick()]);
    y('allowRequests').checked = false;
    await y('allowRequests').onchange();
    check(!waiting.size, 'turning off username requests left a listener');
    z('recipient').value = '@offline';
    const cancelled = submit(z('lookupForm'));
    await until(() => waiting.size === 1, 'offline request started');
    await z('cancelRequest').onclick();
    await cancelled;
    check(!waiting.size && !z('setup').hidden && z('chat').hidden, 'cancelled request leaked a post');
    await z('signOut').onclick();
    afterLogout = tab(null,relayFetch,sender.storage,'https:');
    await until(() => !afterLogout.$('authForm').hidden, 'login after sign-out');
    check(afterLogout.$('setup').hidden, 'remember me survived explicit sign out');
    log('Remember me, same-name warning, saved contact proof, cancellation, listener shutdown and sign-out');
  } finally {
    sender.close();
    receiver.close();
    again?.close();
    afterLogout?.close();
  }
  check(!waiting.size, 'orphaned username listener');
  const noAnswer = tab(null,async () => {
    const error = Error('offline');
    error.name = 'TimeoutError';
    throw error;
  },simulatedStorage(),'https:');
  try {
    await login(noAnswer,'traveler');
    noAnswer.$('recipient').value = '@offline';
    await submit(noAnswer.$('lookupForm'));
    check(noAnswer.$('notice').textContent.includes('No answer') && !noAnswer.$('setup').hidden &&
      !noAnswer.$('friendList').children.length, 'timeout showed a fake chat or no explanation');
    log('No answer returns to the chat list without storing a conversation');
  } finally { noAnswer.close(); }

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
    await Promise.all([login(left,'left'),login(right,'right')]);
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
