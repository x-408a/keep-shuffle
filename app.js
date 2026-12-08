/* Keep Shuffle 本体 */
(() => {
  'use strict';

  // 直したら上げる（画面に表示して、新しい版に入れ替わったかを確かめられるようにする）
  const VERSION = '23';

  // ---------- 保存（IndexedDB / localStorage） ----------
  const DB_NAME = 'keep-shuffle';
  let dbPromise = null;
  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const d = req.result;
          d.createObjectStore('kv');
          d.createObjectStore('img');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }
  async function idb(store, mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction(store, mode);
      const st = tx.objectStore(store);
      let result;
      const r = fn(st);
      if (r) r.onsuccess = () => { result = r.result; };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('保存に失敗しました（容量不足の可能性があります）'));
    });
  }
  const kvGet = (k) => idb('kv', 'readonly', (s) => s.get(k));
  const kvSet = (k, v) => idb('kv', 'readwrite', (s) => s.put(v, k));
  async function imgPutMany(items) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction('img', 'readwrite');
      const st = tx.objectStore('img');
      for (const [k, v] of items) st.put(v, k);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('画像の保存に失敗しました（容量不足の可能性があります）'));
    });
  }
  const imgGet = (k) => idb('img', 'readonly', (s) => s.get(k));
  async function clearAll() {
    await idb('kv', 'readwrite', (s) => { s.clear(); });
    await idb('img', 'readwrite', (s) => { s.clear(); });
  }

  // テーマカラー（light: 明るい画面のとき / dark: ダークモードのとき / fg: ボタンの文字色。省略は白）
  const THEMES = [
    { id: 'brown', name: '山吹色', light: '#b06000', dark: '#f0a63a' },
    { id: 'yellow', name: 'Keep の黄色', light: '#f4b400', dark: '#fdd663', fg: '#202124' },
    { id: 'navy', name: 'ネイビー', light: '#24406b', dark: '#8fb3e8' },
    { id: 'blue', name: 'ブルー', light: '#1a73e8', dark: '#8ab4f8' },
    { id: 'teal', name: '青緑', light: '#0f7c72', dark: '#5fd0c3' },
    { id: 'green', name: 'グリーン', light: '#2e7d32', dark: '#81c995' },
    { id: 'coral', name: 'コーラル', light: '#c9472f', dark: '#f28b74' },
    { id: 'pink', name: 'ピンク', light: '#c2407a', dark: '#f28bb4' },
    { id: 'purple', name: 'パープル', light: '#6b4fbb', dark: '#b39cf0' },
    { id: 'charcoal', name: 'チャコール', light: '#3c4043', dark: '#e8eaed' },
  ];

  const LS_SETTINGS = 'ks-settings';
  const LS_READ = 'ks-read';
  const SORTS = ['crNew', 'crOld']; // 日付順は作成日だけ
  const VIEWS = ['card', 'grid', 'tl']; // カード / グリッド / タイムライン
  const DEFAULTS = {
    view: 'card',
    track: true,
    readMode: 'all',
    states: { normal: true, archived: true, trashed: false },
    pinnedOnly: false,
    labels: [], // 選んだラベルの名前
    noLabel: false, // 「ラベルなし」を選んだか
    labelMode: 'any', // any: いずれか / all: すべて
    theme: 'brown',
    shuffle: true, // シャッフルのオン・オフ（オフのときは sort の順）
    sort: 'crNew', // crNew（作成日が新しい順）/ crOld（古い順）
    scheme: 'auto', // auto（端末に合わせる）/ light / dark
    yearFrom: '',
    yearTo: '',
    tlAt: 0, // タイムラインを見せ始める時点（作成日時の秒）。ここから古い方へも新しい方へもスクロールできる
    kind: 'all',
    q: '',
  };
  function loadSettings() {
    try {
      const s = JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}');
      const out = { ...DEFAULTS, ...s, states: { ...DEFAULTS.states, ...(s.states || {}) } };
      // 前の版は sort: 'shuffle' でシャッフルを表していた
      if (!('shuffle' in s)) out.shuffle = !s.sort || s.sort === 'shuffle';
      if (out.sort === 'edOld') out.sort = 'crOld'; // 更新日順はやめたので、向きだけ引き継ぐ
      if (!SORTS.includes(out.sort)) out.sort = DEFAULTS.sort;
      if (!VIEWS.includes(out.view)) out.view = DEFAULTS.view;
      delete out.tlUntil; // 前の版の「ここより新しいメモは出さない」時点。いまは tlAt（見せ始める位置）
      return out;
    } catch (e) {
      return { ...DEFAULTS };
    }
  }
  function saveSettings() {
    localStorage.setItem(LS_SETTINGS, JSON.stringify(S.set));
  }
  function loadRead() {
    try {
      return new Set(JSON.parse(localStorage.getItem(LS_READ) || '[]'));
    } catch (e) {
      return new Set();
    }
  }
  let readTimer = 0;
  function saveReadSoon() {
    clearTimeout(readTimer);
    readTimer = setTimeout(() => localStorage.setItem(LS_READ, JSON.stringify([...S.read])), 800);
  }

  // ---------- 状態 ----------
  const S = {
    data: null, // { labels, notes, importedAt, imgCount }
    hay: [], // 検索用の文字列
    years: [], // 作成年
    order: [], // 表示順（notes の添字）
    pos: 0,
    set: loadSettings(),
    read: loadRead(),
    terms: [],
    termRe: null,
    gridCount: 0,
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => [...document.querySelectorAll(sel)];
  const el = {
    bar: $('#bar'), q: $('#q'), filter: $('#filter'), btnFilter: $('#btn-filter'), filterBadge: $('#filter-badge'),
    status: $('#status'), vImport: $('#view-import'), vCard: $('#view-card'), vGrid: $('#view-grid'),
    card: $('#card'), grid: $('#grid'), sentinel: $('#sentinel'), sentinelTop: $('#sentinel-top'), empty: $('#empty'), loading: $('#loading'),
    pager: $('#pager'), pagerPos: $('#pager-pos'), menu: $('#menu'),
    fLabels: $('#f-labels'), fLabelMode: $('#f-label-mode'), optTheme: $('#opt-theme'), fYearFrom: $('#f-year-from'), fYearTo: $('#f-year-to'), fKind: $('#f-kind'),
    fRead: $('#f-read'), fPinned: $('#f-pinned'), optTrack: $('#opt-track'),
  };

  const nf = new Intl.NumberFormat('ja-JP');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const systemDark = matchMedia('(prefers-color-scheme: dark)');
  const EASE = 'cubic-bezier(.2, .7, .2, 1)';
  const isTyping = () => {
    const a = document.activeElement;
    return a && (a.tagName === 'INPUT' || a.tagName === 'SELECT' || a.tagName === 'TEXTAREA');
  };

  // ---------- 取り込み ----------
  function hashId(str) {
    // cyrb53（53bit のハッシュ）→ 36 進
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }

  const IMG_EXT = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', bmp: 'image/bmp' };
  const baseName = (p) => p.slice(p.lastIndexOf('/') + 1);
  const dirName = (p) => p.slice(0, p.lastIndexOf('/') + 1);
  const stemOf = (n) => { const i = n.lastIndexOf('.'); return (i > 0 ? n.slice(0, i) : n).toLowerCase(); };
  const extOf = (n) => { const i = n.lastIndexOf('.'); return i > 0 ? n.slice(i + 1).toLowerCase() : ''; };

  /**
   * 選ばれたファイルを一覧にする。
   * zip の中身は { path, zip: File, entry }、展開済みのファイルは { path, file: File }
   */
  async function collectItems(files, onStep, warnings) {
    const items = [];
    let zi = 0;
    for (const f of files) {
      if (extOf(f.name) === 'zip') {
        zi++;
        onStep(`zip を読んでいます（${zi}）…`);
        if (!f.size) throw new Error(`${f.name} が空のファイルとして渡されました。iPad の空き容量を確かめてから、もう一度選んでください。`);
        const entries = await Zip.list(f);
        if (entries.truncated) {
          warnings.push(`${f.name}（${(f.size / 1048576).toFixed(1)} MB）は途中で切れていたため、読めたところまでを取り込みました。ダウンロードやコピーが最後まで終わっていない可能性があります。`);
        }
        for (const e of entries) items.push({ path: e.name, zip: f, entry: e });
      } else {
        const path = (f.webkitRelativePath || f.name).replace(/\\/g, '/');
        items.push({ path, file: f });
      }
    }
    return items;
  }

  /** 1 件の中身を Uint8Array で読む */
  async function readItem(it) {
    if (it.zip) return Zip.read(it.zip, it.entry);
    return new Uint8Array(await it.file.arrayBuffer());
  }

  function toNote(j, path) {
    const n = { i: hashId(baseName(path)) };
    const title = (j.title || '').trim();
    if (title) n.t = title;
    const body = (j.textContent || '').replace(/\s+$/, '');
    if (body) n.b = body;
    if (Array.isArray(j.listContent) && j.listContent.length) {
      n.l = j.listContent.map((it) => [String(it.text || ''), it.isChecked ? 1 : 0]);
    }
    if (Array.isArray(j.labels) && j.labels.length) n._labels = j.labels.map((l) => l && l.name).filter(Boolean);
    if (j.color && j.color !== 'DEFAULT') n.c = j.color;
    const f = (j.isPinned ? 1 : 0) | (j.isArchived ? 2 : 0) | (j.isTrashed ? 4 : 0);
    if (f) n.f = f;
    const ed = j.userEditedTimestampUsec ? Math.floor(j.userEditedTimestampUsec / 1e6) : 0;
    const cr = j.createdTimestampUsec ? Math.floor(j.createdTimestampUsec / 1e6) : ed;
    n.cr = cr;
    if (ed && ed !== cr) n.ed = ed;
    if (Array.isArray(j.attachments)) {
      const att = j.attachments
        .filter((a) => a && a.filePath && (!a.mimetype || a.mimetype.startsWith('image/')))
        .map((a) => baseName(String(a.filePath).replace(/\\/g, '/')));
      if (att.length) n._att = att;
    }
    if (Array.isArray(j.annotations)) {
      const a = j.annotations.filter((x) => x && x.url).map((x) => [x.url, x.title || '']);
      if (a.length) n.a = a;
    }
    return n;
  }

  async function runImport(files) {
    const withImages = $('#imp-images').checked;
    const prog = $('#imp-progress'), label = $('#imp-label'), bar = $('#imp-bar'), err = $('#imp-error');
    const setProg = (text, ratio) => {
      label.textContent = text;
      bar.style.width = ratio == null ? '0' : `${Math.round(ratio * 100)}%`;
    };
    err.hidden = true;
    prog.hidden = false;
    $$('.import-buttons input, .import-buttons label, #btn-import-cancel').forEach((x) => x.setAttribute('aria-disabled', 'true'));
    document.body.classList.add('busy');

    try {
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

      setProg('ファイルを確認しています…');
      const warnings = [];
      const items = await collectItems(files, (t) => setProg(t), warnings);
      const jsons = items.filter((it) => extOf(it.path) === 'json');
      if (!jsons.length) throw new Error('メモ（.json）が見つかりませんでした。Takeout の zip を選んでいるか確かめてください。');

      // メモ
      const notes = [];
      const noteDirs = new Set();
      let done = 0;
      const td = new TextDecoder('utf-8');
      const addJson = (path, bytes) => {
        if (bytes instanceof Uint8Array) {
          try {
            const j = JSON.parse(td.decode(bytes));
            if (j && typeof j === 'object' && ('textContent' in j || 'listContent' in j) && ('userEditedTimestampUsec' in j || 'isTrashed' in j)) {
              notes.push(toNote(j, path));
              noteDirs.add(dirName(path));
            }
          } catch (e) {
            // メモ以外の JSON や壊れたファイルは飛ばす
          }
        }
        done++;
        if (done % 200 === 0 || done === jsons.length) {
          setProg(`メモを読み込んでいます ${nf.format(done)} / ${nf.format(jsons.length)}`, done / jsons.length);
        }
      };
      // zip の中の JSON は、zip ごとにまとめて読む（iPad でメモリが足りなくならないように）
      const byZip = new Map();
      for (const it of jsons) {
        if (it.zip) {
          if (!byZip.has(it.zip)) byZip.set(it.zip, []);
          byZip.get(it.zip).push(it.entry);
        } else {
          addJson(it.path, await readItem(it).catch((e) => e));
        }
      }
      for (const [zf, entries] of byZip) {
        await Zip.each(zf, entries, (e, bytes) => addJson(e.name, bytes));
      }
      if (!notes.length) throw new Error('Keep のメモが見つかりませんでした。');

      // ID の重複をなくす
      const used = new Set();
      for (const n of notes) {
        while (used.has(n.i)) n.i = hashId(n.i + '#');
        used.add(n.i);
      }

      // ラベル
      const labels = [];
      const labelIdx = new Map();
      for (const n of notes) {
        if (!n._labels) continue;
        n.g = n._labels.map((name) => {
          if (!labelIdx.has(name)) { labelIdx.set(name, labels.length); labels.push(name); }
          return labelIdx.get(name);
        });
        delete n._labels;
      }

      // 画像（JSON の拡張子と実際のファイルの拡張子が違うことがあるので、拡張子を除いた名前でも探す）
      const imgByName = new Map();
      const imgByStem = new Map();
      for (const it of items) {
        const ext = extOf(it.path);
        if (!IMG_EXT[ext] || !noteDirs.has(dirName(it.path))) continue;
        const b = baseName(it.path);
        imgByName.set(b, it);
        if (!imgByStem.has(stemOf(b))) imgByStem.set(stemOf(b), it);
      }
      const wanted = new Map(); // 保存名 → item
      for (const n of notes) {
        if (!n._att) continue;
        const im = [];
        for (const name of n._att) {
          const it = imgByName.get(name) || imgByStem.get(stemOf(name));
          if (!it) continue;
          const key = baseName(it.path);
          im.push(key);
          wanted.set(key, it);
        }
        if (im.length && withImages) n.im = im;
        delete n._att;
      }

      await clearAll();

      let imgCount = 0;
      if (withImages && wanted.size) {
        const list = [...wanted];
        let buf = [];
        let bufBytes = 0;
        done = 0;
        const flush = async () => {
          if (!buf.length) return;
          const b = buf;
          buf = [];
          bufBytes = 0;
          await imgPutMany(b);
        };
        // 1 枚ずつ展開して、ある程度たまったらまとめて書き込む
        for (const [key, it] of list) {
          const type = IMG_EXT[extOf(key)] || '';
          done++;
          let u8;
          try {
            u8 = await readItem(it);
          } catch (e) {
            console.warn(key, e);
            continue;
          }
          // Safari で安定させるため Blob ではなく ArrayBuffer で保存する
          const ab = u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength ? u8.buffer : u8.slice().buffer;
          buf.push([key, { type, buf: ab }]);
          bufBytes += ab.byteLength;
          imgCount++;
          if (buf.length >= 20 || bufBytes > 8 * 1024 * 1024) await flush();
          if (done % 10 === 0 || done === list.length) {
            setProg(`画像を保存しています ${nf.format(done)} / ${nf.format(list.length)}`, done / list.length);
          }
        }
        await flush();
      }

      setProg('保存しています…', 1);
      const data = { labels, notes, importedAt: Date.now(), imgCount };
      await kvSet('data', data);
      prog.hidden = true;
      start(data, true);
      if (warnings.length) setTimeout(() => alert(warnings.join('\n\n')), 100);
    } catch (e) {
      console.error(e);
      prog.hidden = true;
      err.textContent = `取り込めませんでした：${e.message || e}`;
      err.hidden = false;
    } finally {
      document.body.classList.remove('busy');
      $$('.import-buttons input, .import-buttons label, #btn-import-cancel').forEach((x) => x.removeAttribute('aria-disabled'));
      $('#imp-zip').value = '';
      $('#imp-dir').value = '';
    }
  }

  // ---------- データの準備 ----------
  const norm = (s) => s.normalize('NFKC').toLowerCase();

  function prepare(data) {
    S.data = data;
    hueOf = new Map(); // ラベルの色は取り込み直したら付け直す
    const { notes, labels } = data;
    S.hay = notes.map((n) => {
      let s = (n.t || '') + '\n' + (n.b || '');
      if (n.l) s += '\n' + n.l.map((x) => x[0]).join('\n');
      if (n.g) s += '\n' + n.g.map((g) => labels[g]).join('\n');
      if (n.a) s += '\n' + n.a.map((x) => x[1]).join('\n');
      return norm(s);
    });
    S.years = notes.map((n) => (n.cr ? new Date(n.cr * 1000).getFullYear() : 0));
    // 作成日の順は、取り込んだときに一度だけ並べておく（切り替えのたびに 2 万件を並べ直さない）
    // 同じ日時なら取り込んだ順
    S.byCr = {
      crOld: notes.map((_, i) => i).sort((a, b) => (notes[a].cr || 0) - (notes[b].cr || 0) || a - b),
      crNew: notes.map((_, i) => i).sort((a, b) => (notes[b].cr || 0) - (notes[a].cr || 0) || a - b),
    };

    // ラベルの選択肢（件数つき・名前順）
    const counts = new Array(labels.length).fill(0);
    let noLabel = 0;
    for (const n of notes) {
      if (n.g) n.g.forEach((g) => counts[g]++);
      else noLabel++;
    }
    const chips = labels
      .map((name, i) => ({ name, i }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ja'))
      .map(({ name, i }) => `<button type="button" class="chip" data-label="${esc(name)}" aria-pressed="false">${esc(name)}<small>${nf.format(counts[i])}</small></button>`);
    chips.push(`<button type="button" class="chip" data-nolabel aria-pressed="false">ラベルなし<small>${nf.format(noLabel)}</small></button>`);
    el.fLabels.innerHTML = chips.join('');

    const ys = [...new Set(S.years.filter(Boolean))].sort((a, b) => a - b);
    el.fYearFrom.innerHTML = `<option value="">はじめ</option>` + ys.map((y) => `<option value="${y}">${y}年</option>`).join('');
    el.fYearTo.innerHTML = `<option value="">いま</option>` + ys.map((y) => `<option value="${y}">${y}年</option>`).join('');
  }

  // ---------- 絞り込みとシャッフル ----------
  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function filterCount() {
    const s = S.set;
    let c = 0;
    if (!s.states.normal || !s.states.archived || s.states.trashed) c++;
    if (s.pinnedOnly) c++;
    if (s.labels.length || s.noLabel) c++;
    if (s.yearFrom || s.yearTo) c++;
    if (s.kind !== 'all') c++;
    if (s.track && s.readMode !== 'all') c++;
    return c;
  }

  function rebuild() {
    const s = S.set;
    const { notes } = S.data;
    S.terms = norm(s.q).split(/\s+/).filter(Boolean);
    const rawTerms = s.q.trim().split(/\s+/).filter(Boolean);
    S.termRe = rawTerms.length
      ? new RegExp('(' + rawTerms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi')
      : null;
    const yf = s.yearFrom ? +s.yearFrom : 0;
    const yt = s.yearTo ? +s.yearTo : 9999;
    // ラベル：名前から番号にする（取り込み直してもラベルの選択が残るよう、設定には名前で持つ）
    const selIdx = s.labels.map((name) => S.data.labels.indexOf(name)).filter((x) => x >= 0);
    const useLabel = selIdx.length > 0 || s.noLabel;
    const labelAll = s.labelMode === 'all';
    const useRead = s.track && s.readMode !== 'all';

    const unread = [];
    const read = [];
    // 日付順のときは、並べておいた順に見ていく（絞り込んだ結果がそのまま日付順になる）
    const by = s.shuffle ? null : S.byCr[s.sort] || S.byCr.crNew;
    for (let j = 0; j < notes.length; j++) {
      const i = by ? by[j] : j;
      const n = notes[i];
      const f = n.f || 0;
      if (f & 4) { if (!s.states.trashed) continue; }
      else if (f & 2) { if (!s.states.archived) continue; }
      else if (!s.states.normal) continue;
      if (s.pinnedOnly && !(f & 1)) continue;
      if (useLabel) {
        const g = n.g;
        if (labelAll) {
          // 選んだラベルがすべて付いている（「ラベルなし」も選んだときは、ラベルなしのメモだけ）
          if (s.noLabel && g) continue;
          if (selIdx.length && !(g && selIdx.every((x) => g.includes(x)))) continue;
        } else if (!((s.noLabel && !g) || (g && selIdx.some((x) => g.includes(x))))) {
          // 選んだラベルのどれかが付いている
          continue;
        }
      }
      const y = S.years[i];
      if (y < yf || y > yt) continue;
      if (s.kind === 'text' && n.l) continue;
      if (s.kind === 'list' && !n.l) continue;
      if (s.kind === 'image' && !n.im) continue;
      if (S.terms.length) {
        const h = S.hay[i];
        if (!S.terms.every((t) => h.includes(t))) continue;
      }
      if (useRead && S.read.has(n.i)) read.push(i);
      else unread.push(i);
    }
    // 並び順：シャッフルなら混ぜる。日付順は上の時点でもう並んでいる
    const arrange = (a) => (by ? a : shuffle(a));
    arrange(unread);
    if (useRead && s.readMode === 'unreadFirst') S.order = unread.concat(arrange(read));
    else if (useRead) S.order = unread;
    else S.order = unread; // 既読で分けていないので全部ここに入っている
    S.pos = 0;
    S.tlStart = tlStartIndex();
    renderAll();
  }
  /**
   * タイムラインで最初に見せる位置：見せ始める時点（tlAt）にいちばん近いメモ。
   * そこより新しいメモも並びには入れておき、上へスクロールすると出てくる
   */
  function tlStartIndex() {
    const at = S.set.tlAt;
    if (!at || S.set.shuffle || !S.order.length) return 0;
    const newFirst = S.set.sort !== 'crOld';
    const k = S.order.findIndex((i) => {
      const cr = S.data.notes[i].cr || 0;
      return newFirst ? cr <= at : cr >= at;
    });
    return k < 0 ? S.order.length - 1 : k;
  }

  // ---------- 表示 ----------
  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }
  function hl(s) {
    if (!S.termRe) return esc(s);
    return s.split(S.termRe).map((part, k) => (k % 2 ? `<mark>${esc(part)}</mark>` : esc(part))).join('');
  }
  const URL_RE = /https?:\/\/[^\s<>"'（）「」『』【】、。]+/g;
  function rich(text) {
    let out = '';
    let last = 0;
    text.replace(URL_RE, (m, off) => {
      out += hl(text.slice(last, off));
      out += `<a href="${esc(m)}" target="_blank" rel="noopener">${hl(m)}</a>`;
      last = off + m.length;
      return m;
    });
    return out + hl(text.slice(last));
  }
  /**
   * 既読の印。まだ読んでいないメモにも、見えない印（is-off）を最初から置いておく。
   * あとから差し込むと、高さが変わったり折り返したりしてレイアウトがずれるため
   */
  function readDotHTML(n) {
    return `<span class="read-dot${S.read.has(n.i) ? '' : ' is-off'}" title="既読">既読</span>`;
  }
  function fmtDate(sec) {
    if (!sec) return '';
    const d = new Date(sec * 1000);
    return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
  }

  function noteHTML(n, big) {
    const parts = [];
    if (n.im) {
      const ims = big ? n.im : n.im.slice(0, 1);
      parts.push(`<div class="note-imgs">${ims.map((k) => `<img data-img="${esc(k)}" alt="">`).join('')}</div>`);
    }
    if (n.t) parts.push(`<h2 class="note-title">${rich(n.t)}</h2>`);
    if (n.b) parts.push(`<div class="note-body">${rich(n.b)}</div>`);
    if (n.l) {
      const open = n.l.filter((x) => !x[1]);
      const done = n.l.filter((x) => x[1]);
      const li = (x) => `<li class="${x[1] ? 'done' : ''}"><span class="box" aria-hidden="true">${x[1] ? '✓' : ''}</span><span>${rich(x[0])}</span></li>`;
      parts.push(`<ul class="note-list">${open.map(li).join('')}</ul>`);
      if (done.length) {
        parts.push(`<p class="note-done-head">完了 ${done.length} 件</p><ul class="note-list">${done.map(li).join('')}</ul>`);
      }
    }
    if (n.a) {
      parts.push(`<div class="note-links">${n.a.map(([u, t]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(t || u)}</a>`).join('')}</div>`);
    }
    if (!n.t && !n.b && !n.l && !n.im) parts.push(`<p class="note-blank">（空のメモ）</p>`);

    const meta = [];
    const f = n.f || 0;
    if (f & 1) meta.push('<span class="tag tag-state">ピン留め</span>');
    if (f & 2) meta.push('<span class="tag tag-state">アーカイブ</span>');
    if (f & 4) meta.push('<span class="tag tag-state">ゴミ箱</span>');
    if (n.g) n.g.forEach((g) => meta.push(`<span class="tag">${esc(S.data.labels[g])}</span>`));
    let date = fmtDate(n.cr);
    if (big && n.ed) date += `（編集 ${fmtDate(n.ed)}）`;
    const readMark = S.set.track && !big ? readDotHTML(n) : '';
    parts.push(`<footer class="note-meta">${meta.join('')}<span class="note-date">${date}</span>${readMark}</footer>`);
    if (big && S.set.track) {
      const r = S.read.has(n.i);
      parts.push(`<button type="button" class="btn btn-small note-read" data-act="toggle-read">${r ? '未読に戻す' : '既読にする'}</button>`);
    }
    return parts.join('');
  }

  // 画像（IndexedDB → object URL。開いている間は使い回す）
  const imgUrls = new Map();
  async function imgUrl(key) {
    if (imgUrls.has(key)) return imgUrls.get(key);
    const p = imgGet(key).then((v) => (v ? URL.createObjectURL(new Blob([v.buf], { type: v.type })) : ''));
    imgUrls.set(key, p);
    return p;
  }
  function hydrateImages(root) {
    root.querySelectorAll('img[data-img]:not([src])').forEach(async (img) => {
      const url = await imgUrl(img.dataset.img);
      if (url) img.src = url;
      else img.closest('.note-imgs') && img.remove();
    });
  }

  function colorClass(n) {
    return n.c ? ` c-${n.c.toLowerCase()}` : '';
  }

  function markRead(n) {
    if (!S.set.track || S.read.has(n.i)) return;
    S.read.add(n.i);
    saveReadSoon();
    renderStatus();
  }

  /** dir: next / prev（前後に送ったとき）、fade（並べ直したときなど）、none（動かさない） */
  function renderCard(dir = 'fade') {
    const total = S.order.length;
    if (!total) return;
    const idx = S.order[S.pos];
    const n = S.data.notes[idx];
    // 既読の印は表示してから付ける（「既読にする」ボタンの表示を正しくするため先に付ける）
    markRead(n);
    el.card.className = 'note note-big' + colorClass(n);
    el.card.innerHTML = noteHTML(n, true);
    hydrateImages(el.card);
    el.pagerPos.textContent = `${nf.format(S.pos + 1)} / ${nf.format(total)}`;
    $('#btn-prev').disabled = S.pos === 0;
    $('#btn-next').disabled = S.pos >= total - 1;
    window.scrollTo(0, 0);
    if (dir !== 'none' && !reduceMotion.matches && el.card.animate) {
      const from = dir === 'next' ? { opacity: 0, transform: 'translateX(18px)' }
        : dir === 'prev' ? { opacity: 0, transform: 'translateX(-18px)' }
          : { opacity: 0, transform: 'scale(.985)' };
      el.card.animate([from, { opacity: 1, transform: 'none' }], { duration: 240, easing: EASE });
    }
  }

  const GRID_STEP = 30; // 一度に描く枚数（多いと切り替えが重くなる。続きはスクロールで足す）
  let readObserver = null;
  const dwell = new Map();
  function gridCardHTML(k) {
    const n = S.data.notes[S.order[k]];
    if (S.set.view === 'tl') return postHTML(n, k);
    return `<article class="note${colorClass(n)}" data-k="${k}" tabindex="0">${noteHTML(n, false)}</article>`;
  }

  /**
   * タイムラインのアイコンの色：ラベルで決める（同じラベルならいつも同じ色）。
   * ラベルを名前順に並べた順番 i から、色相を黄金角（約 137.5°）ずつずらして決める。
   * ラベルが何個あっても色相がかぶらず、明るさも 3 段階で回すので、近い色相どうしも見分けやすい
   */
  let hueOf = new Map();
  function labelColor(name) {
    if (!hueOf.size && S.data) {
      [...S.data.labels].sort((a, b) => a.localeCompare(b, 'ja')).forEach((l, i) => {
        hueOf.set(l, { h: Math.round(((20 + i * 137.508) % 360) * 10) / 10, t: i % 3 }); // 小数 1 けたまで残して、数が多くてもかぶらない
      });
    }
    return hueOf.get(name) || { h: 0, t: 0 };
  }

  /** タイムラインのアイコンの文字：先頭の「_」や空白を飛ばした最初の 1 文字（英字は大文字に） */
  function avatarChar(name) {
    return [...(name.replace(/^[_\s]+/, '') || 'メ')][0].toUpperCase();
  }

  /** タイムラインのアイコン。ラベルがあれば、そのラベルの色（--h: 色相、t0〜t2: 明るさの段） */
  function avatarHTML(label, name) {
    if (!label) return `<div class="post-avatar" aria-hidden="true">${esc(avatarChar(name))}</div>`;
    const c = labelColor(label);
    return `<div class="post-avatar av t${c.t}" style="--h:${c.h}" aria-hidden="true">${esc(avatarChar(name))}</div>`;
  }

  /** タイムライン（SNS の投稿のような 1 列）の 1 件 */
  function postHTML(n, k) {
    // 名前・アイコンに使うラベル：「_」や空白だけのラベル（「__」など）は飛ばして、次のラベルを使う
    const label = (n.g || []).map((g) => S.data.labels[g]).find((l) => l && l.replace(/^[_\s]+/, '')) || '';
    const name = label || 'メモ';
    const f = n.f || 0;
    const state = [f & 1 ? 'ピン留め' : '', f & 2 ? 'アーカイブ' : '', f & 4 ? 'ゴミ箱' : ''].filter(Boolean)
      .map((t) => `<span class="post-state">${t}</span>`).join('');
    const parts = [];
    if (n.t) parts.push(`<h2 class="post-title">${rich(n.t)}</h2>`);
    if (n.b) parts.push(`<div class="note-body post-body">${rich(n.b)}</div>`);
    if (n.l) {
      const li = (x) => `<li class="${x[1] ? 'done' : ''}"><span class="box" aria-hidden="true">${x[1] ? '✓' : ''}</span><span>${rich(x[0])}</span></li>`;
      parts.push(`<ul class="note-list post-list">${n.l.filter((x) => !x[1]).concat(n.l.filter((x) => x[1])).map(li).join('')}</ul>`);
    }
    if (n.a) parts.push(`<div class="note-links">${n.a.map(([u, t]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(t || u)}</a>`).join('')}</div>`);
    if (n.im) {
      const ims = n.im.slice(0, 4);
      parts.push(`<div class="post-imgs note-imgs n${ims.length}">${ims.map((x) => `<img data-img="${esc(x)}" alt="">`).join('')}</div>`);
    }
    if (!n.t && !n.b && !n.l && !n.im) parts.push('<p class="note-blank">（空のメモ）</p>');
    const tags = n.g ? n.g.map((g) => `<span class="post-tag">#${esc(S.data.labels[g])}</span>`).join('') : '';
    const edited = n.ed && n.ed !== n.cr ? `<span>編集 ${fmtDate(n.ed)}</span>` : '';
    const readMark = S.set.track ? readDotHTML(n) : '';
    return `<article class="post" data-k="${k}" tabindex="0">
      ${avatarHTML(label, name)}
      <div class="post-main">
        <header class="post-head"><b class="post-name">${esc(name)}</b><span class="post-date">${fmtDate(n.cr)}</span>${state}</header>
        ${parts.join('')}
        ${tags ? `<div class="post-tags">${tags}</div>` : ''}
        <footer class="note-meta post-foot">${edited}${readMark}</footer>
      </div>
    </article>`;
  }
  function gridAppend(upto) {
    const end = Math.min(upto, S.order.length);
    if (S.gridCount >= end) return;
    const html = [];
    for (let k = S.gridCount; k < end; k++) html.push(gridCardHTML(k));
    const tmp = document.createElement('div');
    tmp.innerHTML = html.join('');
    const nodes = [...tmp.children];
    el.grid.append(...nodes);
    nodes.forEach((node, j) => {
      node.style.animationDelay = `${Math.min(j, 12) * 25}ms`;
      hydrateImages(node);
      if (readObserver) readObserver.observe(node);
    });
    S.gridCount = end;
  }
  function renderGrid() {
    el.grid.innerHTML = '';
    const tl = S.set.view === 'tl';
    // タイムラインは見せ始める位置から描き、上（新しい方）はスクロールで足す
    S.gridStart = tl ? S.tlStart || 0 : 0;
    S.gridCount = S.gridStart;
    prependGen++;
    dwell.forEach((t) => clearTimeout(t));
    dwell.clear();
    if (readObserver) readObserver.disconnect();
    readObserver = S.set.track
      ? new IntersectionObserver((ents) => {
        // 1 秒以上、半分以上見えていたら既読
        for (const e of ents) {
          const k = +e.target.dataset.k;
          if (e.isIntersecting) {
            if (!dwell.has(k)) {
              dwell.set(k, setTimeout(() => {
                dwell.delete(k);
                const n = S.data.notes[S.order[k]];
                if (!S.read.has(n.i)) {
                  markRead(n);
                  // 印はもう置いてあるので、見えるようにするだけ（場所は変わらず、ずれない）
                  const dot = e.target.querySelector('.read-dot');
                  if (dot) dot.classList.remove('is-off');
                }
              }, 1000));
            }
          } else if (dwell.has(k)) {
            clearTimeout(dwell.get(k));
            dwell.delete(k);
          }
        }
      }, { threshold: 0.5 })
      : null;
    if (tl) {
      gridAppend(S.gridStart + GRID_STEP);
      window.scrollTo(0, 0);
      checkTop();
    } else {
      gridAppend(Math.max(GRID_STEP, Math.ceil((S.pos + 1) / GRID_STEP) * GRID_STEP));
    }
  }

  const TOP_MARGIN = 1600; // 上の端からこの距離まで近づいたら、上に足しておく
  let prepending = false;
  let prependGen = 0; // 描き直すたびに増やす（待っている間に描き直されたら、足すのをやめる）
  /**
   * タイムラインの上（新しい方）に足す。
   * 画像を読み終えて高さが決まってから入れ、入れた分だけスクロールをずらして、見ている場所を動かさない
   * （あとから画像が読み込まれると、上が伸びて見ている場所が跳ねるため）
   */
  async function gridPrepend() {
    if (prepending || !(S.gridStart > 0) || S.set.view !== 'tl') return;
    prepending = true;
    const gen = prependGen;
    const start = Math.max(0, S.gridStart - GRID_STEP);
    const html = [];
    for (let k = start; k < S.gridStart; k++) html.push(gridCardHTML(k));
    const tmp = document.createElement('div');
    tmp.innerHTML = html.join('');
    await Promise.all([...tmp.querySelectorAll('img[data-img]')].map(async (img) => {
      const url = await imgUrl(img.dataset.img);
      if (!url) { img.remove(); return; }
      img.src = url;
      await img.decode().catch(() => {});
    }));
    prepending = false;
    if (gen !== prependGen) return;
    const nodes = [...tmp.children];
    const first = el.grid.firstElementChild;
    const before = first ? first.offsetTop : 0;
    el.grid.prepend(...nodes);
    if (first) window.scrollBy(0, first.offsetTop - before);
    nodes.forEach((node) => {
      node.style.animation = 'none'; // 画面の外に入るので、出てくる動きはいらない
      if (readObserver) readObserver.observe(node);
    });
    S.gridStart = start;
    checkTop();
  }
  /** 上の端がまだ近ければ、続けて足す（IntersectionObserver は出入りのときしか知らせないため） */
  function checkTop() {
    if (S.gridStart > 0 && S.set.view === 'tl' && el.sentinelTop.getBoundingClientRect().bottom > -TOP_MARGIN) {
      requestAnimationFrame(gridPrepend);
    }
  }

  function renderStatus() {
    const total = S.data.notes.length;
    const shown = S.order.length;
    let t = `${nf.format(shown)} 件`;
    if (shown !== total) t += `（全 ${nf.format(total)} 件中）`;
    if (S.set.track) {
      let unread = 0;
      for (const k of S.order) if (!S.read.has(S.data.notes[k].i)) unread++;
      t += ` ・ 未読 ${nf.format(unread)} 件`;
    }
    el.status.textContent = t;
    const fc = filterCount();
    el.filterBadge.hidden = !fc;
    el.filterBadge.textContent = fc;
  }

  function renderAll() {
    const v = S.set.view;
    const has = S.order.length > 0;
    el.vCard.hidden = !(v === 'card' && has);
    el.vGrid.hidden = !(v !== 'card' && has);
    el.grid.classList.toggle('tl', v === 'tl');
    el.pager.hidden = !(v === 'card' && has);
    el.empty.hidden = has;
    document.body.classList.toggle('mode-card', v === 'card');
    $$('.seg [data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === v)));
    document.body.classList.toggle('track-off', !S.set.track);
    renderStatus();
    if (!has) return;
    if (v === 'card') renderCard();
    else renderGrid();
  }

  function go(delta) {
    const np = Math.max(0, Math.min(S.order.length - 1, S.pos + delta));
    if (np === S.pos) return;
    S.pos = np;
    renderCard(delta > 0 ? 'next' : 'prev');
  }

  function setView(v, focusPos) {
    if (S.set.view === v) return;
    S.set.view = v;
    // タイムラインに切り替えたときは、作成した年の「はじめ」だけをランダムな年にし、新しい順で並べる
    if (v === 'tl') startTimeline();
    saveSettings();
    // 先にボタンの粒を動かし、描き直しは次の描画のあとに回す（押した手ごたえを先に返す）
    $$('.seg [data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === v)));
    viewFocus = focusPos;
    afterPaint(v === 'tl' ? rebuild : applyView);
  }
  /**
   * タイムラインの始め方：開くたびに違う時期から読めるよう、見せ始める時点をランダムに選ぶ。
   * 年をランダムに選び、その年のメモを 1 件ランダムに選んで、そこから見せる（新しい順）。
   * 年で絞り込みはしないので、下へは古い方、上へは新しい方へ、どちらにもスクロールしていける
   * （日付をランダムに選ぶと、メモのない時期に当たって空になることがあるため、メモから選ぶ）
   */
  function startTimeline() {
    const { notes } = S.data;
    const ys = [...new Set(S.years.filter(Boolean))];
    if (ys.length) {
      const y = ys[Math.floor(Math.random() * ys.length)];
      const inYear = [];
      for (let i = 0; i < notes.length; i++) if (S.years[i] === y) inYear.push(i);
      S.set.yearFrom = '';
      S.set.yearTo = '';
      S.set.tlAt = notes[inYear[Math.floor(Math.random() * inYear.length)]].cr || 0;
    }
    S.set.shuffle = false;
    S.set.sort = 'crNew';
    syncFilterUI();
  }
  let viewFocus = false;
  function applyView() {
    renderAll();
    if (S.set.view !== 'card' && viewFocus && S.pos > 0) {
      const node = el.grid.querySelector(`[data-k="${S.pos}"]`);
      if (node) node.scrollIntoView({ block: 'center' });
    }
  }

  /**
   * 重い処理を、ボタンの見た目が変わった画面を一度描いてから動かす。
   * 続けて押されたときは、最後の 1 回だけ動かす
   */
  const paintJobs = new Map(); // 処理ごとに、最後に頼まれた番号
  function afterPaint(fn) {
    const id = (paintJobs.get(fn) || 0) + 1;
    paintJobs.set(fn, id);
    requestAnimationFrame(() => setTimeout(() => { if (paintJobs.get(fn) === id) fn(); }, 0));
  }

  // ---------- 絞り込みパネル ----------
  function syncFilterUI() {
    const s = S.set;
    $$('[data-state]').forEach((c) => { c.checked = !!s.states[c.dataset.state]; });
    el.fPinned.checked = s.pinnedOnly;
    s.labels = s.labels.filter((name) => S.data.labels.includes(name)); // もう無いラベルは外す
    $$('#f-labels .chip').forEach((c) => {
      const on = c.hasAttribute('data-nolabel') ? s.noLabel : s.labels.includes(c.dataset.label);
      c.setAttribute('aria-pressed', String(on));
    });
    $$('#f-label-mode [data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === s.labelMode)));
    el.fYearFrom.value = s.yearFrom;
    el.fYearTo.value = s.yearTo;
    el.fKind.value = s.kind;
    el.fRead.value = s.readMode;
    el.optTrack.checked = s.track;
    el.q.value = s.q;
    syncSortUI();
  }
  function syncSortUI() {
    const s = S.set;
    $('#btn-shuffle').setAttribute('aria-pressed', String(s.shuffle));
    $$('#f-sort-dir [data-dir]').forEach((b) => b.setAttribute('aria-pressed', String(!s.shuffle && s.sort.endsWith(b.dataset.dir))));
  }
  function readFilterUI() {
    const s = S.set;
    $$('[data-state]').forEach((c) => { s.states[c.dataset.state] = c.checked; });
    s.pinnedOnly = el.fPinned.checked;
    s.labels = $$('#f-labels .chip[data-label][aria-pressed="true"]').map((c) => c.dataset.label);
    s.noLabel = !!$('#f-labels .chip[data-nolabel][aria-pressed="true"]');
    const mode = $('#f-label-mode [aria-pressed="true"]');
    s.labelMode = mode ? mode.dataset.mode : 'any';
    s.yearFrom = el.fYearFrom.value;
    s.yearTo = el.fYearTo.value;
    if (s.yearFrom && s.yearTo && +s.yearFrom > +s.yearTo) {
      [s.yearFrom, s.yearTo] = [s.yearTo, s.yearFrom];
      el.fYearFrom.value = s.yearFrom;
      el.fYearTo.value = s.yearTo;
    }
    s.kind = el.fKind.value;
    s.readMode = el.fRead.value;
    saveSettings();
    rebuild();
  }

  /** シャッフルのオン・オフ。on を省くと切り替え。オンにするたびに混ぜ直す */
  function setShuffle(on = !S.set.shuffle) {
    S.set.shuffle = on;
    saveSettings();
    syncSortUI();
    afterPaint(rebuild);
  }
  /** 作成日の順の選択（選ぶとシャッフルはオフになる） */
  function setSort(dir) {
    S.set.sort = 'cr' + dir;
    setShuffle(false);
  }

  /**
   * 絞り込みのパネル（ヘッダーの下に浮かぶ）を開け閉めする。
   * 動かすのは transform と opacity だけ（高さを動かすと毎コマ並べ直しが走り、iPad で引っかかる）。
   * force: true / false で開く・閉じるを決める。省くと切り替え
   */
  function toggleFilter(force) {
    const f = el.filter;
    const isOpen = !f.hidden && f.dataset.closing !== '1';
    const open = typeof force === 'boolean' ? force : !isOpen;
    if (open === isOpen) return;
    el.btnFilter.setAttribute('aria-expanded', String(open));
    if (f._anim) f._anim.cancel();
    if (open) {
      // 画面の下端までに収める（はみ出す分はパネルの中でスクロール）
      f.hidden = false;
      const top = el.bar.getBoundingClientRect().bottom + 8;
      f.style.maxHeight = Math.max(200, window.innerHeight - top - 16) + 'px';
    }
    if (reduceMotion.matches || !f.animate) { f.hidden = !open; return; }
    f.dataset.closing = open ? '' : '1';
    const shut = { opacity: 0, transform: 'translateY(-10px) scale(.97)' };
    const full = { opacity: 1, transform: 'none' };
    const a = f.animate(open ? [shut, full] : [full, shut], {
      duration: open ? 240 : 160, easing: open ? 'cubic-bezier(.2, .9, .3, 1)' : 'ease-in',
    });
    f._anim = a;
    const done = () => { f._anim = null; f.dataset.closing = ''; };
    a.onfinish = () => { if (!open) f.hidden = true; done(); };
    a.oncancel = done;
  }

  // ---------- 画面の明るさ ----------
  // 最初の色は index.html の head の中で決めている（開いた瞬間に違う色が見えないように）
  function applyScheme() {
    const s = S.set.scheme;
    const dark = s === 'dark' || (s !== 'light' && systemDark.matches);
    document.documentElement.dataset.scheme = dark ? 'dark' : 'light';
    const meta = $('meta[name="theme-color"]');
    if (meta) meta.content = dark ? '#1c1c1e' : '#f6f5f1';
    $$('#opt-scheme [data-sch]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sch === s)));
  }

  // ---------- 背景の写真の出どころ ----------
  // index.html の head で選んだ番号（data-bg）から、作者と元のページ（Unsplash）を出す。
  // 一覧は index.html に埋め込んである（#bg-credits）。別のファイルを読みに行くと、
  // iPad のホーム画面のアプリで読み込めないことがあったため
  function showBgCredit() {
    const info = $('#menu-bg');
    try {
      const pick = +document.documentElement.dataset.bg;
      const list = JSON.parse($('#bg-credits').textContent);
      const c = list[pick - 1];
      if (!c) {
        info.textContent = `開くたびに変わります（Unsplash の写真）※写真 ${pick} の情報が見つかりません`;
        return;
      }
      const a = $('#btn-bg');
      a.href = c.url;
      a.hidden = false;
      info.textContent = `撮影：${c.author}（開くたびに変わります）`;
    } catch (e) {
      // 出せない理由を書いておく（原因を追いやすくするため）
      info.textContent = `開くたびに変わります（Unsplash の写真）※写真の情報を読み込めませんでした（${e.message}）`;
    }
  }

  // ---------- テーマカラー ----------
  function applyTheme() {
    const t = THEMES.find((x) => x.id === S.set.theme) || THEMES[0];
    const root = document.documentElement.style;
    root.setProperty('--t-light', t.light);
    root.setProperty('--t-dark', t.dark);
    root.setProperty('--t-fg', t.fg || '#ffffff');
    $$('#opt-theme [data-theme]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.theme === t.id)));
    $('#opt-theme-name').textContent = t.name;
  }
  function renderThemeOptions() {
    el.optTheme.innerHTML = THEMES.map((t) => `<button type="button" class="swatch" data-theme="${t.id}" style="--sw-l:${t.light};--sw-d:${t.dark}" aria-label="${t.name}" title="${t.name}" aria-pressed="false"></button>`).join('');
  }

  // ---------- 画面の切り替え ----------
  function showImport(canCancel) {
    el.loading.hidden = true;
    el.bar.hidden = true;
    el.vCard.hidden = el.vGrid.hidden = el.pager.hidden = el.empty.hidden = true;
    el.vImport.hidden = false;
    $('#btn-import-cancel').hidden = !canCancel;
    document.body.classList.add('mode-import');
  }

  function start(data, fresh) {
    prepare(data);
    el.loading.hidden = true;
    el.vImport.hidden = true;
    document.body.classList.remove('mode-import');
    el.bar.hidden = false;
    syncFilterUI();
    rebuild();
  }

  function updateMenuInfo() {
    if (!S.data) return;
    const d = new Date(S.data.importedAt);
    $('#menu-data').textContent = `メモ ${nf.format(S.data.notes.length)} 件・画像 ${nf.format(S.data.imgCount || 0)} 枚（${d.toLocaleDateString('ja-JP')} に取り込み）`;
    const ids = new Set(S.data.notes.map((n) => n.i));
    let r = 0;
    S.read.forEach((id) => { if (ids.has(id)) r++; });
    $('#menu-read').textContent = `既読 ${nf.format(r)} 件 / ${nf.format(S.data.notes.length)} 件`;
  }

  // ---------- イベント ----------
  function bind() {
    $('#imp-zip').addEventListener('change', (e) => e.target.files.length && runImport([...e.target.files]));
    $('#imp-dir').addEventListener('change', (e) => e.target.files.length && runImport([...e.target.files]));
    $('#btn-import-cancel').addEventListener('click', () => start(S.data, false));

    $('#btn-shuffle').addEventListener('click', () => setShuffle());
    $('#f-sort-dir').addEventListener('click', (e) => { const b = e.target.closest('[data-dir]'); if (b) setSort(b.dataset.dir); });
    $('#btn-prev').addEventListener('click', () => go(-1));
    $('#btn-next').addEventListener('click', () => go(1));
    $$('.seg [data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view, true)));

    el.btnFilter.addEventListener('click', () => toggleFilter());
    // パネルの外を触ったら閉じる
    document.addEventListener('pointerdown', (e) => {
      if (el.filter.hidden || el.filter.contains(e.target) || el.btnFilter.contains(e.target)) return;
      toggleFilter(false);
    });
    // 向きを変えたときなど、パネルの高さを画面に合わせ直す
    window.addEventListener('resize', () => {
      if (el.filter.hidden) return;
      const top = el.bar.getBoundingClientRect().bottom + 8;
      el.filter.style.maxHeight = Math.max(200, window.innerHeight - top - 16) + 'px';
    });
    el.filter.addEventListener('change', readFilterUI);
    el.fLabels.addEventListener('click', (e) => {
      const c = e.target.closest('.chip');
      if (!c) return;
      c.setAttribute('aria-pressed', String(c.getAttribute('aria-pressed') !== 'true'));
      readFilterUI();
    });
    el.fLabelMode.addEventListener('click', (e) => {
      const b = e.target.closest('[data-mode]');
      if (!b) return;
      $$('#f-label-mode [data-mode]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      readFilterUI();
    });
    el.optTheme.addEventListener('click', (e) => {
      const b = e.target.closest('[data-theme]');
      if (!b) return;
      S.set.theme = b.dataset.theme;
      saveSettings();
      applyTheme();
    });
    $('#btn-filter-reset').addEventListener('click', () => {
      const keep = { view: S.set.view, track: S.set.track, q: S.set.q, theme: S.set.theme, sort: S.set.sort, shuffle: S.set.shuffle, scheme: S.set.scheme };
      S.set = { ...DEFAULTS, states: { ...DEFAULTS.states }, ...keep };
      saveSettings();
      syncFilterUI();
      rebuild();
    });

    let qTimer = 0;
    el.q.addEventListener('input', () => {
      clearTimeout(qTimer);
      qTimer = setTimeout(() => {
        S.set.q = el.q.value;
        saveSettings();
        rebuild();
      }, 300);
    });
    el.q.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') el.q.blur();
      if (e.key === 'Escape') { el.q.value = ''; el.q.dispatchEvent(new Event('input')); el.q.blur(); }
    });

    // グリッド：タップでカード表示へ
    el.grid.addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      const node = e.target.closest('[data-k]');
      if (!node) return;
      S.pos = +node.dataset.k;
      setView('card');
    });
    el.grid.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.dataset.k) e.target.click();
    });
    new IntersectionObserver((ents) => {
      if (ents.some((x) => x.isIntersecting) && S.set.view !== 'card') gridAppend(S.gridCount + GRID_STEP);
    }, { rootMargin: '1200px' }).observe(el.sentinel);
    // タイムライン：上の端に近づいたら、新しい方のメモを上に足す
    new IntersectionObserver((ents) => {
      if (ents.some((x) => x.isIntersecting)) gridPrepend();
    }, { rootMargin: `${TOP_MARGIN}px 0px` }).observe(el.sentinelTop);

    // カード：既読の切り替え
    el.card.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act="toggle-read"]');
      if (!b) return;
      const n = S.data.notes[S.order[S.pos]];
      if (S.read.has(n.i)) S.read.delete(n.i);
      else S.read.add(n.i);
      saveReadSoon();
      b.textContent = S.read.has(n.i) ? '未読に戻す' : '既読にする';
      renderStatus();
    });

    // iPad の Safari は、touchstart を受け取る要素がないとタッチ中に :active の見た目を出さない
    document.addEventListener('touchstart', () => {}, { passive: true });

    // 画面の明るさ
    $('#opt-scheme').addEventListener('click', (e) => {
      const b = e.target.closest('[data-sch]');
      if (!b) return;
      S.set.scheme = b.dataset.sch;
      saveSettings();
      applyScheme();
    });
    systemDark.addEventListener('change', () => { if (S.set.scheme === 'auto') applyScheme(); });

    // キーボード
    document.addEventListener('keydown', (e) => {
      if (!S.data || !el.vImport.hidden || el.menu.open || isTyping() || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key;
      if (S.set.view === 'card' && (k === 'ArrowRight' || k === 'j' || (k === ' ' && !e.shiftKey))) { e.preventDefault(); go(1); }
      else if (S.set.view === 'card' && (k === 'ArrowLeft' || k === 'k' || (k === ' ' && e.shiftKey))) { e.preventDefault(); go(-1); }
      else if (k === 's' || k === 'S') setShuffle(true); // オンのときは混ぜ直す
      else if (k === 'g' || k === 'G') setView(VIEWS[(VIEWS.indexOf(S.set.view) + 1) % VIEWS.length], true);
      else if (k === '/') { e.preventDefault(); el.q.focus(); }
    });

    // 設定
    $('#btn-menu').addEventListener('click', () => {
      updateMenuInfo();
      if ($('#btn-bg').hidden) showBgCredit(); // 起動時に取れなかったときは、開いたときにもう一度
      el.menu.showModal();
    });
    el.menu.addEventListener('click', (e) => { if (e.target === el.menu) el.menu.close(); });
    el.optTrack.addEventListener('change', () => {
      S.set.track = el.optTrack.checked;
      saveSettings();
      rebuild();
    });
    $('#btn-read-reset').addEventListener('click', () => {
      if (!confirm('既読の記録をすべて消しますか？')) return;
      S.read.clear();
      localStorage.removeItem(LS_READ);
      updateMenuInfo();
      rebuild();
    });
    $('#btn-reimport').addEventListener('click', () => {
      el.menu.close();
      showImport(true);
    });
    $('#btn-delete').addEventListener('click', async () => {
      if (!confirm('この端末に保存したメモと画像、既読の記録を削除しますか？（元の Keep には影響しません）')) return;
      await clearAll();
      localStorage.removeItem(LS_READ);
      S.read.clear();
      S.data = null;
      el.menu.close();
      showImport(false);
    });
  }

  // ---------- 起動 ----------
  async function boot() {
    $$('.version').forEach((x) => { x.textContent = `バージョン ${VERSION}`; });
    renderThemeOptions();
    applyTheme();
    applyScheme();
    showBgCredit();
    if (!/iPad|iPhone|Android|Mobile/.test(navigator.userAgent) && !(navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent))) {
      document.body.classList.add('is-desktop');
    }
    bind();
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
    try {
      const data = await kvGet('data');
      if (data && data.notes && data.notes.length) start(data, false);
      else showImport(false);
    } catch (e) {
      console.error(e);
      showImport(false);
      $('#imp-error').textContent = `保存領域を開けませんでした：${e.message || e}（プライベートブラウズでは使えません）`;
      $('#imp-error').hidden = false;
    }
  }
  boot();
})();
