'use strict';

(() => {
  const T = LowTransport;
  const $ = id => document.getElementById(id);
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  let mode, step, session, link, inviteId, connectTimer;
  let connected = false;
  let online = false;
  let sendingFile = false;
  let probe, presenceTimer, lastAck, remoteTab, tabId;

  function note(message, error = false) {
    $('notice').textContent = message;
    $('notice').dataset.error = String(error);
  }
  const report = e => note(e.message || String(e), true);
  const attempt = fn => async event => {
    try { await fn(event); } catch (e) { report(e); }
  };

  function showSettings(open) {
    $('prefs').hidden = !open;
    $('settings').setAttribute('aria-expanded', String(open));
  }
  $('settings').onclick = () => showSettings($('prefs').hidden);
  $('closePrefs').onclick = () => showSettings(false);
  try { $('theme').value = localStorage.getItem('low.theme') || 'mint'; } catch { /* private tab */ }
  document.body.dataset.theme = $('theme').value;
  $('theme').onchange = () => {
    document.body.dataset.theme = $('theme').value;
    try { localStorage.setItem('low.theme', $('theme').value); } catch { /* session only */ }
  };

  function config() {
    if (mode.startsWith('lan-')) return T.rtcConfig({});
    return T.rtcConfig({
      stun: $('stun').value, turn: $('turn').value,
      username: $('turnUser').value, credential: $('turnPass').value,
      relayOnly: $('relayOnly').checked
    });
  }

  function showPrivacy() {
    if (['relay','code','joining','reconnect','requested'].includes(step)) {
      $('privacy').textContent = 'Creating or joining contacts ppng.io. It sees IPs, timing and sizes. Low encrypts messages, files and relay calls in your browser. Auto tries WebRTC first, which can reveal your IP to your friend. Choose Relay for calls to skip WebRTC.';
      return;
    }
    const isLan = mode?.startsWith('lan-');
    const custom = $('stun').value.trim();
    const routes = $('relayOnly').checked ? 'Only your configured TURN relay will be used.'
      : (custom ? 'STUN (' + custom + ') sees your IP. ' : '') +
        'Your friend may see your IP. Use TURN only in Settings for a relayed route.';
    $('privacy').textContent = isLan ? 'LAN mode keeps discovery on your local network.'
      : mode === 'internet' ? routes : 'The Low relay handles encrypted chat and call setup. For calls, ' + routes;
  }
  $('stun').onchange = showPrivacy;
  $('relayOnly').onchange = () => {
    if (!$('relayOnly').checked) $('callRoute').value = 'auto';
    calls.refresh();
    showPrivacy();
    if (online && link instanceof T.WebRelay) routeHint();
  };

  function guide(title, text, label) {
    $('heading').textContent = title;
    $('guide').textContent = text;
    $('step').textContent = label;
  }

  function stage(next) {
    step = next;
    home.landing(['pick','unlock'].includes(step), mode === 'internet');
    showPrivacy();
    $('download').hidden = mode !== 'internet' || window.location?.protocol !== 'http:' || step !== 'pick';
    $('fallback').hidden = !['pick','failed','reply'].includes(step);
    $('relayOptions').hidden = step !== 'relay';
    $('webRelay').className = step === 'failed' ? 'primary' : '';
    $('keyLabel').textContent = step === 'code' ? 'Private relay code' : 'Private key';
    $('choices').hidden = step !== 'pick';
    $('reset').hidden = ['pick','unlock'].includes(step);
    $('secret').hidden = !['host','join','unlock','code'].includes(step);
    $('key').readOnly = ['host','code'].includes(step);
    $('keyHint').hidden = step === 'unlock';
    $('copyKey').hidden = !['host','code'].includes(step);
    $('copyKey').textContent = step === 'code' ? 'copy code' : 'copy key';
    $('keyHint').textContent = step === 'code'
      ? 'This code includes the secret key. Give it only to your friend through a trusted private channel.'
      : 'Keep the key separate from the invite. Share it through a trusted private channel.';
    $('outgoing').hidden = !['host','reply'].includes(step);
    $('incoming').hidden = !['host','join'].includes(step);
    $('submit').hidden = !['host','join','unlock'].includes(step);
    $('submit').disabled = false;
    $('key').type = 'password';
    $('reveal').textContent = 'show';
    $('setup').hidden = false;
    const host = step === 'host';
    $('outLabel').textContent = host ? 'Your encrypted invite' : 'Your encrypted reply';
    $('inLabel').textContent = host ? 'Friend’s reply' : 'Friend’s invite';
    $('copy').textContent = host ? 'copy invite' : 'copy reply';
    if (step === 'pick') {
      guide($('lookup').hidden ? 'Pair with a friend' : 'Message a friend',
        $('lookup').hidden ? 'Use a private relay code or exchange a direct invite and reply.'
          : 'Enter their @id to send a chat request. They can accept or decline.', '02 / new chat');
    } else if (step === 'requested') {
      guide('Opening chat…', 'Leave both tabs open while Low verifies the encrypted connection.', '03 / @id request');
    } else if (step === 'reconnect') {
      guide('Waiting for your friend…', 'Ask your friend to open your saved chat and click reconnect too. Leave both tabs open. This attempt lasts up to four minutes.', '03 / saved friend');
    } else if (step === 'relay') {
      guide('Relay chat', 'Choose one person to create a private code. The other person pastes it here. No reply or TURN account is needed for messages, photos or videos.', '01 / HTTPS relay');
    } else if (step === 'code') {
      guide('Send your friend the code', 'Ask your friend to open Relay chat and join with this code within four minutes. Keep this tab open.', '02 / waiting for friend');
    } else if (step === 'joining') {
      guide('Joining your friend…', 'Leave both tabs open while Low verifies the private code.', '02 / HTTPS relay');
    } else if (step === 'host') {
      guide('Send your invite', 'Send the invite as text or a file. Share the private key separately. Paste your friend’s reply below to connect.', '02 / host');
      $('submit').textContent = 'connect ↵';
    } else if (step === 'join') {
      guide('Join your friend', 'Enter the private key and the invite from your friend. You’ll get a reply to send back.', '02 / guest');
      $('submit').textContent = 'create reply ↵';
    } else if (step === 'reply') {
      guide('Send your reply now', 'Your friend needs this reply to finish connecting. Send the text or the .low file and keep this tab open.', '03 / waiting for host');
    } else if (step === 'unlock') {
      guide('Unlock chat', 'Both people enter the private key printed in the host’s terminal. Keep this key off the relay.', '01 / ' + mode);
      $('submit').textContent = 'unlock ↵';
    } else if (step === 'gather') {
      guide('Finding a route…', 'Looking for available network paths. This can take up to 12 seconds.', '02 / WebRTC');
    } else if (step === 'connecting') {
      guide('Connecting…', 'Keep both tabs open while Low checks the route.', '03 / WebRTC');
    } else if (step === 'failed') {
      guide('Couldn’t connect directly', 'Both people can choose Relay chat below. For another direct attempt, start over and exchange a new reply promptly.', '03 / direct connection failed');
    }
  }

  function clearPair() {
    for (const id of ['input','output','key','openFile','joinCode']) $(id).value = '';
    $('route').textContent = '';
  }

  function showRoute(media) {
    const { relay, publicRoute } = media.routes;
    $('route').textContent = relay ? 'TURN route available.'
      : publicRoute ? 'Public address found. A direct route still depends on both networks.'
      : 'No public IPv4 route found by STUN. If this fails, check your STUN address or configure TURN.';
  }

  function showChat() {
    clearPair();
    $('setup').hidden = true;
    $('chat').hidden = false;
    showSettings(false);
    if (link instanceof T.Direct) {
      $('network').disabled = true;
      $('turnPass').value = '';
      $('turnUser').value = '';
    }
    $('msg').focus();
  }

  function status(ready, description) {
    online = ready;
    $('status').textContent = (ready ? '● ' : '○ ') + description;
    $('status').dataset.online = String(ready);
    for (const id of ['voice','video','send','msg']) $(id).disabled = !ready;
    $('attach').disabled = !ready || sendingFile;
  }

  async function send(type, data) {
    if (!link || !connected || (!online && type !== 'signal')) throw Error('Wait for your friend to connect.');
    const current = link;
    if (current instanceof T.WebRelay) {
      await current.sendMessage(type, data);
    } else {
      const packet = await session.pack(type, data);
      if (link !== current) throw Error('Session changed. Try again.');
      await current.send(packet);
    }
    if (type !== 'signal' && mode === 'internet' && link === current) {
      await home.display(session.role, true, type, data);
    }
  }
  const signal = value => send('signal', enc.encode(JSON.stringify(value)));
  const calls = LowCalls({
    $, signal, media: () => link?.media, getRelay: () => link instanceof T.WebRelay ? link : null,
    config, note, report
  });
  const home = LowHome({
    $, note, report, signal, enter, showSettings, signOut,
    busy: calls.busy,
    resume: (chat, entries) => beginRelay(chat.role === 'host', chat, entries),
    pair: ({ host, saved, code, peer }, entries) =>
      beginRelay(saved ? saved.role === 'host' : host, saved, entries, code, peer)
  });

  function routeHint() {
    if ($('callRoute').value === 'relay') note('Encrypted relay calls via ppng.io · skips WebRTC · extra delay and fewer video frames');
    else if ($('callRoute').value === 'webrtc') note('WebRTC only · calls may require TURN. HTTPS fallback is off.');
    else note('Auto tries WebRTC first. Choose Relay to skip direct calls and avoid sharing your IP with your friend.');
  }
  $('callRoute').onchange = routeHint;

  function accepted() {
    clearTimeout(connectTimer);
    status(true, 'connected');
    if ($('chat').hidden) showChat();
    home.connected(session.role);
    calls.refresh();
    if (link instanceof T.WebRelay) routeHint();
    else note('Encrypted session ready');
  }

  function connection(up) {
    connected = up;
    clearInterval(presenceTimer);
    probe = null;
    if (!up) {
      home.offline();
      calls.finish(false);
      status(false, 'waiting for friend');
      return;
    }
    if (mode === 'internet') {
      accepted();
      return;
    }
    status(false, 'checking private key');
    lastAck = 0;
    async function check() {
      if (online && Date.now() - lastAck > 90000) {
        calls.finish(false);
        status(false, 'waiting for browser');
      }
      if (!probe) probe = crypto.randomUUID();
      if (!tabId) tabId = crypto.randomUUID();
      await signal({ action: 'probe', id: probe, tab: tabId });
    }
    check().catch(report);
    presenceTimer = setInterval(() => check().catch(report), 12000);
  }

  async function receive(kind, packet, mine, scope, cursor) {
    const active = session;
    if (!active) return;
    const message = await active.unpack(kind, packet, mine, scope);
    if (!message || session !== active) return;
    const { type, data } = message;
    if (type !== 'signal') {
      await home.display(active.role, mine, type, data, cursor);
      return;
    }
    const s = JSON.parse(dec.decode(data));
    if (await home.control(s, active.role)) return;
    if (mode !== 'internet' && s.action === 'probe' && connected) {
      await signal({ action: 'ack', id: s.id });
      if (typeof s.tab === 'string' && s.tab !== remoteTab) {
        remoteTab = s.tab;
        if (online) home.announce();
      }
    } else if (mode !== 'internet' && s.action === 'ack' && probe && s.id === probe) {
      lastAck = Date.now();
      probe = null;
      if (!online) accepted();
    } else if (online) {
      if (s.action === 'offer') home.showCall();
      await calls.handle(s);
    }
  }

  function failed(error) {
    clearTimeout(connectTimer);
    connection(false);
    if ($('chat').hidden && !home.inSession()) {
      clearPair();
      home.leave();
      stage(['reconnect','requested'].includes(step) ? 'pick' : link instanceof T.WebRelay ? 'relay' : 'failed');
    }
    status(false, 'disconnected');
    report(error);
  }

  function createDirect() {
    const current = new T.Direct(config(), {
      receive, error: report,
      failed: err => { if (link === current) failed(err); },
      status: ready => { if (link === current) connection(ready); }
    });
    link = current;
    return current;
  }

  function restart() {
    clearTimeout(connectTimer);
    connection(false);
    link?.close();
    link = null;
    session = null;
    home.leave();
    clearPair();
    stage('pick');
    status(false, 'standby');
    note('Ready to pair');
  }
  $('reset').onclick = restart;
  $('webRelay').onclick = () => {
    restart();
    stage('relay');
    note('Choose create or join. Keep the code private.');
  };

  async function beginRelay(host, saved, entries, offered, peer) {
    if (step !== (saved || peer ? 'pick' : 'relay')) return;
    const code = saved ? null : offered || (host ? T.relayCode() : $('joinCode').value);
    $('joinCode').value = '';
    if (saved || peer) home.begin(host ? 'host' : 'guest', saved, entries, peer);
    else if (host) $('key').value = code;
    stage(peer ? 'requested' : saved ? 'reconnect' : host ? 'code' : 'joining');
    status(false, 'pairing');
    note(peer ? 'Opening chat with ' + peer : saved ? 'Reconnecting through ppng.io…' : host ? 'Waiting for your friend…' : 'Verifying code…');
    const current = new T.WebRelay(host ? 'host' : 'guest', {
      ready: confirmed => {
        if (link !== current) return;
        session = confirmed;
        $('mode').textContent = 'HTTPS relay';
        connection(true);
      },
      receive: (...args) => { if (link === current) return receive(...args); },
      failed: err => { if (link === current) failed(err); }
    });
    link = current;
    try {
      if (saved) await current.resume(saved.secret);
      else await current.start(code);
    } catch (e) {
      current.fail(saved && e.message.includes('timed out')
        ? Error('Reconnect timed out. Both people should choose reconnect again.') : e);
    }
  }
  $('makeCode').onclick = attempt(() => beginRelay(true));
  $('relayForm').onsubmit = attempt(event => {
    event.preventDefault();
    return beginRelay(false);
  });
  $('join').onclick = () => { stage('join'); $('key').focus(); };

  $('create').onclick = attempt(async () => {
    note('Preparing invite…');
    stage('gather');
    let current;
    try {
      $('key').value = T.generateKey();
      const key = await T.importKey($('key').value);
      if (step !== 'gather') return;
      session = new T.Session('host', key);
      inviteId = crypto.randomUUID();
      current = createDirect();
      const offer = await current.media.local();
      const invite = await T.encodeInvite(key, inviteId, offer);
      if (link !== current || current.closed) return;
      $('output').value = invite;
      stage('host');
      showRoute(current.media);
      note('Waiting for your friend’s reply');
    } catch (err) {
      if (!current || link === current) {
        restart();
        report(err);
      }
    }
  });

  async function makeReply(key) {
    const { id, description } = await T.decodeInvite(key, $('input').value, 'invite');
    if (step !== 'join') return;
    const current = createDirect();
    session = new T.Session('guest', key);
    stage('gather');
    note('Preparing reply…');
    try {
      const answer = await current.media.local(description);
      const reply = await T.encodeInvite(key, id, answer);
      if (link !== current || current.closed) return;
      clearPair();
      $('output').value = reply;
      stage('reply');
      showRoute(current.media);
      note('Waiting for your friend to apply the reply');
    } catch (e) {
      if (link === current) {
        current.close();
        link = null;
        stage('join');
        report(e);
      }
    }
  }

  $('pair').onsubmit = attempt(async event => {
    event.preventDefault();
    if ($('submit').disabled || $('submit').hidden) return;
    $('submit').disabled = true;
    try {
      if (step === 'host') {
        const current = link;
        const { description } = await T.decodeInvite(session.key, $('input').value, 'reply', inviteId);
        if (link !== current || current.closed) return;
        await current.media.setAnswer(description);
        if (online || link !== current || current.closed) return;
        stage('connecting');
        note('Checking WebRTC connection…');
        connectTimer = setTimeout(() => {
          if (!online && link === current) current.fail(Error('No route after 45 seconds. Try Relay chat on both devices.'));
        }, 45000);
      } else if (step === 'join') {
        await makeReply(await T.importKey($('key').value));
      } else if (step === 'unlock') {
        const key = await T.importKey($('key').value);
        session = new T.Session(mode.endsWith('-host') ? 'host' : 'guest', key);
        await home.tcp(session.role, $('key').value);
        home.landing(false, false);
        link = new T.Tcp({ receive, status: connection, error: report });
        showChat();
        status(false, 'waiting for friend');
        note('Waiting for your friend to unlock Low…');
        link.poll().catch(report);
      }
    } finally { $('submit').disabled = false; }
  });

  $('reveal').onclick = () => {
    const hidden = $('key').type === 'password';
    $('key').type = hidden ? 'text' : 'password';
    $('reveal').textContent = hidden ? 'hide' : 'show';
  };

  async function copy(field, success) {
    try {
      await navigator.clipboard.writeText($(field).value);
      note(success);
    } catch {
      if (field === 'key' && $('key').type === 'password') $('reveal').click();
      $(field).select();
      note('Press Ctrl+C to copy the selection.');
    }
  }

  $('copyKey').onclick = () => copy('key', (step === 'code' ? 'Code' : 'Key') +
    ' copied. Share privately and clear your clipboard afterward.');
  $('copy').onclick = () => copy('output', step === 'host' ? 'Invite copied' : 'Reply copied');
  $('save').onclick = () => {
    const url = URL.createObjectURL(new Blob([$('output').value], { type: 'text/plain' }));
    const anchor = document.createElement('a');
    anchor.download = step === 'host' ? 'invite.low' : 'reply.low';
    anchor.href = url;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  };
  $('load').onclick = () => $('openFile').click();
  $('openFile').onchange = attempt(async () => {
    const file = $('openFile').files[0];
    $('openFile').value = '';
    if (!file) return;
    if (file.size > T.MAX_INVITE) throw Error('This file is too large to be a Low invite.');
    $('input').value = await file.text();
    note('File loaded');
  });

  $('compose').onsubmit = attempt(async event => {
    event.preventDefault();
    const text = $('msg').value;
    if (!text.trim() || $('send').disabled) return;
    $('send').disabled = true;
    try {
      await send('text', enc.encode(text));
      if ($('msg').value === text) $('msg').value = '';
    } finally { $('send').disabled = !online; }
  });
  $('attach').onclick = () => $('file').click();
  $('file').onchange = attempt(async () => {
    const f = $('file').files[0];
    $('file').value = '';
    if (!f) return;
    if (!T.types.slice(1, -1).includes(f.type) || !f.size || f.size > T.MAX_MEDIA) {
      throw Error('Choose a PNG, JPEG, GIF, WebP, MP4, WebM or Ogg video up to 32 MiB.');
    }
    sendingFile = $('attach').disabled = true;
    note('Sending media…');
    try {
      await send(f.type, new Uint8Array(await f.arrayBuffer()));
      note('Media sent');
    } finally {
      sendingFile = false;
      $('attach').disabled = !online;
    }
  });

  function close() {
    home.stop();
    clearInterval(presenceTimer);
    clearTimeout(connectTimer);
    calls.finish(false);
    link?.close();
    link = session = remoteTab = tabId = null;
    connected = online = false;
    home.offline();
    clearPair();
    $('turnUser').value = $('turnPass').value = '';
  }
  async function signOut(erase) {
    close();
    $('signOut').disabled = $('deleteAccount').disabled = true;
    try {
      await home.finish(erase);
      location.reload();
    } finally { $('signOut').disabled = $('deleteAccount').disabled = false; }
  }
  $('lock').onclick = attempt(async () => {
    if (mode !== 'internet') return signOut(false);
    close();
    status(false, 'disconnecting');
    $('chat').hidden = true;
    await home.refresh();
    $('network').disabled = false;
    enter();
  });
  window.addEventListener('beforeunload', event => {
    if (home.pending()) { event.preventDefault(); event.returnValue = true; }
  });
  window.addEventListener('pagehide', close);
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });

  function enter() {
    $('mode').textContent = mode.replace('-', ' / ');
    $('network').hidden = mode.startsWith('lan-');
    $('lock').textContent = mode === 'internet' ? 'disconnect' : 'lock';
    status(false, 'standby');
    note('Ready to pair');
    stage(mode === 'internet' ? 'pick' : 'unlock');
  }

  async function initialize() {
    mode = await T.getMode();
    if (!['internet','relay-host','relay-guest','lan-host','lan-guest'].includes(mode)) {
      throw Error('Invalid local service. Restart Low.');
    }
    if (!window.crypto?.subtle || !crypto.randomUUID) {
      throw Error('Use an up-to-date browser and open the loopback address in the Low terminal.');
    }
    $('mode').textContent = 'local account';
    status(false, 'signed out');
    await home.init();
  }
  initialize().catch(report);
})();
