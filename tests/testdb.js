'use strict';

// Minimal deterministic IndexedDB substitute for the Node UI simulation.
// The browser test runs the same storage checks against actual IndexedDB.
function simulatedStorage() {
  const databases = new Map();
  const tick = fn => Promise.resolve().then(fn);
  const api = {
    databases, full: false,
    IDBKeyRange: {
      bound(a, b, lowOpen, highOpen) {
        return key => (lowOpen ? key > a : key >= a) && (highOpen ? key < b : key <= b);
      }
    },
    indexedDB: {
      deleteDatabase(name) { databases.delete(name); },
      open(name) {
        const req = {};
        tick(() => {
          const fresh = !databases.has(name);
          if (fresh) databases.set(name, new Map());
          let closed = false;
          req.result = {
            createObjectStore() {},
            close() { closed = true; },
            transaction(_, mode) {
              if (closed) throw Error('Closed database');
              const tx = { abort() { this.aborted = true; } };
              const steps = [];
              const map = new Map(databases.get(name));
              const store = {
                get(k) {
                  const r = {};
                  steps.push(() => { r.result = map.get(k); r.onsuccess(); });
                  return r;
                },
                add(v,k) {
                  if (map.has(k)) { tx.abort(); return; }
                  map.set(k,v);
                },
                put(v,k) { map.set(k,v); },
                delete(k) {
                  if (typeof k === 'function') {
                    for (const id of map.keys()) if (k(id)) map.delete(id);
                  } else map.delete(k);
                },
                openCursor(range, direction) {
                  const r = {};
                  const keys = [...map.keys()].filter(range).sort();
                  if (direction === 'prev') keys.reverse();
                  function move() {
                    const key = keys.shift();
                    r.result = key ? { key, value: map.get(key), continue() { steps.push(move); } } : null;
                    r.onsuccess();
                  }
                  steps.push(move);
                  return r;
                }
              };
              tx.objectStore = () => store;
              tick(() => {
                if (api.full && mode === 'readwrite') {
                  tx.error = { name: 'QuotaExceededError' };
                  tx.abort();
                }
                if (tx.aborted) { tx.onabort(); return; }
                while (steps.length) steps.shift()();
                if (tx.aborted) { tx.onabort(); return; }
                if (mode === 'readwrite') databases.set(name, map);
                tx.oncomplete();
              });
              return tx;
            }
          };
          if (fresh) req.onupgradeneeded();
          req.onsuccess();
        });
        return req;
      }
    }
  };
  return api;
}
