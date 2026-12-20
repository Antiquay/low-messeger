'use strict';

async function checkTransport(T, log) {
  function check(condition, message) {
    if (!condition) throw Error(message);
  }
  async function rejects(action, message) {
    let rejected = false;
    try { await action(); } catch { rejected = true; }
    check(rejected, message);
  }
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const raw = T.generateKey();
  const key = await T.importKey(raw);
  const wrong = await T.importKey(T.generateKey());
  await rejects(() => T.importKey('bad'), 'accepted a short key');

  const id = crypto.randomUUID();
  const offer = { type: 'offer', sdp: 'v=0\r\na=candidate:1 1 udp 7 203.0.113.1 10001 typ srflx\r\n' };
  const invite = await T.encodeInvite(key, id, offer);
  check(!invite.includes(raw) && !invite.includes('203.0.113.1'), 'plaintext in invitation');
  const opened = await T.decodeInvite(key, '  ' + invite + '\n', 'invite');
  check(opened.id === id && opened.description.sdp === offer.sdp, 'invite mismatch');
  await rejects(() => T.decodeInvite(wrong, invite, 'invite'), 'accepted wrong key');
  await rejects(() => T.decodeInvite(key, invite, 'reply'), 'accepted offer for reply');
  await rejects(() => T.decodeInvite(key, invite.slice(0, -7), 'invite'), 'accepted truncated offer');
  const reply = await T.encodeInvite(key, id, { ...offer, type: 'answer' });
  check((await T.decodeInvite(key, reply, 'reply', id)).description.type === 'answer', 'reply mismatch');
  await rejects(() => T.decodeInvite(key, reply, 'reply', crypto.randomUUID()), 'accepted unrelated reply');
  log('Invite and reply encryption, key checks, damaged input and session binding');

  for (const [sender, receiver] of [['host','guest'], ['guest','host']]) {
    const a = new T.Session(sender, key), b = new T.Session(receiver, key);
    const scoped = await a.pack('text', encoder.encode('ordered'), 'room/1/');
    await rejects(() => b.unpack(scoped.kind, scoped.data, false, 'room/2/'), 'accepted reordered packet');
    await rejects(() => b.unpack(scoped.kind, scoped.data, false), 'accepted relay packet without context');
    check((await b.unpack(scoped.kind, scoped.data, false, 'room/1/')).type === 'text', 'missing relay content');
    for (const type of ['text','image/png','video/mp4','signal']) {
      const expected = 'message 你好 👋 ' + type;
      const { kind, data } = await a.pack(type, encoder.encode(expected));
      const tampered = data.slice();
      tampered[tampered.length - 1] ^= 1;
      await rejects(() => b.unpack(kind, tampered, false), 'accepted modified content');
      await rejects(() => a.unpack(kind, data, false), 'accepted reflected content');
      const result = await b.unpack(kind, data, false);
      check(result.type === type && decoder.decode(result.data) === expected, 'decryption mismatch');
      check(await b.unpack(kind, data, false) === null, 'accepted replay');
      check((await a.unpack(kind, data, true)).type === type, 'history decryption mismatch');
    }
  }
  log('Both directions for text, media and signaling, including tamper and replay checks');

  const turn = 'turn:relay.example.org:3478\nturns:relay.example.org:5349?transport=tcp';
  const stun = 'stun:stun.example.org:3478';
  const credentials = { turn, stun, username: 'test', credential: 'test' };
  const conf = T.rtcConfig({ ...credentials, relayOnly: true });
  check(conf.iceTransportPolicy === 'relay' && conf.iceServers.length === 1 &&
    conf.iceServers[0].urls.length === 2, 'relay-only settings');
  check(T.rtcConfig(credentials).iceServers.length === 2, 'mixed settings');
  check(T.rtcConfig({}).iceServers.length === 0, 'LAN unexpectedly used STUN');
  await rejects(() => T.rtcConfig({ relayOnly: true }), 'missing relay not rejected');
  await rejects(() => T.rtcConfig({ turn }), 'missing credentials not rejected');
  await rejects(() => T.rtcConfig({ stun: 'http://example.org' }), 'invalid STUN not rejected');
  log('LAN, STUN, authenticated TURN and relay-only routing');

  const assembler = new T.Assembler(T.MAX_MEDIA + 29);
  await rejects(() => assembler.push(new Uint32Array([0]).buffer), 'zero size accepted');
  await rejects(() => assembler.push(new Uint32Array([0xffffffff]).buffer), 'huge size accepted');
  const complete = [];
  let drained = 0;
  let frames = 0;
  const channel = {
    bufferedAmount: 0, readyState: 'open',
    send(buffer) {
      const frame = buffer instanceof ArrayBuffer ? buffer : buffer.slice().buffer;
      check(frame.byteLength <= 16 * 1024, 'fragment too large');
      const packet = assembler.push(frame);
      if (packet) complete.push(packet);
      frames++;
      this.bufferedAmount += frame.byteLength;
    },
    addEventListener(name, fn) {
      if (name === 'bufferedamountlow') Promise.resolve().then(() => {
        drained++;
        this.bufferedAmount = 0;
        fn();
      });
    },
    removeEventListener() {}
  };
  const pipe = new T.Pipe(channel, T.MAX_MEDIA + 29, () => {}, e => { throw e; });
  const a = new Uint8Array(T.MAX_MEDIA + 29).fill(222);
  const b = new Uint8Array(64).fill(12);
  await Promise.all([pipe.send(a), pipe.send(b)]);
  check(complete.length === 2 && complete[0].length === a.length && complete[0].every(v => v === 222) &&
    complete[1].length === 64 && complete[1][63] === 12, 'transfer content mismatch');
  check(drained > 0 && frames > 2000, 'backpressure not exercised');
  log('32 MiB transfer, bounded fragments, backpressure and queuing');
}
