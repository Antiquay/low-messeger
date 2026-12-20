'use strict';

function LowCalls({ $, signal, media, getRelay, config, report, note }) {
  const T = LowTransport;
  let call = null;
  const reasons = {
    busy: 'Your friend is already in a call.',
    declined: 'Call declined.',
    unanswered: 'No answer. Try calling again.',
    devices: 'Your friend could not open their microphone or camera.',
    route: 'WebRTC could not connect. In Relay chat, both refresh Low and choose Relay for calls. For WebRTC only, check TURN in Settings.',
    unsupported: 'Relay calls need Low 0.6 or newer on both sides. Refresh both tabs and check the call route.',
    interrupted: 'The relay call was interrupted. Chat is still available. Try calling again.'
  };

  function controls() {
    const active = call?.phase === 'active';
    $('callRoute').hidden = !!call || !getRelay();
    if (getRelay()) $('network').disabled = !!call;
    $('callRoute').disabled = !!$('relayOnly').checked;
    if ($('relayOnly').checked) $('callRoute').value = 'webrtc';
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

  function preview(c, track) {
    c.pipe?.resetVideo();
    $('local').hidden = !track;
    $('local').srcObject = track ? new MediaStream([track]) : null;
    if (track) $('local').play().catch(() => {});
  }

  function showRemote(c) {
    if (call !== c || c.phase !== 'active') return;
    if (c.pipe) {
      if (!c.video && !c.peerSharing) c.pipe.hideVideo();
      return;
    }
    const { audio, video } = c.link.remote;
    if (audio && c.playing !== audio) {
      c.playing = audio;
      $('sound').srcObject = new MediaStream([audio]);
      $('sound').play().catch(() => {
        if (call !== c || c.pipe) return;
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

  function releaseRTC(c) {
    const link = c.link;
    c.link = null;
    if (link) {
      link.ontrack = () => {};
      if (c.shared) {
        // Only detach senders. Direct chat still owns this connection.
        for (const kind of ['audio','video']) {
          try { link.replace(kind, null).catch(() => {}); } catch { /* already closed */ }
        }
      } else {
        link.pc.onconnectionstatechange = link.pc.oniceconnectionstatechange = null;
        link.close();
      }
    }
    for (const id of ['remote','sound']) {
      $(id).srcObject = null;
      $(id).hidden = true;
    }
  }

  function finish(notify = true, reason) {
    const c = call;
    if (!c) return;
    call = null;
    clearTimeout(c.timer);
    if (notify) signal({ id: c.id, action: 'end', reason }).catch(report);
    c.screen?.stop();
    c.stream?.getTracks().forEach(t => t.stop());
    c.pipe?.close();
    c.ctx?.close().catch(() => {});
    releaseRTC(c);
    preview(c, null);
    $('state').textContent = '';
    controls();
    if (Object.hasOwn(reasons, reason)) note(reasons[reason], !['declined','busy','unanswered'].includes(reason));
    else note('Call ended.');
  }

  function timeout(c, ms, expire) {
    clearTimeout(c.timer);
    c.timer = setTimeout(() => { if (call === c) expire(); }, ms);
  }

  function reconnect(c, epoch, announce) {
    if (call !== c || !c.pipe || epoch !== c.pipe.epoch + 1) return;
    const now = Date.now();
    c.retries = (c.retries || []).filter(t => now - t < 30000);
    if (c.retries.length >= 2) return finish(true, 'interrupted');
    c.retries.push(now);
    $('state').textContent = 'reconnecting via relay…';
    timeout(c, 14000, () => finish(true, 'interrupted'));
    if (announce) signal({ id: c.id, action: 'relay-retry', epoch }).catch(report);
    c.pipe.restart();
  }

  function useRelay(c, announce = false) {
    if (call !== c || c.pipe) return;
    if (!c.nonce || !c.ctx || !getRelay()) return finish(true, 'route');
    if (announce) signal({ id: c.id, action: 'relay-media' }).catch(report);
    releaseRTC(c);
    c.phase = 'active';
    $('state').textContent = 'connecting via relay…';
    timeout(c, 20000, () => finish(true, 'interrupted'));
    const failed = () => { if (call === c) finish(true, 'interrupted'); };
    try {
      c.pipe = new LowRelayMedia({
        $, relay: getRelay(), id: c.id, nonce: c.nonce, ctx: c.ctx, mic: c.mic,
        sharing: () => !!c.screen, canSee: () => !!(c.video || c.peerSharing),
        interrupted: epoch => reconnect(c, epoch, true),
        failed, connected: () => {
          if (call !== c) return;
          clearTimeout(c.timer);
          $('state').textContent = 'connected · relay';
          note('Encrypted relay call · extra delay and fewer video frames');
        }
      });
      controls();
      c.pipe.start().catch(failed);
    } catch { failed(); }
  }

  function routeLost(c) {
    if (call !== c || c.pipe) return;
    if (c.nonce) useRelay(c, true);
    else finish(true, 'route');
  }

  function watch(c) {
    c.link.ontrack = () => showRemote(c);
    if (c.shared) return;
    const pc = c.link.pc;
    const update = () => {
      if (call !== c || c.link?.pc !== pc || c.phase !== 'active') return;
      const state = pc.connectionState;
      if (state === 'failed' || state === 'closed' || pc.iceConnectionState === 'failed') {
        routeLost(c);
      } else if (state === 'connected') {
        clearTimeout(c.timer);
        $('state').textContent = 'connected';
      } else if (state === 'disconnected') {
        $('state').textContent = 'reconnecting…';
        timeout(c, 6000, () => routeLost(c));
      }
    };
    pc.onconnectionstatechange = pc.oniceconnectionstatechange = update;
  }

  async function activate(c, description) {
    if (call !== c || c.pipe) return;
    c.phase = 'attaching';
    const link = c.link;
    $('state').textContent = 'connecting…';
    timeout(c, c.nonce ? 8000 : 45000, () => routeLost(c));
    try {
      if (!c.incoming && !c.shared) await link.setAnswer(description);
      if (call !== c || c.link !== link) return;
      await Promise.all([link.replace('audio', c.mic), link.replace('video', c.camera)]);
      if (call !== c || c.link !== link) return;
      c.phase = 'active';
      if (link.pc.connectionState === 'connected') {
        clearTimeout(c.timer);
        $('state').textContent = 'connected';
      } else if (!c.shared) link.pc.onconnectionstatechange();
      controls();
      showRemote(c);
    } catch {
      if (call === c && c.link === link) routeLost(c);
    }
  }

  async function start(c) {
    call = c;
    c.phase = 'devices';
    const relay = getRelay();
    const route = $('relayOnly').checked ? 'webrtc' : $('callRoute').value;
    const willing = relay && route !== 'webrtc' && (!c.incoming || c.canRelay);
    const preferRelay = relay && (route === 'relay' || c.viaRelay);
    controls();
    $('state').textContent = 'requesting devices…';
    timeout(c, 90000, () => finish(true, 'unanswered'));
    try {
      if (willing) c.ctx = LowRelayMedia.prepare();
      if (preferRelay && !c.ctx) return finish(true, 'unsupported');
      if (!navigator.mediaDevices?.getUserMedia) throw Error('Microphone access requires a local, secure browser tab.');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: c.video });
      if (call !== c) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      c.stream = stream;
      c.mic = stream.getAudioTracks()[0];
      c.camera = stream.getVideoTracks()[0] || null;
      if (!c.mic || (c.video && !c.camera)) throw Error('Check microphone and camera permissions, then call again.');
      c.mic.onended = () => {
        if (call !== c) return;
        finish(true, 'devices');
        note('Microphone disconnected. Check the device and call again.', true);
      };
      preview(c, c.camera);
      const existing = media();
      c.shared = !!existing;
      let description;
      let viaRelay = !!preferRelay;
      if (!viaRelay) {
        $('state').textContent = 'finding route…';
        const settings = c.shared ? null : config();
        try {
          c.link = existing || new T.MediaLink(settings);
          watch(c);
          if (!c.shared) description = await c.link.local(c.offer, c.ctx ? 4000 : undefined);
        } catch (e) {
          if (call !== c) return;
          if (!c.ctx) throw e;
          releaseRTC(c);
          viaRelay = true;
        }
      }
      if (call !== c) return;
      if (c.incoming) {
        // A fresh answer nonce scopes the media paths to this accepted call.
        if (c.ctx) c.nonce = crypto.randomUUID();
        c.phase = 'answering';
        await signal({ id: c.id, action: 'answer', description, viaRelay, relayNonce: c.nonce });
        if (viaRelay || c.switchRequested) useRelay(c);
        else await activate(c);
      } else {
        c.viaRelay = viaRelay;
        c.phase = 'ringing';
        $('state').textContent = viaRelay ? 'calling via relay…' : 'calling…';
        timeout(c, 90000, () => finish(true, 'unanswered'));
        await signal({ id: c.id, action: 'offer', video: c.video, description, viaRelay, relayMedia: c.ctx ? 1 : 0 });
      }
    } catch (e) {
      if (call !== c) return;
      finish(true, c.stream ? 'route' : 'devices');
      if (e.name === 'NotAllowedError') note('Allow the microphone' + (c.video ? ' and camera' : '') + ' in your browser, then call again.', true);
      else report(e);
    }
  }

  function handle(message) {
    const { action, id, description } = message;
    if (typeof id !== 'string' || !T.isNonce(id)) return;
    if (action === 'offer') {
      const viaRelay = message.viaRelay === true;
      const canRelay = !!getRelay() && message.relayMedia === 1;
      const unsupported = viaRelay && (!canRelay || $('relayOnly').checked || $('callRoute').value === 'webrtc');
      if (call || unsupported || (!viaRelay && !media() && description?.type !== 'offer')) {
        // Don't await a reply inside a relay read. Both callers may be busy.
        signal({ id, action: 'end', reason: call ? 'busy' : 'unsupported' }).catch(report);
        return;
      }
      call = { id, video: message.video === true, offer: description, phase: 'incoming',
        incoming: true, viaRelay, canRelay };
      $('state').textContent = 'Incoming ' + (call.video ? 'video' : 'voice') + ' call' + (viaRelay ? ' · relay' : '');
      timeout(call, 90000, () => finish(true, 'unanswered'));
      controls();
      return;
    }
    const c = call;
    if (!c || c.id !== id) return;
    if (action === 'end') {
      const legacy = c.phase === 'ringing' && c.viaRelay ? 'unsupported' : undefined;
      finish(false, typeof message.reason === 'string' ? message.reason : legacy);
    } else if (action === 'answer' && c.phase === 'ringing') {
      if (c.ctx && typeof message.relayNonce === 'string' && T.isNonce(message.relayNonce)) c.nonce = message.relayNonce;
      if (message.viaRelay === true && c.nonce) useRelay(c);
      else if (c.viaRelay || message.viaRelay) finish(true, 'unsupported');
      else activate(c, description);
    } else if (action === 'relay-media' && c.nonce && !c.pipe) {
      if (c.phase === 'answering') c.switchRequested = true;
      else if (['attaching','active'].includes(c.phase)) useRelay(c);
    } else if (action === 'relay-retry') {
      reconnect(c, message.epoch, false);
    } else if (action === 'screen' && ['answering','attaching','active'].includes(c.phase)) {
      c.peerSharing = message.sharing === true;
      showRemote(c);
    }
  }

  async function changeVideo(c, track) {
    const link = c.link;
    if (link) {
      try { await link.replace('video', track); }
      catch (e) { if (!c.pipe) throw e; }
    }
    if (call === c) preview(c, track);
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
        await changeVideo(c, c.camera);
      } else {
        if (!navigator.mediaDevices?.getDisplayMedia) throw Error('Screen sharing is unavailable in this browser.');
        const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
        const track = stream.getVideoTracks()[0];
        if (call !== c) {
          track.stop();
          return;
        }
        try { await changeVideo(c, track); }
        catch (e) { track.stop(); throw e; }
        if (call !== c) {
          track.stop();
          return;
        }
        c.screen = track;
        if (c.camera) c.camera.enabled = false;
        track.onended = () => { if (c.screen === track) switchScreen(c); };
      }
      if (call === c) await signal({ id: c.id, action: 'screen', sharing: !!c.screen });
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
  $('end').onclick = () => finish(true, call?.phase === 'incoming' ? 'declined' : undefined);
  $('mute').onclick = () => {
    if (!call?.mic) return;
    call.mic.enabled = !call.mic.enabled;
    call.pipe?.input.clear();
    controls();
  };
  $('share').onclick = () => { if (call) switchScreen(call); };
  controls();
  return { handle, finish, busy: () => !!call, refresh: controls };
}
