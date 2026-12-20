'use strict';

function LowHome({ $, note, report, signal, enter, resume, pair, showSettings, signOut, busy }) {
  const T = LowTransport, S = LowStorage;
  const text = new TextDecoder();
  let db, vault, me, creating, thread, viewed;
  let friends = [], pages = [], older, pageRevision = 0;
  let writing = Promise.resolve(), pending = 0, saveError = '';
  let live = false, guest = false, atHome = false, internet = false;
  let remembered = false, selectedId, expectedId, leaving = false;
  const pane = value => { $('workspace').dataset.pane = value; };
  const guard = fn => async event => {
    try { await fn(event); } catch (e) { report(e); }
  };
  const inbox = LowInbox({
    $, note,
    state: () => ({ user: me, friends, enabled: !!vault && internet && atHome && !leaving }),
    show() {
      showSettings(false);
      $('setup').hidden = $('reader').hidden = true;
      $('deleteAccount').disabled = $('newChat').disabled = true;
      pane('detail');
    },
    hide() {
      $('reader').hidden = !viewed;
      $('setup').hidden = !!viewed;
      $('deleteAccount').disabled = $('newChat').disabled = !atHome;
      pane(viewed ? 'detail' : 'list');
    },
    async connect(result) {
      const entries = result.saved ? (await vault.read(result.saved).catch(() => ({ entries: [] }))).entries : [];
      if (!atHome || leaving) return;
      leaveReader();
      await pair(result, entries);
    }
  });

  $('allowRequests').onchange = guard(async () => {
    if (!vault || !internet) return;
    const enabled = $('allowRequests').checked;
    if (!enabled) inbox.stop();
    try { await vault.requests(enabled); me = vault.user; }
    finally { $('allowRequests').checked = !!me.requests; inbox.sync(); }
  });
  async function byName(value, search) {
    const id = S.handle(value);
    const matches = friends.filter(c => c.peer?.id === id && c.remembered && c.secret);
    if (matches.length > 1) {
      $('findFriend').value = id;
      showFriends();
      pane('list');
      throw Error('More than one pairing uses that @id. Choose the saved chat you trust.');
    }
    if (search && matches.length) return openReader(matches[0]);
    return inbox.send(id, matches[0]);
  }
  $('lookupForm').onsubmit = guard(event => {
    event.preventDefault();
    return byName($('recipient').value, false);
  });
  $('searchForm').onsubmit = guard(event => {
    event.preventDefault();
    const value = $('findFriend').value.trim();
    if (!value) return $('newChat').onclick();
    if (!value.startsWith('@') && $('friendList').children.length === 1) return $('friendList').firstChild.onclick();
    return byName(value, true);
  });
  $('pingFriend').onclick = guard(() => {
    if (viewed && !$('pingFriend').hidden) return inbox.send(viewed.peer.id, viewed);
  });

  function avatar(element, person) {
    element.replaceChildren();
    if (person?.photo) {
      const img = document.createElement('img');
      img.alt = '';
      img.src = person.photo;
      element.append(img);
    } else {
      element.textContent = Array.from(person?.name || '?')[0].toUpperCase();
    }
  }

  function identity(element, person, suffix = '') {
    const face = document.createElement('span');
    face.className = 'avatar';
    avatar(face, person);
    const label = document.createElement('span');
    const name = document.createElement('b');
    name.textContent = person?.name || 'Friend';
    const id = document.createElement('span');
    id.className = 'hint';
    id.textContent = (person?.id || 'private chat') + suffix;
    label.append(name, id);
    element.replaceChildren(face, label);
  }

  // Decode local raster files and share a small square JPEG. No filenames,
  // external URLs or original EXIF data go into the profile.
  function picture(prefix, submit) {
    const file = $(prefix + 'File');
    let photo = '', revision = 0;
    function set(value, name) {
      revision++;
      photo = value;
      avatar($(prefix + 'Preview'), { photo, name });
      $(prefix + 'Remove').hidden = !photo;
      $(submit).disabled = false;
    }
    $(prefix + 'Remove').onclick = () => set('', '?');
    $(prefix + 'Picture').onclick = () => file.click();
    file.onchange = guard(async () => {
      const input = file.files[0];
      file.value = '';
      if (!input) return;
      if (!['image/png','image/jpeg','image/webp'].includes(input.type) || input.size > 8 * 1024 * 1024) {
        throw Error('Choose a PNG, JPEG or WebP up to 8 MiB.');
      }
      const current = ++revision;
      $(submit).disabled = true;
      let image;
      try {
        image = await createImageBitmap(input);
        if (revision !== current) return;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 96;
        const side = Math.min(image.width, image.height);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#101a18';
        ctx.fillRect(0, 0, 96, 96);
        ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 96, 96);
        set(canvas.toDataURL('image/jpeg', 0.84));
      } catch {
        throw Error('Could not read the picture. Choose a different image.');
      } finally {
        image?.close();
        if (revision === current) $(submit).disabled = false;
      }
    });
    return { set, get: () => photo };
  }

  const registration = picture('auth', 'authSubmit');
  const editing = picture('edit', 'saveProfile');

  function auth(create) {
    creating = create;
    $('authTitle').textContent = create ? 'Create account' : 'Sign in';
    $('authHint').textContent = create
      ? 'This account lives in this browser. Your password encrypts saved chats and friends. Low cannot reset it.'
      : 'Use the same browser and address where you created your local account.';
    $('authSubmit').textContent = create ? 'create account ↵' : 'sign in ↵';
    $('authSwitch').textContent = create ? 'sign in instead' : 'create account';
    $('newProfile').hidden = $('idHint').hidden = $('confirmRow').hidden = !create;
    $('confirmPassword').required = create;
    $('password').autocomplete = create ? 'new-password' : 'current-password';
    $('password').placeholder = create ? 'at least 10 characters' : 'your local password';
    $('password').value = $('confirmPassword').value = '';
    $('authError').hidden = true;
    registration.set('', '?');
  }
  $('authSwitch').onclick = () => auth(!creating);

  function drawMe() {
    identity($('myProfile'), me);
    $('myProfile').hidden = $('editProfile').hidden = guest;
    $('signOut').hidden = false;
    $('signOut').textContent = guest ? 'exit guest' : 'sign out';
    $('editName').value = me.name;
    $('keepHistory').checked = me.history;
    $('editId').textContent = me.id;
    editing.set(me.photo, me.name);
    $('staySignedIn').checked = remembered;
    $('allowRequests').checked = !!me.requests;
    $('version').textContent = 'v0.6 · ' + (me.history ? 'local history' : 'history off');
  }

  async function loadFriends() {
    if (!vault) return;
    const result = await vault.list();
    friends = result.friends;
    if (result.unreadable) note('A damaged saved chat could not be opened.', true);
  }

  function signedIn() {
    $('account').hidden = true;
    $('workspace').hidden = false;
    $('username').value = $('nickname').value = '';
    registration.set('', '?');
    drawMe();
    showSettings(false);
    enter();
  }

  $('guest').onclick = () => {
    if (db) return;
    guest = true;
    me = { id: '@guest_' + crypto.randomUUID().slice(0, 6), name: 'Guest', photo: '', history: false };
    signedIn();
  };
  $('authForm').onsubmit = async event => {
    event.preventDefault();
    if (!db || $('authSubmit').disabled || me) return;
    $('authSubmit').disabled = $('authSwitch').disabled = true;
    $('authError').hidden = true;
    try {
      const password = $('password').value;
      if (creating && password !== $('confirmPassword').value) throw Error('Passwords do not match.');
      note(creating ? 'Creating local account…' : 'Opening saved chats…');
      vault = await S.account(db, $('username').value, password,
        creating ? { name: $('nickname').value, photo: registration.get() } : null);
      await loadFriends();
      me = vault.user;
      remembered = !!$('rememberMe').checked;
      if (remembered) {
        try { await vault.remember(true); }
        catch { remembered = false; }
      }
      signedIn();
      if (!remembered && $('rememberMe').checked) note('Signed in for this tab. The browser could not save your login.', true);
    } catch (e) {
      vault = null;
      me = null;
      $('authError').textContent = e.name === 'QuotaExceededError' ? 'Browser storage is full.' : e.message;
      $('authError').hidden = false;
      note('Could not open account.', true);
    } finally {
      $('password').value = $('confirmPassword').value = '';
      $('authSubmit').disabled = $('authSwitch').disabled = false;
    }
  };
  $('myProfile').onclick = () => {
    showSettings(true);
    $('editName').focus();
  };
  $('signOut').onclick = guard(() => signOut(false));
  $('deleteAccount').onclick = guard(async () => {
    if (!vault || !atHome || !window.confirm('Delete ' + me.id + ', all saved chats and all friend connections from this browser? This cannot be undone.')) return;
    await signOut(true);
  });

  async function init() {
    $('account').hidden = false;
    $('authForm').hidden = true;
    $('storageOff').hidden = true;
    try {
      db = await S.database();
      vault = await S.restore(db);
      if (vault) {
        await loadFriends();
        me = vault.user;
        remembered = true;
        signedIn();
        return;
      }
      auth(!(await db.list('account/', null, 1)).rows.length);
      $('authForm').hidden = false;
      note('Private account · stored on this device');
    } catch (error) {
      if (me) throw error;
      db?.close();
      db = null;
      $('authTitle').textContent = 'Storage unavailable';
      $('storageOff').hidden = false;
      note('Local accounts need browser storage.', true);
    }
  }

  function revoke(row) {
    const media = row.querySelector('img,video');
    if (media) URL.revokeObjectURL(media.src);
  }

  function empty(log) {
    for (const row of log.children) revoke(row);
    log.replaceChildren();
    log.dataset.bytes = 0;
  }

  function append(log, { mine, type, data, time }) {
    const row = document.createElement('div');
    const author = document.createElement('b');
    author.textContent = mine ? 'you > ' : 'peer > ';
    row.append(author);
    if (type === 'text') {
      row.append(text.decode(data));
    } else {
      const media = document.createElement(type.startsWith('image/') ? 'img' : 'video');
      media.controls = true;
      media.preload = 'metadata';
      media.src = URL.createObjectURL(new Blob([data], { type }));
      media.onload = media.onloadedmetadata = () => { log.scrollTop = log.scrollHeight; };
      row.append(media);
    }
    const stamp = document.createElement('time');
    const date = new Date(time);
    stamp.dateTime = date.toISOString();
    stamp.textContent = date.toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
    row.append(stamp);
    let bytes = Number(log.dataset.bytes || 0) + data.length;
    row.dataset.bytes = data.length;
    log.append(row);
    while (log.children.length > 100 || bytes > 4 * T.MAX_MEDIA) {
      const old = log.firstChild;
      revoke(old);
      bytes -= Number(old.dataset.bytes || 0);
      old.remove();
    }
    log.dataset.bytes = bytes;
    log.scrollTop = log.scrollHeight;
  }

  function showFriends() {
    const list = $('friendList');
    const scroll = list.scrollTop;
    list.replaceChildren();
    $('saved').hidden = false;
    const search = $('findFriend').value.trim().toLowerCase();
    const counts = new Map();
    for (const chat of friends) {
      const id = chat.peer?.id;
      counts.set(id, 1 + (counts.get(id) || 0));
    }
    for (const chat of friends) {
      const who = chat.peer;
      if (search && ![who?.name, who?.id].some(s => s?.toLowerCase().includes(search))) continue;
      const button = document.createElement('button');
      button.setAttribute('aria-current', String(chat.id === selectedId));
      const face = document.createElement('span');
      face.className = 'avatar';
      avatar(face, who);
      const name = document.createElement('b');
      name.textContent = who?.name || 'Private chat';
      const id = document.createElement('span');
      id.className = 'handle';
      id.textContent = (who?.id || 'private') + (counts.get(who?.id) > 1 ? ' · ' + chat.id.slice(0,6) : '');
      const preview = document.createElement('span');
      preview.className = 'preview';
      preview.textContent = chat.preview || (thread?.id === chat.id && live ? 'Connected' : 'Open conversation');
      const date = document.createElement('time');
      const when = new Date(chat.updated);
      date.dateTime = when.toISOString();
      date.textContent = when.toDateString() === new Date().toDateString()
        ? when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : when.toLocaleDateString([], { month: 'short', day: 'numeric' });
      button.append(face, name, id, preview, date);
      if (chat.unread) {
        const badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = chat.unread > 99 ? '99+' : String(chat.unread);
        button.append(badge);
      }
      button.onclick = guard(() => openReader(chat));
      list.append(button);
    }
    list.scrollTop = scroll;
    $('savedHint').hidden = !!list.children.length;
    $('savedHint').textContent = search
      ? 'No matching chat. Enter an @id and press → to send a request.'
      : 'Your conversations will appear here. Choose + new chat to get started.';
  }
  $('findFriend').oninput = showFriends;

  function landing(visible, canReconnect) {
    atHome = visible;
    internet = canReconnect;
    $('deleteAccount').disabled = !visible;
    $('newChat').disabled = !visible;
    $('backActive').hidden = true;
    $('inbox').hidden = !internet || guest;
    $('lookup').hidden = !visible || !internet || guest;
    $('setupBack').hidden = !visible;
    $('recipient').value = '';
    pane(visible && canReconnect ? 'list' : 'detail');
    if (visible) selectedId = null;
    showFriends();
    inbox.sync();
  }

  function showCurrent() {
    pageRevision++;
    empty($('historyLog'));
    viewed = null;
    $('reader').hidden = true;
    $('setup').hidden = true;
    $('chat').hidden = false;
    selectedId = thread.id;
    pane('detail');
    if (thread.unread) {
      thread.unread = 0;
      persist();
    }
    showFriends();
  }

  $('newChat').onclick = () => {
    if (!atHome || inbox.busy()) return;
    leaveReader();
    pane('detail');
    $('findFriend').value = '';
    showFriends();
    if (internet && !guest) $('recipient').focus();
  };
  $('setupBack').onclick = () => pane('list');
  $('backActive').onclick = () => { if (thread) showCurrent(); };
  $('chatBack').onclick = () => {
    if (busy()) { note('Finish the call first.'); return; }
    pane('list');
    selectedId = null;
    showFriends();
  };

  async function page() {
    const rev = ++pageRevision;
    const log = $('historyLog');
    $('older').disabled = $('newer').disabled = true;
    let result;
    try { result = await vault.read(viewed, pages.at(-1)); }
    catch {
      if (rev !== pageRevision) return;
      empty(log);
      log.textContent = 'Could not open this page of saved messages. You can still reconnect.';
      $('pageNumber').textContent = '';
      $('clearChat').disabled = false;
      $('newer').disabled = pages.length === 1;
      return;
    }
    if (rev !== pageRevision) return;
    empty(log);
    older = result.older;
    $('older').disabled = !older;
    $('newer').disabled = pages.length === 1;
    $('pageNumber').textContent = 'page ' + pages.length;
    $('clearChat').disabled = !result.entries.length;
    if (!result.entries.length) log.textContent = 'No saved messages.';
    for (const entry of result.entries) append(log, entry);
    log.scrollTop = log.scrollHeight;
  }
  $('older').onclick = guard(async () => { if (older) { pages.push(older); await page(); } });
  $('newer').onclick = guard(async () => { if (pages.length > 1) { pages.pop(); await page(); } });

  async function openReader(chat) {
    if (inbox.busy()) return;
    if (thread?.id === chat.id && !atHome) return showCurrent();
    if (!atHome && $('chat').hidden && !viewed) { note('Finish pairing or choose start over.'); return; }
    if (busy()) { note('Finish the call first.'); return; }
    viewed = chat;
    selectedId = chat.id;
    pane('detail');
    pages = [null];
    $('setup').hidden = true;
    $('chat').hidden = true;
    $('reader').hidden = false;
    $('readerBack').textContent = atHome ? '← chats' : '← live chat';
    identity($('readerPeer'), chat.peer, ' · ' + chat.id.slice(0, 6));
    $('reconnect').hidden = !atHome || !internet || !chat.secret || !chat.remembered;
    $('pingFriend').hidden = $('reconnect').hidden || !chat.peer?.id;
    $('readerHint').textContent = !atHome ? 'Viewing saved messages. Disconnect the live chat before starting another one.'
      : !internet
      ? 'Open Low in Internet mode at the same address for one-click reconnection.'
      : $('reconnect').hidden ? 'Pair with another signed-in user to enable reconnect.'
      : 'Message sends your friend a request. If requests are off, both choose reconnect. Both options use ppng.io.';
    if (chat.unread) {
      chat.unread = 0;
      vault.save(chat).catch(report);
    }
    showFriends();
    empty($('historyLog'));
    await page();
  }

  function leaveReader() {
    if (!atHome && thread) return showCurrent();
    pageRevision++;
    empty($('historyLog'));
    $('reader').hidden = true;
    $('setup').hidden = false;
    viewed = null;
    selectedId = null;
    pane('list');
    showFriends();
  }
  $('readerBack').onclick = leaveReader;
  $('reconnect').onclick = guard(async () => {
    if (!viewed || $('reconnect').hidden || $('reconnect').disabled) return;
    const chat = viewed;
    $('reconnect').disabled = true;
    try {
      const { entries } = await vault.read(chat).catch(() => ({ entries: [] }));
      if (viewed !== chat) return;
      leaveReader();
      await resume(chat, entries);
    } finally { $('reconnect').disabled = false; }
  });
  $('clearChat').onclick = guard(async () => {
    const chat = viewed;
    if (!chat || !window.confirm('Clear saved messages and media on this device? You can still reconnect.')) return;
    await vault.clear(chat);
    showFriends();
    if (viewed === chat) { pages = [null]; await page(); }
  });
  $('forgetFriend').onclick = guard(async () => {
    const chat = viewed;
    if (!chat || !window.confirm('Forget this friend and delete their saved messages here? You will need to pair again.')) return;
    await vault.forget(chat);
    friends = friends.filter(f => f.id !== chat.id);
    if (viewed === chat) leaveReader();
    showFriends();
  });

  function showSave() {
    $('saveState').dataset.error = String(!!saveError);
    $('saveState').textContent = saveError || (pending ? 'saving…' : !me?.history ? 'history off'
      : thread?.remembered ? 'saved · reconnect ready' : 'local history');
  }

  function persist(entry) {
    if (!vault || !thread) return Promise.resolve(false);
    const chat = { ...thread };
    const account = vault;
    const message = me.history ? entry : undefined;
    pending++;
    showSave();
    writing = writing.then(async () => {
      try {
        await account.save(chat, message);
        if (vault === account) {
          friends = [chat, ...friends.filter(f => f.id !== chat.id)].sort((a,b) => b.updated - a.updated);
          showFriends();
        }
        return true;
      } catch (e) {
        saveError = e.name === 'QuotaExceededError' ? 'storage full · some items not saved' : 'could not save locally';
        note('Chat is still open. Check available browser storage before leaving.', true);
        return false;
      } finally {
        pending--;
        showSave();
      }
    });
    return writing;
  }

  // Never look up or merge a thread by a self-asserted nickname or handle.
  // Resume only from a local saved pairing. A new invite makes a new thread.
  function begin(role, existing, entries = [], expected = null) {
    if (thread) return;
    thread = existing ? { ...existing } : {
      id: crypto.randomUUID(), role, peer: null, updated: Date.now(), remembered: false
    };
    expectedId = expected;
    if (vault && role === 'host' && !thread.secret) thread.secret = T.relayCode();
    identity($('peer'), thread.peer);
    empty($('log'));
    for (const entry of entries) append($('log'), entry);
    if (entries.length) {
      const divider = document.createElement('div');
      divider.textContent = 'current session';
      divider.className = 'divider';
      $('log').append(divider);
    }
    showSave();
  }

  async function tcp(role, key) {
    const id = await S.digest('Low/local/TCP/' + role + '/' + key.trim().toLowerCase());
    const existing = friends.find(chat => chat.tcp === id);
    begin(role, existing);
    thread.tcp = id;
  }

  function announce() {
    if (!thread || !live) return;
    const payload = { action: 'profile', version: 1, user: S.profile(me) };
    if (vault && thread.role === 'host') payload.contact = thread.secret;
    signal(payload).catch(report);
  }

  function connected(role) {
    begin(role);
    live = true;
    atHome = false;
    selectedId = thread.id;
    pane('detail');
    $('newChat').disabled = true;
    $('backActive').hidden = false;
    inbox.sync();
    showFriends();
    $('deleteAccount').disabled = true;
    // Keep outgoing profile delivery independent of incoming relay reads.
    announce();
  }

  async function control(message, role) {
    if (message.action !== 'profile' && message.action !== 'remembered') return false;
    begin(role);
    const chat = thread;
    if (message.action === 'remembered') {
      if (vault && role === 'host' && chat.secret && message.room === T.parseCode(chat.secret).room) {
        chat.remembered = true;
        await persist();
      }
      return true;
    }
    if (message.version !== 1) return true;
    const peer = S.profile(message.user);
    if (expectedId && expectedId !== peer.id) throw Error('The peer returned a different @id. Pair again with a trusted friend.');
    if (chat.peer && chat.peer.id !== peer.id) {
      note('The saved @id changed. Pair again to add a different account.', true);
      return true;
    }
    chat.peer = peer;
    identity($('peer'), peer);
    let room;
    if (vault && role === 'guest' && message.contact) {
      room = T.parseCode(message.contact).room;
      if (chat.secret && chat.secret !== message.contact) throw Error('This friend needs a new pairing.');
      chat.secret = message.contact;
      chat.remembered = true;
    }
    const ok = await persist();
    if (room && ok && thread === chat) signal({ action: 'remembered', room }).catch(report);
    return true;
  }

  function display(role, mine, type, data, cursor) {
    begin(role);
    const entry = { mine, type, data, time: Date.now() };
    append($('log'), entry);
    // Rust can replay its in-memory packet buffer after the local tab locks.
    if (cursor && cursor <= (thread.cursor || 0)) return;
    if (cursor) thread.cursor = cursor;
    thread.updated = entry.time;
    if (me.history) {
      const summary = type === 'text' ? text.decode(data.subarray(0, 420)).replace(/\s+/g,' ').slice(0, 100)
        : type.startsWith('image/') ? 'Photo' : 'Video';
      thread.preview = (mine ? 'You · ' : '') + summary;
      if (!mine && (viewed || $('workspace').dataset.pane === 'list')) thread.unread = (thread.unread || 0) + 1;
    } else {
      thread.preview = '';
      thread.unread = 0;
    }
    return persist(entry);
  }

  $('editProfile').onsubmit = guard(async event => {
    event.preventDefault();
    if (!vault || $('saveProfile').disabled) return;
    $('saveProfile').disabled = true;
    try {
      await vault.update({ name: $('editName').value, photo: editing.get() }, $('keepHistory').checked);
      if (remembered !== $('staySignedIn').checked) {
        await vault.remember($('staySignedIn').checked);
        remembered = $('staySignedIn').checked;
      }
      me = vault.user;
      drawMe();
      showSave();
      announce();
      showSettings(false);
      note('Profile saved on this device.');
    } finally { $('saveProfile').disabled = false; }
  });

  function leave() {
    live = false;
    thread = null;
    selectedId = expectedId = viewed = null;
    $('reader').hidden = true;
    empty($('historyLog'));
    empty($('log'));
    $('peer').replaceChildren();
    $('msg').value = '';
    $('file').value = '';
    $('findFriend').value = '';
    $('saveState').textContent = saveError = '';
  }

  async function finish(erase) {
    leaving = true;
    inbox.stop();
    await writing;
    if (vault) {
      if (erase) await vault.erase();
      else await vault.remember(false);
    }
    db?.close();
    vault = me = thread = viewed = null;
    friends = [];
    empty($('historyLog'));
    leave();
  }

  return {
    init, begin, connected, control, display, tcp, landing, leave, finish, announce,
    stop: () => inbox.stop(),
    inSession: () => !!thread && !$('backActive').hidden,
    showCall() { if (thread && !atHome) showCurrent(); },
    offline: () => { live = false; },
    pending: () => !!pending,
    async refresh() { await writing; leave(); await loadFriends(); }
  };
}
