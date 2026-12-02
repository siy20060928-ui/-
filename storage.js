let database;
const done = tx => new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error || new Error('本机保存失败')); });
const value = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });

export async function openStore() {
  if (database) return database;
  database = await new Promise((resolve, reject) => {
    const req = indexedDB.open('tingzheni-v1', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('records', { keyPath: 'id' });
      db.createObjectStore('audio', { keyPath: ['recordId', 'seq'] }).createIndex('recordId', 'recordId');
      db.createObjectStore('pieces', { keyPath: ['recordId', 'index'] }).createIndex('recordId', 'recordId');
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('本机数据库被旧页面占用，请关闭其他“听着呢”页面后重试。'));
    req.onsuccess = () => { req.result.onversionchange = () => { req.result.close(); database = null; }; resolve(req.result); };
  });
  return database;
}

export async function listRecords() {
  const db = await openStore();
  return (await value(db.transaction('records').objectStore('records').getAll())).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
export async function getRecord(id) { const db = await openStore(); return value(db.transaction('records').objectStore('records').get(id)); }
export async function putRecord(record) { const db = await openStore(); const tx = db.transaction('records', 'readwrite'); const wait = done(tx); tx.objectStore('records').put(record); await wait; return record; }

// All record updates read inside the same transaction. Late ASR cannot overwrite edits or the recorder clock.
export async function patchRecord(id, change) {
  const db = await openStore(); const tx = db.transaction('records', 'readwrite'); const wait = done(tx);
  let next;
  const store = tx.objectStore('records');
  const request = store.get(id);
  request.onsuccess = () => {
    if (!request.result) return;
    next = { ...request.result, ...(typeof change === 'function' ? change(request.result) : change), updatedAt: new Date().toISOString() };
    store.put(next);
  };
  await wait; return next;
}

export async function putAudio(recordId, seq, blob) {
  const buffer = await blob.arrayBuffer();
  const db = await openStore(); const tx = db.transaction('audio', 'readwrite'); const wait = done(tx);
  tx.objectStore('audio').put({ recordId, seq, buffer, type: blob.type }); await wait;
}
export async function audioBlob(record, volatile = []) {
  const db = await openStore(); const rows = await value(db.transaction('audio').objectStore('audio').index('recordId').getAll(record.id));
  const bySeq = new Map(rows.map(row => [row.seq, row.buffer]));
  for (const row of volatile || []) bySeq.set(row.seq, row.blob);
  return new Blob([...bySeq].sort((a, b) => a[0] - b[0]).map(row => row[1]), { type: record.mime || rows[0]?.type || 'audio/webm' });
}

export async function putPiece(piece) { const db = await openStore(); const tx = db.transaction('pieces', 'readwrite'); const wait = done(tx); tx.objectStore('pieces').put(piece); await wait; }
export async function listPieces(id) { const db = await openStore(); return (await value(db.transaction('pieces').objectStore('pieces').index('recordId').getAll(id))).sort((a, b) => a.index - b.index); }
export async function removeRecord(id) {
  const db = await openStore(); const tx = db.transaction(['records', 'audio', 'pieces'], 'readwrite'); const wait = done(tx);
  tx.objectStore('records').delete(id);
  for (const name of ['audio', 'pieces']) {
    const store = tx.objectStore(name), req = store.index('recordId').openKeyCursor(IDBKeyRange.only(id));
    req.onsuccess = () => { const cursor = req.result; if (cursor) { store.delete(cursor.primaryKey); cursor.continue(); } };
  }
  await wait;
}

export async function acceptTranscription(piece, segments, model) {
  const db = await openStore(); const tx = db.transaction(['records', 'pieces'], 'readwrite'); const wait = done(tx);
  const records = tx.objectStore('records'), req = records.get(piece.recordId);
  req.onsuccess = () => {
    const rec = req.result;
    if (!rec) return;
    const prefix = `asr-${piece.index}-`;
    const kept = (rec.segments || []).filter(s => !s.id.startsWith(prefix));
    const incoming = segments.map((s, i) => ({ ...s, id: prefix + i, start: piece.start + s.start, end: piece.start + s.end, speaker: 'unknown', source: 'asr', model }));
    records.put({ ...rec, revision: (rec.revision || 0) + 1, segments: [...kept, ...incoming].sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity)), updatedAt: new Date().toISOString() });
    tx.objectStore('pieces').put({ ...piece, wav: null, state: 'done', error: '' });
  };
  await wait;
}
