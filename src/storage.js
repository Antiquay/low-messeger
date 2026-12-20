'use strict';

// The browser stores authenticated records under opaque account and chat IDs.
// The password never leaves the tab. Remember me explicitly stores the
// non-extractable CryptoKey in IndexedDB for this browser profile.
const LowStorage = (() => {
  const T = LowTransport;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const DB = 'low-local-v1';
  const json = value => enc.encode(JSON.stringify(value));
  const parse = bytes => JSON.parse(dec.decode(bytes));
  const hex = bytes => Array.from(bytes, v => v.toString(16).padStart(2, '0')).join('');

  function handle(value) {
    const id = String(value || '').trim().toLowerCase().replace(/^@/, '');
    if (!/^[a-z0-9_]{3,24}$/.test(id)) throw Error('Use 3–24 letters a–z, digits or underscores for your @id.');
    return '@' + id;
  }

  function profile(value) {
    const id = handle(value?.id);
    const name = typeof value.name === 'string' ? value.name.trim() : '';
    if (name.length > 36 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(name)) {
      throw Error('Choose a nickname of up to 36 characters on one line.');
    }
    const photo = value.photo || '';
    if (typeof photo !== 'string' || (photo && (photo.length > 48000 ||
        !/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+=*$/.test(photo)))) {
      throw Error('Invalid profile picture. Try another image.');
    }
    // Never pass through unrecognized properties, local preferences or keys.
    return { id, name: name || id.slice(1), photo };
  }

  async function digest(text) {
    return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text))));
  }

  async function passwordKey(password, salt) {
    const material = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({
      name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256'
    }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt','decrypt']);
  }

  // Keep cryptography outside IndexedDB transactions. Resolve writes only
  // after commit, including quota checks, and update a thread atomically.
  function database(name = DB) {
    return new Promise((resolve, reject) => {
      const request = window.indexedDB.open(name, 1);
      let blocked = false;
      request.onblocked = () => {
        blocked = true;
        reject(Error('Close other Low tabs and reload.'));
      };
      request.onupgradeneeded = () => request.result.createObjectStore('data');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        if (blocked) { db.close(); return; }
        db.onversionchange = () => db.close();
        const range = (prefix, before) => window.IDBKeyRange.bound(prefix, before || prefix + '\uffff', false, true);
        function transaction(mode, run) {
          return new Promise((done, fail) => {
            const tx = db.transaction('data', mode);
            let result;
            tx.oncomplete = () => done(result);
            tx.onabort = () => fail(tx.error || Error('Storage write cancelled.'));
            try { run(tx.objectStore('data'), v => { result = v; }, tx); }
            catch (e) { tx.abort(); fail(e); }
          });
        }
        resolve({
          close: () => db.close(),
          get: key => transaction('readonly', (s, set) => {
            const req = s.get(key);
            req.onsuccess = () => set(req.result);
          }),
          list: (prefix, before, limit = Infinity, budget = Infinity) => transaction('readonly', (s, set) => {
            const result = { rows: [], more: false };
            set(result);
            const req = s.openCursor(range(prefix, before), 'prev');
            req.onsuccess = () => {
              const cursor = req.result;
              if (!cursor) return;
              if (result.rows.length >= limit || (result.rows.length && cursor.value.byteLength > budget)) {
                result.more = true;
                return;
              }
              result.rows.push([cursor.key, cursor.value]);
              budget -= cursor.value.byteLength || 0;
              cursor.continue();
            };
          }),
          write: (operations, owner) => transaction('readwrite', (s, _, tx) => {
            function apply() {
              for (const [action, key, value] of operations) {
                if (action === 'clear') s.delete(range(key));
                else if (action === 'delete') s.delete(key);
                else if (action === 'add') s.add(value, key);
                else s.put(value, key);
              }
            }
            if (!owner) return apply();
            // Atomically reject stale tabs after deletion or re-registration.
            const req = s.get(owner.accountId);
            req.onsuccess = () => {
              const salt = req.result?.salt;
              if (!salt || salt.length !== owner.salt.length || !salt.every((b,i) => b === owner.salt[i])) {
                tx.abort();
                return;
              }
              apply();
            };
          })
        });
      };
    });
  }

  const loginSlot = 'low/remembered';
  const labelFor = async id => 'account/' + await digest('Low/account/1/' + handle(id));

  async function restore(db) {
    const saved = await db.get(loginSlot);
    if (!saved) return null;
    try {
      if (saved.key?.extractable !== false || saved.key?.algorithm?.name !== 'AES-GCM' ||
          !/^account\/[0-9a-f]{64}$/.test(saved.accountId)) throw Error('Invalid saved login.');
      return await account(db, null, null, null, saved);
    } catch {
      await db.write([['delete', loginSlot]]);
      return null;
    }
  }

  async function account(db, id, password, create, remembered = null) {
    if (!remembered) id = handle(id);
    const accountId = remembered?.accountId || await labelFor(id);
    const saved = await db.get(accountId);
    if (create && saved) throw Error('That @id already exists here. Choose sign in.');
    if (create && password.length < 10) throw Error('Choose a password with at least 10 characters.');
    const invalid = 'Incorrect @id or password for this browser.';
    if (!create && !saved) throw Error(invalid);
    const salt = saved?.salt || crypto.getRandomValues(new Uint8Array(16));
    const owner = { accountId, salt };
    const key = remembered?.key || await passwordKey(password, salt);
    const encrypt = (label, bytes) => T.seal(key, 'local/' + label, bytes);
    const decrypt = (label, bytes) => T.open(key, 'local/' + label, bytes);
    let me;
    async function saveUser(user, fresh) {
      const body = await encrypt(accountId, json(user));
      await db.write([[fresh ? 'add' : 'put', accountId, { salt, body }]], fresh ? null : owner);
      me = user;
    }
    if (create) {
      await saveUser({ ...profile({ ...create, id }), owner: crypto.randomUUID(), history: true }, true);
    } else {
      try {
        me = parse(await decrypt(accountId, saved.body));
        if (remembered) id = handle(me.id);
        if (me.id !== id || !me.owner || accountId !== await labelFor(id)) throw Error();
        profile(me);
      } catch { throw Error(invalid); }
    }

    const contacts = 'people/' + me.owner + '/';
    const prefix = chat => 'chat/' + me.owner + '/' + chat.id + '/';
    let sequence = 0;
    async function save(chat, entry) {
      const label = contacts + chat.id;
      const changes = [['put', label, await encrypt(label, json(chat))]];
      if (entry && me.history) {
        const { type, mine, data, time } = entry;
        const typeId = T.types.indexOf(type);
        if (typeId < 0 || type === 'signal' || data.length > T.MAX_MEDIA) throw Error('Invalid history entry.');
        // Sort even multiple events from one millisecond. Random suffixes
        // prevent simultaneous tabs from replacing each other's messages.
        sequence = Math.max(sequence + 1, time * 1024);
        const slot = prefix(chat) + String(sequence).padStart(16, '0') + '-' + crypto.randomUUID();
        const bytes = new Uint8Array(10 + data.length);
        new DataView(bytes.buffer).setFloat64(0, time);
        bytes[8] = Number(mine);
        bytes[9] = typeId;
        bytes.set(data, 10);
        changes.push(['add', slot, await encrypt(slot, bytes)]);
      }
      await db.write(changes, owner);
    }

    async function list() {
      const { rows } = await db.list(contacts);
      const friends = [];
      let unreadable = 0;
      for (const [label, body] of rows) {
        try {
          const chat = parse(await decrypt(label, body));
          if (contacts + chat.id !== label || !['host','guest'].includes(chat.role)) throw Error();
          if (chat.peer) chat.peer = profile(chat.peer);
          if (chat.secret) T.parseCode(chat.secret);
          friends.push(chat);
        } catch { unreadable++; }
      }
      return { friends: friends.sort((a,b) => b.updated - a.updated), unreadable };
    }

    async function read(chat, before) {
      const start = prefix(chat);
      if (before && !before.startsWith(start)) throw Error('Wrong history page.');
      const { rows, more } = await db.list(start, before, 50, 2 * T.MAX_MEDIA);
      const entries = [];
      for (const [slot, body] of rows.reverse()) {
        const bytes = await decrypt(slot, body);
        const type = T.types[bytes[9]];
        if (bytes.length < 10 || !type || type === 'signal' || bytes[8] > 1) throw Error('Damaged saved message.');
        entries.push({
          mine: Boolean(bytes[8]), type, time: new DataView(bytes.buffer, bytes.byteOffset).getFloat64(0),
          data: bytes.subarray(10)
        });
      }
      return { entries, older: more ? rows[0][0] : null };
    }

    async function remember(yes) {
      if (yes) {
        if (key.extractable !== false) throw Error('Your browser cannot securely remember this login.');
        await db.write([['put', loginSlot, { accountId, key }]], owner);
      } else if ((await db.get(loginSlot))?.accountId === accountId) {
        await db.write([['delete', loginSlot]]);
      }
    }

    async function clear(chat) {
      const label = contacts + chat.id;
      const updated = { ...chat, preview: '', unread: 0 };
      await db.write([['clear', prefix(chat)], ['put', label, await encrypt(label, json(updated))]], owner);
      Object.assign(chat, updated);
    }

    return {
      get user() { return me; },
      update: (value, history) => saveUser({ ...me, ...profile({ ...value, id }), history }, false),
      requests: enabled => saveUser({ ...me, requests: enabled }, false),
      remember, save, list, read, clear,
      forget: chat => db.write([['clear', prefix(chat)], ['delete', contacts + chat.id]], owner),
      async erase() {
        await remember(false);
        await db.write([['clear', contacts], ['clear', 'chat/' + me.owner + '/'], ['delete', accountId]], owner);
      }
    };
  }
  return { database, account, restore, handle, profile, digest };
})();
