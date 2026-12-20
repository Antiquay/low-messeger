'use strict';

// An @id names a temporary rendezvous, not a globally verified identity.
// Public requests carry only a random ID and a fresh public key. Profile
// photos, messages and the private relay invite never appear in that post.
const LowRequests = (() => {
  const T = LowTransport, S = LowStorage;
  const cryptoApi = crypto.subtle;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const encode = v => enc.encode(JSON.stringify(v));
  const decode = bytes => JSON.parse(dec.decode(bytes));
  const hex = bytes => Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
  const bytes = s => Uint8Array.from(s.match(/../g), n => parseInt(n, 16));
  const curve = { name: 'ECDH', namedCurve: 'P-256' };
  const invalid = () => Error('Invalid chat request. No chat was opened.');
  const inbox = async id => 'user-' + await S.digest('Low/requests/v1/' + S.handle(id));

  class Request extends T.RelayIO {
    async generate() {
      const pair = await cryptoApi.generateKey(curve, false, ['deriveBits']);
      this.privateKey = pair.privateKey;
      this.publicKey = hex(await cryptoApi.exportKey('raw', pair.publicKey));
    }

    async exchange(remote, sending) {
      if (typeof remote !== 'string' || !/^04[0-9a-f]{128}$/.test(remote) || remote === this.publicKey) throw invalid();
      const other = await cryptoApi.importKey('raw', bytes(remote), curve, false, []);
      const shared = await cryptoApi.deriveBits({ name: 'ECDH', public: other }, this.privateKey, 256);
      this.privateKey = null;
      const material = await cryptoApi.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
      const keys = sending ? [this.publicKey, remote] : [remote, this.publicKey];
      const transcript = encode(['Low/request/1', this.room, this.address, ...keys]);
      const salt = await cryptoApi.digest('SHA-256', transcript);
      this.scope = 'request/1/' + hex(salt) + '/';
      this.check = hex(salt).slice(0, 12).toUpperCase().match(/.{4}/g).join(' ');
      this.key = await cryptoApi.deriveKey({
        name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('Low private request v1')
      }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt','decrypt']);
    }

    async write(path, value) {
      await this.transfer(path, await T.seal(this.key, this.scope + path, encode(value)), 0, 15000);
    }

    async read(path, timeout) {
      const packet = await this.transfer(path, undefined, 2048, timeout);
      return decode(await T.open(this.key, this.scope + path, packet));
    }

    async send(from, to, saved, onWaiting) {
      from = S.handle(from);
      this.address = S.handle(to);
      if (from === this.address) throw Error('Enter your friend’s @id.');
      this.room = await inbox(this.address);
      await this.generate();
      const id = crypto.randomUUID();
      await this.transfer('request', encode({ v: 1, id, key: this.publicKey }), 0, 35000);
      this.room = id;
      const reply = decode(await this.transfer('reply', undefined, 512, 15000));
      await this.exchange(reply.key, true);
      const intro = { from, to: this.address };
      if (saved) {
        const { room, secret } = T.parseCode(saved.secret);
        intro.pair = room;
        intro.proof = hex(await T.seal(await T.importKey(secret), this.scope + 'friend', encode([from, this.address])));
      }
      await this.write('hello', intro);
      onWaiting(this.check);
      const answer = await this.read('answer', 95000);
      if (!answer?.accept) throw Error('Request declined or unavailable. No message was sent.');
      if (answer.to !== this.address || answer.saved !== !!saved) throw invalid();
      if (!saved) T.parseCode(answer.code);
      return { host: false, code: answer.code, saved, peer: this.address };
    }

    async receive(myId, friends) {
      this.address = S.handle(myId);
      this.room = await inbox(this.address);
      this.listening = true;
      const request = decode(await this.transfer('request', undefined, 512, 90000));
      this.listening = false;
      if (request?.v !== 1 || typeof request.id !== 'string' || !T.isNonce(request.id)) throw invalid();
      this.room = request.id;
      await this.generate();
      await this.exchange(request.key, false);
      await this.transfer('reply', encode({ key: this.publicKey }), 0, 15000);
      const intro = await this.read('hello', 15000);
      this.from = S.handle(intro.from);
      if (intro.to !== this.address || this.from !== intro.from || this.from === this.address) throw invalid();
      // A repeated display name never grants access to a saved pairing.
      if (intro.pair || intro.proof) {
        const saved = friends.find(c => c.remembered && c.secret && c.peer?.id === this.from &&
          T.parseCode(c.secret).room === intro.pair);
        if (!saved || typeof intro.proof !== 'string' || !/^(?:[0-9a-f]{2}){29,180}$/.test(intro.proof)) {
          await this.write('answer', { accept: false });
          throw invalid();
        }
        const secret = T.parseCode(saved.secret).secret;
        const proof = await T.open(await T.importKey(secret), this.scope + 'friend', bytes(intro.proof));
        if (dec.decode(proof) !== JSON.stringify([this.from, this.address])) throw invalid();
        this.saved = saved;
      }
      return { from: this.from, saved: this.saved, check: this.check };
    }

    async answer(accept) {
      if (!this.from || this.answered) throw invalid();
      this.answered = true;
      const code = accept && !this.saved ? T.relayCode() : undefined;
      await this.write('answer', { accept, code, to: this.address, saved: !!this.saved });
      if (accept) return { host: true, code, saved: this.saved, peer: this.from };
    }
  }

  return { Request };
})();

// Run at most one inbox read or outgoing request. An accepted request
// hands off to the same encrypted relay and profile flow as manual pairing.
function LowInbox({ $, note, state, show, hide, connect }) {
  let listener, active, retry, expires;
  const status = (message, ready = false) => {
    $('requestStatus').textContent = message;
    $('requestStatus').dataset.ready = String(ready);
  };

  function stop() {
    clearTimeout(retry);
    clearTimeout(expires);
    listener?.close();
    active?.close();
    listener = active = null;
    $('requestView').hidden = true;
    $('allowRequests').disabled = false;
  }

  function prompt(id, incoming, known, check) {
    show();
    $('requestView').hidden = false;
    $('allowRequests').disabled = true;
    $('requestKind').textContent = known ? 'saved friend' : 'new chat request';
    $('requestTitle').textContent = incoming ? id + ' wants to chat' : 'Contacting ' + id;
    $('requestHint').textContent = incoming
      ? 'Accept to exchange profiles and start chatting. Decline to stay private.'
      : check ? 'Waiting for your friend to accept. No message has been sent.'
      : 'Your friend needs Low open with Receive @id requests on.';
    $('verify').hidden = known || !check;
    $('safetyCode').textContent = check || '';
    $('acceptRequest').hidden = !incoming;
    $('acceptRequest').disabled = $('cancelRequest').disabled = false;
    $('cancelRequest').textContent = incoming ? 'decline' : 'cancel';
    status('Chat request in progress');
  }

  function end(request, message, error = false) {
    if (active !== request) return;
    stop();
    hide();
    note(message, error);
    sync();
  }

  async function connected(request, outcome) {
    if (active !== request) return;
    stop();
    hide();
    try { await connect(outcome); }
    catch (e) { note(e.message, true); sync(); }
  }

  async function listen() {
    const { user, friends, enabled } = state();
    if (!enabled || !user.requests || listener || active) return;
    const request = listener = new LowRequests.Request();
    status('Listening for ' + user.id, true);
    try {
      const result = await request.receive(user.id, friends);
      if (listener !== request) return;
      listener = null;
      active = request;
      prompt(result.from, true, !!result.saved, result.check);
      if (!result.saved && friends.some(c => c.peer?.id === result.from)) {
        $('requestHint').textContent = 'This request uses a familiar name but a different pairing. Verify it before accepting a separate chat.';
      }
      note('Chat request from ' + result.from);
      expires = setTimeout(() => end(request, 'Request expired.'), 90000);
    } catch (e) {
      if (listener !== request) return;
      listener = null;
      request.close();
      const quiet = request.listening && e.name === 'TimeoutError';
      if (!quiet) status(/HTTP 40[09]/.test(e.message)
        ? 'This @id may already be open elsewhere. Retrying…'
        : 'Request unavailable. Retrying…');
      retry = setTimeout(listen, quiet ? 500 : 10000);
    }
  }

  function sync() {
    const { user, enabled } = state();
    if (!enabled) {
      stop();
      status('Requests paused during pairing or a live chat');
    } else if (active) {
      return;
    } else if (!user?.requests) {
      stop();
      status('Off · enable to receive new chats');
    } else if (!listener) {
      clearTimeout(retry);
      listen();
    }
  }

  async function send(id, saved) {
    const { user, enabled } = state();
    if (!enabled || active) throw Error('Finish the current conversation or request first.');
    const target = LowStorage.handle(id);
    if (target === user.id) throw Error('Enter your friend’s @id.');
    stop();
    const request = active = new LowRequests.Request();
    prompt(target, false, !!saved);
    note('Sending a private chat request…');
    try {
      const result = await request.send(user.id, target, saved, check => {
        if (active === request) prompt(target, false, !!saved, check);
      });
      await connected(request, result);
    } catch (e) {
      const message = e.name === 'TimeoutError' || /HTTP 40[09]/.test(e.message)
        ? 'No answer from ' + target + '. Check the @id and ask your friend to enable Receive @id requests.'
        : e.message;
      end(request, message, true);
    }
  }

  async function decide(accept) {
    const request = active;
    if (!request) return;
    if (!request.from) { end(request, 'Request cancelled.'); return; }
    if (request.answered) return;
    clearTimeout(expires);
    $('acceptRequest').disabled = $('cancelRequest').disabled = true;
    try {
      const result = await request.answer(accept);
      if (accept) await connected(request, result);
      else end(request, 'Request declined.');
    } catch { end(request, 'Request ended. Ask your friend to try again.', true); }
  }
  $('acceptRequest').onclick = () => decide(true);
  $('cancelRequest').onclick = () => decide(false);
  return { send, sync, stop, busy: () => !!active };
}
