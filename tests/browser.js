'use strict';

const log = msg => { document.getElementById('result').textContent += msg + '\n'; };
const run = document.getElementById('run');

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
relayTest.onclick = async () => {
  run.disabled = relayTest.disabled = true;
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
    run.disabled = relayTest.disabled = false;
  }
};

run.onclick = async () => {
  run.disabled = relayTest.disabled = true;
  document.getElementById('result').textContent = '';
  try {
    await checkTransport(LowTransport, log);
    await checkAccounts(LowStorage, log);
    await loopback();
    log('All checks passed.');
  } catch (e) {
    log('FAILED / ' + e.message);
  } finally {
    run.disabled = relayTest.disabled = false;
  }
};
