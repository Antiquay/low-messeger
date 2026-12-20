'use strict';

async function checkAccounts(S, log) {
  function check(condition, message) { if (!condition) throw Error(message); }
  async function rejects(action, message) {
    try { await action(); } catch { return; }
    throw Error(message);
  }
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const name = 'low-test-' + crypto.randomUUID();
  const password = 'Example for local tests ' + crypto.randomUUID();
  let db = await S.database(name);
  try {
    await rejects(() => S.account(db, '!!', password, {}), 'bad handle accepted');
    await rejects(() => S.account(db, 'alex', 'small', {}), 'short password accepted');
    await rejects(() => S.profile({ id: 'good', photo: 'https://tracker.example/abc.png' }), 'remote avatar accepted');
    const me = await S.account(db, '@Alex', password, { name: 'One 🐞' });
    check(await S.restore(db) === null, 'automatic login enabled without consent');
    await me.remember(true);
    check((await S.restore(db))?.user.id === '@alex', 'remembered login failed');
    const login = await db.get('low/remembered');
    check(login.key.extractable === false && !('password' in login), 'unsafe saved login');
    await me.remember(false);
    check(!await S.restore(db), 'old login survived sign out');
    check(me.user.id === '@alex' && me.user.history, 'account ID / defaults');
    const account = (await db.list('account/')).rows[0][1];
    check(account.salt.length === 16 && !dec.decode(account.body).includes('One 🐞') &&
      !dec.decode(account.body).includes(password), 'profile or password stored in plaintext');
    await rejects(() => S.account(db, 'alex', password, {}), 'duplicate ID');
    await rejects(() => S.account(db, '@alex', password + '!', null), 'wrong password accepted');
    await me.update({ name: 'Alex edited', id: '@someone' }, true);
    check(me.user.id === '@alex', 'account @id mutated');
    const now = Date.now();
    const friend = { id: crypto.randomUUID(), peer: { id: '@rain', name: 'Summer' }, role: 'guest', updated: now,
      secret: LowTransport.relayCode(), remembered: true };
    const other = { ...friend, id: crypto.randomUUID(), secret: LowTransport.relayCode() };
    const text = 'Saved text with punctuation <3 👋';
    const entry = { mine: false, type: 'text', data: enc.encode(text), time: now };
    await me.save(friend, entry);
    const media = { mine: true, type: 'video/webm', data: new Uint8Array([0,2,254,1]), time: now };
    await me.save(friend, media);
    await me.save(other, { ...entry, data: enc.encode('separate session') });
    const contacts = (await db.list('people/')).rows;
    const records = (await db.list('chat/')).rows;
    check(contacts.length === 2 && records.length === 3, 'wrong number of records');
    check(!contacts.some(([k,v]) => k.includes('rain') || dec.decode(v).includes('Summer') ||
      dec.decode(v).includes(friend.secret)), 'unencrypted friend');
    check(!records.some(([k,v]) => k.includes(text) || dec.decode(v).includes(text)), 'unencrypted text');
    await rejects(() => me.save(friend, { ...entry, type: 'signal' }), 'stored call control');
    check((await me.read(friend, (await db.list('chat/' + me.user.owner + '/' + friend.id + '/')).rows[0][0])).entries.length === 1,
      'pagination included the starting row');
    db.close();
    db = await S.database(name);
    const restored = await S.account(db, 'alex', password, null);
    const history = (await restored.read(friend)).entries;
    check(restored.user.name === 'Alex edited' && (await restored.list()).friends.length === 2, 'missing contacts or profile');
    check(history.length === 2 && !history[0].mine && dec.decode(history[0].data) === text &&
      history[1].mine && history[1].type === media.type && history[1].data.join() === media.data.join(),
      'reopened history mismatch or same-handle chats merged');
    const second = await S.account(db, 'sam', password, { name: 'Sam' });
    check(!(await second.list()).friends.length && !(await second.read(friend)).entries.length,
      'account isolation failed');
    log('Local accounts, password checks, encrypted messages and contacts, reload, media and same-handle isolation');
    await restored.update({ name: 'Alex' }, false);
    await restored.save(friend, entry);
    check((await restored.read(friend)).entries.length === 2, 'history off ignored');
    const [label, body] = (await db.list('chat/' + restored.user.owner + '/' + friend.id + '/')).rows[0];
    const altered = body.slice();
    altered[altered.length - 1] ^= 1;
    await db.write([['put', label, altered]]);
    await rejects(() => restored.read(friend), 'damaged message accepted');
    await restored.clear(friend);
    check((await restored.list()).friends.length === 2 && !(await restored.read(friend)).entries.length, 'clear removed friend');
    await restored.forget(other);
    check((await restored.list()).friends.length === 1 && !(await restored.read(other)).entries.length, 'forget left records');
    await restored.remember(true);
    await restored.erase();
    check(!await S.restore(db), 'deleted account remained signed in');
    check(!(await restored.list()).friends.length && (await db.list('account/')).rows.length === 1, 'delete affected wrong account');
    await rejects(() => S.account(db, 'alex', password, null), 'deleted account reopened');
    await rejects(() => restored.save(friend, entry), 'deleted account still storing');
    const replacement = await S.account(db, 'alex', password, { name: 'New owner' });
    await rejects(() => restored.update({ name: 'old owner' }, true), 'old login overwrote replacement');
    await rejects(() => restored.erase(), 'old login deleted replacement');
    await replacement.erase();
    log('History preference, pagination, tampering, clear, forget and delete');
  } finally {
    db.close();
    window.indexedDB.deleteDatabase(name);
  }
}
