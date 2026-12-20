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
  let probe, presenceTimer, lastAck;
  let logBytes = 0;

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
    const isLan = mode?.startsWith('lan-');
    const custom = $('stun').value.trim();
    const routes = $('relayOnly').checked ? 'Only your configured TURN relay will be used.'
      : (custom ? 'STUN (' + custom + ') sees your IP. ' : '') +
        'Your friend may see your IP. Use TURN only in Settings for a relayed route.';
    $('privacy').textContent = isLan ? 'LAN mode keeps discovery on your local network.'
      : mode === 'internet' ? routes : 'The Low relay handles encrypted chat and call setup. For calls, ' + routes;
  }
  for (const id of ['stun','relayOnly']) $(id).onchange = showPrivacy;

  function guide(title, text, label) {
    $('heading').textContent = title;
    $('guide').textContent = text;
    $('step').textContent = label;
  }

  function stage(next) {
    step = next;
    $('choices').hidden = step !== 'pick';
    $('reset').hidden = ['pick','unlock'].includes(step);
    $('secret').hidden = !['host','join','unlock'].includes(step);
    $('key').readOnly = step === 'host';
    $('keyHint').hidden = step === 'unlock';
    $('copyKey').hidden = step !== 'host';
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
      guide('Connect with a friend', 'You can be on different networks. One person creates the invite. The other sends a reply. Keep both tabs open.', '01 / Internet');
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
      guide('Couldn’t connect', 'Start over with a fresh invite. If either network blocks direct traffic, add TURN credentials in Settings first.', '03 / no route');
    }
  }

  function clearPair() {
    for (const id of ['input','output','key','openFile']) $(id).value = '';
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
    if (mode === 'internet') {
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
    const packet = await session.pack(type, data);
    if (link !== current) throw Error('Session changed. Try again.');
    await current.send(packet);
    if (type !== 'signal' && mode === 'internet') display(true, type, data);
  }
  const signal = value => send('signal', enc.encode(JSON.stringify(value)));
  const calls = LowCalls({
    $, signal, media: () => link?.media, config, note, report
  });

  function accepted() {
    clearTimeout(connectTimer);
    status(true, 'connected');
    if ($('chat').hidden) showChat();
    note('Encrypted session ready');
  }

  function connection(up) {
    connected = up;
    clearInterval(presenceTimer);
    probe = null;
    if (!up) {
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
      await signal({ action: 'probe', id: probe });
    }
    check().catch(report);
    presenceTimer = setInterval(() => check().catch(report), 12000);
  }

  async function receive(kind, packet, mine) {
    const message = await session.unpack(kind, packet, mine);
    if (!message) return;
    const { type, data } = message;
    if (type !== 'signal') {
      display(mine, type, data);
      return;
    }
    const s = JSON.parse(dec.decode(data));
    if (mode !== 'internet' && s.action === 'probe' && connected) {
      await signal({ action: 'ack', id: s.id });
    } else if (mode !== 'internet' && s.action === 'ack' && probe && s.id === probe) {
      lastAck = Date.now();
      probe = null;
      if (!online) accepted();
    } else if (online) {
      await calls.handle(s);
    }
  }

  function failed(error) {
    clearTimeout(connectTimer);
    connection(false);
    if ($('chat').hidden) stage('failed');
    else status(false, 'disconnected');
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
    clearPair();
    stage('pick');
    status(false, 'standby');
    note('Ready to pair');
  }
  $('reset').onclick = restart;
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
          if (!online && link === current) current.fail(Error('No route after 45 seconds. Try TURN in Settings.'));
        }, 45000);
      } else if (step === 'join') {
        await makeReply(await T.importKey($('key').value));
      } else if (step === 'unlock') {
        const key = await T.importKey($('key').value);
        session = new T.Session(mode.endsWith('-host') ? 'host' : 'guest', key);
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

  $('copyKey').onclick = () => copy('key', 'Key copied. Share privately and clear your clipboard afterward.');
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

  function display(mine, type, data) {
    const log = $('log');
    const row = document.createElement('div');
    const author = document.createElement('b');
    author.textContent = mine ? 'you > ' : 'peer > ';
    row.append(author);
    if (type === 'text') {
      row.append(dec.decode(data));
    } else {
      const media = document.createElement(type.startsWith('image/') ? 'img' : 'video');
      media.controls = true;
      media.src = URL.createObjectURL(new Blob([data], { type }));
      media.onload = media.onloadedmetadata = () => { log.scrollTop = log.scrollHeight; };
      row.append(media);
    }
    logBytes += data.length;
    row.dataset.bytes = data.length;
    log.append(row);
    while (log.children.length > 100 || logBytes > 4 * T.MAX_MEDIA) {
      const old = log.firstChild;
      const media = old.querySelector('img,video');
      if (media) URL.revokeObjectURL(media.src);
      logBytes -= Number(old.dataset.bytes);
      old.remove();
    }
    log.scrollTop = log.scrollHeight;
  }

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
    clearInterval(presenceTimer);
    clearTimeout(connectTimer);
    calls.finish(false);
    link?.close();
    clearPair();
    $('turnUser').value = $('turnPass').value = '';
  }
  $('lock').onclick = () => {
    close();
    location.reload();
  };
  window.addEventListener('pagehide', close);
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });

  async function initialize() {
    mode = await T.getMode();
    if (!['internet','relay-host','relay-guest','lan-host','lan-guest'].includes(mode)) {
      throw Error('Invalid local service. Restart Low.');
    }
    if (!window.crypto?.subtle || !crypto.randomUUID) {
      throw Error('Use an up-to-date browser and open the loopback address in the Low terminal.');
    }
    $('mode').textContent = mode.replace('-', ' / ');
    $('download').hidden = mode !== 'internet' || window.location?.protocol !== 'http:';
    $('network').hidden = mode.startsWith('lan-');
    $('lock').textContent = mode === 'internet' ? 'disconnect' : 'lock';
    showPrivacy();
    status(false, 'standby');
    note('Ready to pair');
    stage(mode === 'internet' ? 'pick' : 'unlock');
  }
  initialize().catch(report);
})();
