'use strict';

function LowHome({ $, note, report, signal, enter, resume, showSettings, signOut }) {
  const T = LowTransport, S = LowStorage;
  const text = new TextDecoder();
  let db, vault, me, creating, thread, viewed;
  let friends = [], pages = [], older, pageRevision = 0;
  let writing = Promise.resolve(), pending = 0, saveError = '';
  let live = false, guest = false, atHome = false, internet = false;
  const guard = fn => async event => {
    try { await fn(event); } catch (e) { report(e); }
  };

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
    $('version').textContent = 'v0.4 · ' + (me.history ? 'local history' : 'history off');
  }

  async function loadFriends() {
    if (!vault) return;
    const result = await vault.list();
    friends = result.friends;
    if (result.unreadable) note('A damaged saved chat could not be opened.', true);
  }

  function signedIn() {
    $('account').hidden = true;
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
      signedIn();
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
      auth(!(await db.list('account/', null, 1)).rows.length);
      $('authForm').hidden = false;
      note('Private account · stored on this device');
    } catch {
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
    list.replaceChildren();
    $('saved').hidden = !atHome || !friends.length;
    if ($('saved').hidden) return;
    const search = $('findFriend').value.trim().toLowerCase();
    for (const chat of friends) {
      const who = chat.peer;
      if (search && ![who?.name, who?.id].some(s => s?.toLowerCase().includes(search))) continue;
      const button = document.createElement('button');
      button.className = 'person';
      identity(button, who, ' · ' + chat.id.slice(0, 6));
      const date = document.createElement('time');
      date.textContent = new Date(chat.updated).toLocaleDateString();
      button.append(date);
      button.onclick = guard(() => openReader(chat));
      list.append(button);
    }
    $('savedHint').textContent = list.children.length
      ? 'Open a chat to read it or reconnect. Pair once with a new friend below.'
      : 'No saved friend matches. Pair with a private invite or relay code first.';
  }
  $('findFriend').oninput = showFriends;

  function landing(visible, canReconnect) {
    atHome = visible;
    internet = canReconnect;
    $('deleteAccount').disabled = !visible;
    showFriends();
  }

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
    if (!atHome) return;
    viewed = chat;
    pages = [null];
    $('setup').hidden = true;
    $('reader').hidden = false;
    identity($('readerPeer'), chat.peer, ' · ' + chat.id.slice(0, 6));
    $('reconnect').hidden = !internet || !chat.secret || !chat.remembered;
    $('readerHint').textContent = !internet
      ? 'Open Low in Internet mode at the same address for one-click reconnection.'
      : $('reconnect').hidden ? 'To enable reconnect, pair once with a friend who has a local account on Low 0.4 or newer.'
      : 'Both people choose reconnect here. Low uses ppng.io for encrypted chat. It sees IPs, timing, sizes and a repeat connection ID. Calls use WebRTC.';
    empty($('historyLog'));
    await page();
  }

  function leaveReader() {
    pageRevision++;
    empty($('historyLog'));
    $('reader').hidden = true;
    $('setup').hidden = false;
    viewed = null;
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
  function begin(role, existing, entries = []) {
    if (thread) return;
    thread = existing ? { ...existing } : {
      id: crypto.randomUUID(), role, peer: null, updated: Date.now(), remembered: false
    };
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
    return persist(entry);
  }

  $('editProfile').onsubmit = guard(async event => {
    event.preventDefault();
    if (!vault || $('saveProfile').disabled) return;
    $('saveProfile').disabled = true;
    try {
      await vault.update({ name: $('editName').value, photo: editing.get() }, $('keepHistory').checked);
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
    empty($('log'));
    $('peer').replaceChildren();
    $('msg').value = '';
    $('file').value = '';
    $('findFriend').value = '';
    $('saveState').textContent = saveError = '';
  }

  async function finish(erase) {
    await writing;
    if (erase && vault) await vault.erase();
    db?.close();
    vault = me = thread = viewed = null;
    friends = [];
    empty($('historyLog'));
    leave();
  }

  return {
    init, begin, connected, control, display, tcp, landing, leave, finish, announce,
    offline: () => { live = false; },
    pending: () => !!pending,
    async refresh() { await writing; leave(); await loadFriends(); }
  };
}
