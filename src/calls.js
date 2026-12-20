'use strict';

function LowCalls({ $, signal, media, config, report, note }) {
  let call = null;

  function controls() {
    const active = call?.phase === 'active';
    $('voice').hidden = $('video').hidden = !!call;
    $('accept').hidden = call?.phase !== 'incoming';
    $('end').hidden = !call;
    $('end').textContent = call?.phase === 'incoming' ? 'decline' : 'end';
    $('share').hidden = $('mute').hidden = !active;
    $('share').disabled = !!call?.switching;
    $('share').textContent = call?.screen ? 'stop sharing' : '/share';
    $('mute').textContent = call?.mic?.enabled === false ? 'unmute' : 'mute';
    $('stage').hidden = !call;
  }

  function preview(track) {
    $('local').hidden = !track;
    $('local').srcObject = track ? new MediaStream([track]) : null;
  }

  function showRemote(c) {
    if (call !== c || c.phase !== 'active') return;
    const { audio, video } = c.link.remote;
    if (audio && c.playing !== audio) {
      c.playing = audio;
      $('sound').srcObject = new MediaStream([audio]);
      $('sound').play().catch(() => {
        if (call !== c) return;
        $('sound').hidden = false;
        note('Press play to hear your friend.');
      });
    }
    const show = video && (c.video || c.peerSharing);
    $('remote').hidden = !show;
    if (show && c.watching !== video) {
      c.watching = video;
      $('remote').srcObject = new MediaStream([video]);
    }
  }

  function finish(notify = true) {
    const c = call;
    call = null;
    if (c) {
      clearTimeout(c.timer);
      if (notify) signal({ id: c.id, action: 'end' }).catch(report);
      c.screen?.stop();
      c.stream?.getTracks().forEach(t => t.stop());
      if (c.link) {
        c.link.ontrack = () => {};
        if (c.shared) {
          // Keep the negotiated data connection for chat and later calls.
          for (const kind of ['audio','video']) {
            try { c.link.replace(kind, null).catch(() => {}); } catch { /* already closed */ }
          }
        } else {
          c.link.close();
        }
      }
    }
    for (const id of ['local','remote','sound']) {
      $(id).srcObject = null;
      $(id).hidden = true;
    }
    $('state').textContent = '';
    controls();
  }

  function timeout(c, ms) {
    clearTimeout(c.timer);
    c.timer = setTimeout(() => {
      if (call === c) {
        finish();
        note('Call timed out. If the network blocks calls, configure TURN in Settings.');
      }
    }, ms);
  }

  function watch(c) {
    c.link.ontrack = () => showRemote(c);
    // Internet mode already monitors this connection for chat.
    if (!c.shared) c.link.pc.onconnectionstatechange = () => {
      if (call !== c) return;
      const state = c.link.pc.connectionState;
      if (state === 'failed' || state === 'closed') {
        finish();
        note('Call lost. Check your network or try a TURN server.');
      } else if (c.phase === 'active') {
        $('state').textContent = state;
        if (state === 'connected') clearTimeout(c.timer);
      }
    };
  }

  async function activate(c) {
    if (call !== c) return;
    c.phase = 'attaching';
    await Promise.all([
      c.link.replace('audio', c.mic),
      c.link.replace('video', c.camera)
    ]);
    if (call !== c) return;
    c.phase = 'active';
    const connected = c.link.pc.connectionState === 'connected';
    $('state').textContent = connected ? 'connected' : 'connecting…';
    if (connected) clearTimeout(c.timer);
    else timeout(c, 45000);
    controls();
    showRemote(c);
  }

  async function start(c) {
    call = c;
    c.phase = 'devices';
    controls();
    $('state').textContent = 'requesting devices…';
    timeout(c, 90000);
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw Error('Microphone access requires a local, secure browser tab.');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: c.video });
      if (call !== c) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      c.stream = stream;
      c.mic = stream.getAudioTracks()[0];
      c.camera = stream.getVideoTracks()[0] || null;
      preview(c.camera);
      const existing = media();
      c.shared = !!existing;
      c.link = existing || new LowTransport.MediaLink(config());
      watch(c);
      $('state').textContent = 'finding route…';
      const description = c.shared ? undefined : await c.link.local(c.offer);
      if (call !== c) return;
      if (c.incoming) {
        await signal({ id: c.id, action: 'answer', description });
        await activate(c);
      } else {
        c.phase = 'ringing';
        $('state').textContent = 'calling…';
        timeout(c, 90000);
        await signal({ id: c.id, action: 'offer', video: c.video, description });
      }
    } catch (e) {
      if (call === c) {
        finish();
        report(e);
      }
    }
  }

  async function handle(message) {
    const { action, id, description } = message;
    if (typeof id !== 'string' || id.length !== 36) return;
    if (action === 'offer') {
      if (call || (!media() && description?.type !== 'offer')) {
        // Simultaneous callers must both resume receiving before the other
        // side's HTTPS rejection can finish sending.
        signal({ id, action: 'end' }).catch(report);
        return;
      }
      call = { id, video: message.video === true, offer: description, phase: 'incoming', incoming: true };
      $('state').textContent = 'Incoming ' + (call.video ? 'video' : 'voice') + ' call';
      timeout(call, 90000);
      controls();
      return;
    }
    const c = call;
    if (!c || c.id !== id) return;
    if (action === 'end') {
      finish(false);
    } else if (action === 'answer' && c.phase === 'ringing') {
      try {
        if (!c.shared) await c.link.setAnswer(description);
        await activate(c);
      } catch (e) {
        if (call === c) finish();
        report(e);
      }
    } else if (action === 'screen') {
      c.peerSharing = !!message.sharing;
      showRemote(c);
    }
  }

  async function switchScreen(c) {
    if (call !== c || c.phase !== 'active' || c.switching) return;
    c.switching = true;
    controls();
    try {
      if (c.screen) {
        c.screen.stop();
        c.screen = null;
        if (c.camera) c.camera.enabled = true;
        await c.link.replace('video', c.camera);
        if (call !== c) return;
        preview(c.camera);
      } else {
        if (!navigator.mediaDevices?.getDisplayMedia) throw Error('Screen sharing is unavailable in this browser.');
        const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
        const track = stream.getVideoTracks()[0];
        if (call !== c) {
          track.stop();
          return;
        }
        try { await c.link.replace('video', track); }
        catch (e) { track.stop(); throw e; }
        if (call !== c) {
          track.stop();
          return;
        }
        c.screen = track;
        if (c.camera) c.camera.enabled = false;
        track.onended = () => { if (c.screen === track) switchScreen(c); };
        preview(track);
      }
      await signal({ id: c.id, action: 'screen', sharing: !!c.screen });
    } catch (e) {
      if (call === c) {
        if (c.screen) finish();
        report(e);
      }
    } finally {
      if (call === c) {
        c.switching = false;
        controls();
        if (c.screen?.readyState === 'ended') switchScreen(c);
      }
    }
  }

  for (const id of ['voice','video']) {
    $(id).onclick = () => {
      if (!call) start({ id: crypto.randomUUID(), video: id === 'video' });
    };
  }
  $('accept').onclick = () => { if (call?.phase === 'incoming') start(call); };
  $('end').onclick = () => finish();
  $('mute').onclick = () => {
    if (!call?.mic) return;
    call.mic.enabled = !call.mic.enabled;
    controls();
  };
  $('share').onclick = () => { if (call) switchScreen(call); };
  controls();
  return { handle, finish, busy: () => !!call };
}
