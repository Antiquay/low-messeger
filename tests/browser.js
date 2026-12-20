'use strict';

const log = msg => { document.getElementById('result').textContent += msg + '\n'; };
const run = document.getElementById('run');
const callTest = document.getElementById('callTest');

async function relayCall(live) {
  const T = LowTransport;
  const id = crypto.randomUUID(), nonce = crypto.randomUUID();
  const pending = new Map(), peers = [], contexts = [], tracks = [];
  let failed;
  const interrupt = () => { failed = Error('Relay media interrupted.'); };
  // Keep the normal checks local. The separate opt-in check uses the exact
  // production fetch, encryption and playback paths on the public relay.
  const offline = (path, body) => new Promise(resolve => {
    const first = pending.get(path);
    if (!first) return pending.set(path, { resolve, body });
    pending.delete(path);
    first.resolve(body);
    resolve(first.body);
  });
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 90;
  const paint = canvas.getContext('2d');
  const timer = setInterval(() => {
    paint.fillStyle = '#294039';
    paint.fillRect(0, 0, canvas.width, canvas.height);
    paint.fillStyle = '#78efab';
    paint.fillText('Low ' + Date.now(), 8, 41);
  }, 50);
  try {
    const video = canvas.captureStream(10);
    tracks.push(...video.getTracks());
    contexts.push(LowRelayMedia.prepare(), LowRelayMedia.prepare());
    if (contexts.some(ctx => !ctx)) throw Error('Web Audio unavailable.');
    const key = await T.importKey(T.generateKey());
    for (const [i,role] of ['host','guest'].entries()) {
      const ctx = contexts[i];
      const input = ctx.createMediaStreamDestination();
      const silent = ctx.createConstantSource();
      silent.offset.value = 0;
      silent.connect(input);
      silent.start();
      const mic = input.stream.getAudioTracks()[0];
      tracks.push(mic);
      const local = document.createElement('video');
      local.muted = local.playsInline = true;
      local.srcObject = video;
      const elements = { local, enableAudio: document.createElement('button'), relayRemote: new Image() };
      const relay = { role, other: role === 'host' ? 'guest' : 'host', session: { key }, context: 'test/' };
      const pipe = new LowRelayMedia({
        $: name => elements[name], relay, id, nonce, ctx, mic, connected() {},
        canSee: () => true, sharing: () => false, interrupted: interrupt, failed: interrupt
      });
      if (!live) pipe.io.transfer = offline;
      peers.push({ pipe, elements });
    }
    await Promise.all(peers.map(async ({ pipe, elements }) => {
      await elements.local.play();
      await pipe.start();
    }));
    const deadline = Date.now() + 15000;
    while (!peers.every(({ pipe, elements }) => pipe.next > 0 && elements.relayRemote.naturalWidth === 160)) {
      if (failed) throw failed;
      if (Date.now() > deadline) throw Error('Relay did not play audio and video in both directions.');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    log('Two-way encrypted relay call passed with Web Audio and canvas video' +
      (live ? ' through ppng.io.' : ' in memory.'));
  } finally {
    clearInterval(timer);
    for (const { pipe, elements } of peers) {
      pipe.close();
      elements.local.srcObject = null;
    }
    for (const track of tracks) track.stop();
    for (const ctx of contexts) await ctx?.close();
    pending.clear();
  }
}

async function loopback() {
  const T = LowTransport;
  const config = T.rtcConfig({});
  const sessionKey = await T.importKey(T.generateKey());
  const id = crypto.randomUUID();
  const host = new T.Session('host', sessionKey);
  const guest = new T.Session('guest', sessionKey);
  const media = document.getElementById('preview');
  const received = [];
  let failed;
  function callbacks(session) {
    return {
      status() {},
      failed(error) { failed = error; },
      async receive(kind, data, mine) { received.push(await session.unpack(kind, data, mine)); }
    };
  }
  async function until(fn, title) {
    const deadline = Date.now() + 20000;
    while (!fn()) {
      if (failed) throw failed;
      if (Date.now() > deadline) throw Error('Timed out waiting for ' + title);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }

  const a = new T.Direct(config, callbacks(host));
  const b = new T.Direct(config, callbacks(guest));
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 180;
  const ctx = canvas.getContext('2d');
  const timer = setInterval(() => {
    ctx.fillStyle = '#091710';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.font = '18px monospace';
    ctx.fillStyle = '#88ffbb';
    ctx.fillText('Low  ' + Date.now(), 12, 72);
  }, 50);
  const video = canvas.captureStream(15).getVideoTracks()[0];
  try {
    const invite = await T.encodeInvite(sessionKey, id, await a.media.local());
    const offer = await T.decodeInvite(sessionKey, invite, 'invite');
    const reply = await T.encodeInvite(sessionKey, id, await b.media.local(offer.description));
    const answer = await T.decodeInvite(sessionKey, reply, 'reply', id);
    await a.media.setAnswer(answer.description);
    await until(() => a.connected && b.connected, 'WebRTC loopback');
    log('WebRTC negotiation and both data channels');
    const payload = new Uint8Array(1024 * 1024).fill(87);
    await a.send(await host.pack('video/webm', payload));
    await b.send(await guest.pack('signal', new TextEncoder().encode('test')));
    await until(() => received.length === 2, 'file and control data');
    const file = received.find(item => item.type === 'video/webm');
    if (!file || file.data.length !== payload.length || !file.data.every(n => n === 87) ||
        !received.some(item => item.type === 'signal')) throw Error('Incorrect loopback data');
    log('Encrypted 1 MiB file and return signal on live data channels');
    await a.media.replace('video', video);
    await until(() => b.media.remote.video, 'remote track');
    media.srcObject = new MediaStream([b.media.remote.video]);
    await media.play();
    await until(() => media.videoWidth > 0, 'synthetic picture');
    await a.media.replace('video', null);
    await a.send(await host.pack('text', new TextEncoder().encode('after stop')));
    await until(() => received.length === 3, 'continued chat');
    log('Synthetic video sent, received and stopped with chat still running');
  } finally {
    clearInterval(timer);
    video.stop();
    media.srcObject = null;
    a.close();
    b.close();
  }
}

const relayTest = document.getElementById('relayTest');
callTest.onclick = async () => {
  run.disabled = relayTest.disabled = callTest.disabled = true;
  document.getElementById('result').textContent = '';
  log('Sending synthetic call packets through ppng.io…');
  try { await relayCall(true); }
  catch (e) { log('FAILED / ' + e.message); }
  finally { run.disabled = relayTest.disabled = callTest.disabled = false; }
};
relayTest.onclick = async () => {
  run.disabled = relayTest.disabled = callTest.disabled = true;
  document.getElementById('result').textContent = '';
  log('Testing the public HTTPS relay…');
  const T = LowTransport;
  const code = T.relayCode();
  let rejectTest, timer;
  const failed = new Promise((_, reject) => {
    rejectTest = reject;
    timer = setTimeout(() => reject(Error('Relay test timed out.')), 45000);
  });
  function peer(role) {
    let session, done;
    const received = new Promise(resolve => { done = resolve; });
    const link = new T.WebRelay(role, {
      ready: confirmed => { session = confirmed; },
      failed: rejectTest,
      async receive(...args) { done(await session.unpack(...args)); }
    });
    return { link, received };
  }
  const a = peer('host'), b = peer('guest');
  async function exchange() {
    await Promise.all([a.link.start(code), b.link.start(code)]);
    const data = crypto.getRandomValues(new Uint8Array(4096));
    await Promise.all([a.link.sendMessage('image/png', data), b.link.sendMessage('text', data)]);
    for (const [peer,type] of [[a,'text'],[b,'image/png']]) {
      const packet = await peer.received;
      if (packet?.type !== type || packet.data.length !== data.length ||
          !packet.data.every((byte,i) => byte === data[i])) throw Error('Relay content mismatch.');
    }
  }
  try {
    await Promise.race([exchange(), failed]);
    log('Relay code and encrypted transfers in both directions passed.');
  } catch (e) {
    log('FAILED / ' + e.message);
  } finally {
    clearTimeout(timer);
    a.link.close();
    b.link.close();
    run.disabled = relayTest.disabled = callTest.disabled = false;
  }
};

run.onclick = async () => {
  run.disabled = relayTest.disabled = callTest.disabled = true;
  document.getElementById('result').textContent = '';
  try {
    await relayCall(false);
    await checkTransport(LowTransport, log);
    await checkAccounts(LowStorage, log);
    await loopback();
    log('All checks passed.');
  } catch (e) {
    log('FAILED / ' + e.message);
  } finally {
    run.disabled = relayTest.disabled = callTest.disabled = false;
  }
};
