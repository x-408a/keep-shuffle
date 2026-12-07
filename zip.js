/*
 * 最小限の ZIP 読み取り。
 * ファイル全体をメモリに載せず、File.slice で必要な部分だけ読む（数 GB の zip でも動く）。
 * 対応: 無圧縮(0) / deflate(8)、ZIP64、UTF-8 のファイル名。
 *
 * iPad の Safari はページが使えるメモリが少なく、1 件ごとに Blob やストリームを作ると
 * 数万件で上限を超えてページが落ちる。そのため、
 *   - 小さいファイル（メモの JSON）は、zip を数 MB ずつまとめて読み、JS の inflate で展開する
 *   - 大きいファイル（画像）は 1 件ずつ読み、Blob を作らずに展開する
 */
const Zip = (() => {
  const td = new TextDecoder('utf-8');

  async function bytes(blob, start, end) {
    return new Uint8Array(await blob.slice(start, end).arrayBuffer());
  }
  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
  const u64 = (b, o) => u32(b, o) + u32(b, o + 4) * 0x100000000;

  // ---------- inflate（RFC 1951 の raw deflate を展開する） ----------
  const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const CLORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

  /** 符号長の並びから、正規ハフマン符号の表（長さごとの個数と、並べた記号）を作る */
  function huff(lengths, n) {
    const counts = new Uint16Array(16);
    const offs = new Uint16Array(16);
    const symbols = new Uint16Array(n);
    for (let i = 0; i < n; i++) counts[lengths[i]]++;
    counts[0] = 0;
    for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + counts[i - 1];
    for (let i = 0; i < n; i++) if (lengths[i]) symbols[offs[lengths[i]]++] = i;
    return { counts, symbols };
  }
  const FIXED_L = (() => {
    const l = new Uint8Array(288);
    l.fill(8, 0, 144); l.fill(9, 144, 256); l.fill(7, 256, 280); l.fill(8, 280, 288);
    return huff(l, 288);
  })();
  const FIXED_D = huff(new Uint8Array(30).fill(5), 30);

  function inflateRaw(src, outSize) {
    let out = new Uint8Array(outSize > 0 ? outSize : Math.max(1024, src.length * 4));
    let op = 0;
    let ip = 0;
    let bitbuf = 0;
    let bitcnt = 0; // 常に 8 未満に保つ
    const bad = () => new Error('zip のデータが壊れています');

    function bits(n) {
      while (bitcnt < n) {
        if (ip >= src.length) throw bad();
        bitbuf |= src[ip++] << bitcnt;
        bitcnt += 8;
      }
      const v = bitbuf & ((1 << n) - 1);
      bitbuf >>>= n;
      bitcnt -= n;
      return v;
    }
    function decode(h) {
      const counts = h.counts;
      let code = 0, first = 0, index = 0;
      for (let len = 1; len < 16; len++) {
        if (bitcnt === 0) {
          if (ip >= src.length) throw bad();
          bitbuf = src[ip++];
          bitcnt = 8;
        }
        code |= bitbuf & 1;
        bitbuf >>>= 1;
        bitcnt--;
        const count = counts[len];
        if (code - count < first) return h.symbols[index + (code - first)];
        index += count;
        first = (first + count) << 1;
        code <<= 1;
      }
      throw bad();
    }
    function ensure(n) {
      if (op + n <= out.length) return;
      const next = new Uint8Array(Math.max(out.length * 2, op + n));
      next.set(out.subarray(0, op));
      out = next;
    }

    let last = 0;
    do {
      last = bits(1);
      const type = bits(2);
      if (type === 0) {
        // 無圧縮ブロック：バイト境界までの残りビットを捨てる
        bitbuf = 0;
        bitcnt = 0;
        if (ip + 4 > src.length) throw bad();
        const len = src[ip] | (src[ip + 1] << 8);
        ip += 4;
        if (ip + len > src.length) throw bad();
        ensure(len);
        out.set(src.subarray(ip, ip + len), op);
        op += len;
        ip += len;
      } else if (type === 1 || type === 2) {
        let lt = FIXED_L;
        let dt = FIXED_D;
        if (type === 2) {
          const hlit = bits(5) + 257;
          const hdist = bits(5) + 1;
          const hclen = bits(4) + 4;
          const cl = new Uint8Array(19);
          for (let i = 0; i < hclen; i++) cl[CLORDER[i]] = bits(3);
          const clt = huff(cl, 19);
          const total = hlit + hdist;
          const lens = new Uint8Array(total);
          for (let i = 0; i < total;) {
            const sym = decode(clt);
            if (sym < 16) {
              lens[i++] = sym;
              continue;
            }
            let rep;
            let val = 0;
            if (sym === 16) {
              if (i === 0) throw bad();
              val = lens[i - 1];
              rep = 3 + bits(2);
            } else if (sym === 17) {
              rep = 3 + bits(3);
            } else {
              rep = 11 + bits(7);
            }
            if (i + rep > total) throw bad();
            while (rep--) lens[i++] = val;
          }
          lt = huff(lens.subarray(0, hlit), hlit);
          dt = huff(lens.subarray(hlit), hdist);
        }
        for (;;) {
          let sym = decode(lt);
          if (sym < 256) {
            if (op >= out.length) ensure(1);
            out[op++] = sym;
          } else if (sym === 256) {
            break;
          } else {
            sym -= 257;
            if (sym >= 29) throw bad();
            const len = LBASE[sym] + bits(LEXT[sym]);
            const ds = decode(dt);
            if (ds >= 30) throw bad();
            const dist = DBASE[ds] + bits(DEXT[ds]);
            if (dist > op) throw bad();
            ensure(len);
            for (let k = 0; k < len; k++, op++) out[op] = out[op - dist];
          }
        }
      } else {
        throw bad();
      }
    } while (!last);
    return op === out.length ? out : out.subarray(0, op);
  }

  // ---------- 一覧 ----------
  /** zip の中のファイル一覧 */
  async function list(file) {
    const size = file.size;
    const tailLen = Math.min(size, 65535 + 22 + 20);
    const tailStart = size - tailLen;
    const tail = await bytes(file, tailStart, size);

    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error(`${file.name} は zip として読めません`);

    let count = u16(tail, eocd + 10);
    let cdSize = u32(tail, eocd + 12);
    let cdOffset = u32(tail, eocd + 16);

    // ZIP64
    const loc = eocd - 20;
    if (loc >= 0 && u32(tail, loc) === 0x07064b50) {
      const off = u64(tail, loc + 8);
      const e = await bytes(file, off, off + 56);
      if (u32(e, 0) === 0x06064b50) {
        count = u64(e, 32);
        cdSize = u64(e, 40);
        cdOffset = u64(e, 48);
      }
    }

    const cd = await bytes(file, cdOffset, cdOffset + cdSize);
    const entries = [];
    let p = 0;
    for (let n = 0; n < count && p + 46 <= cd.length; n++) {
      if (u32(cd, p) !== 0x02014b50) break;
      const method = u16(cd, p + 10);
      let compSize = u32(cd, p + 20);
      let rawSize = u32(cd, p + 24);
      const nameLen = u16(cd, p + 28);
      const extraLen = u16(cd, p + 30);
      const commentLen = u16(cd, p + 32);
      let offset = u32(cd, p + 42);
      const name = td.decode(cd.subarray(p + 46, p + 46 + nameLen));

      let q = p + 46 + nameLen;
      const qEnd = q + extraLen;
      while (q + 4 <= qEnd) {
        const id = u16(cd, q);
        const len = u16(cd, q + 2);
        if (id === 0x0001) {
          let r = q + 4;
          if (rawSize === 0xffffffff) { rawSize = u64(cd, r); r += 8; }
          if (compSize === 0xffffffff) { compSize = u64(cd, r); r += 8; }
          if (offset === 0xffffffff) { offset = u64(cd, r); r += 8; }
        }
        q += 4 + len;
      }

      if (!name.endsWith('/')) {
        entries.push({ name, method, compSize, size: rawSize, offset, hint: nameLen + extraLen });
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  // ---------- 展開 ----------
  function unpack(entry, data) {
    if (entry.method === 0) return data.slice();
    if (entry.method === 8) return inflateRaw(data, entry.size);
    throw new Error(`${entry.name} は未対応の圧縮形式です（${entry.method}）`);
  }
  const SPAN = (e) => 30 + e.hint + 512 + e.compSize; // ローカルヘッダーを含めた、だいたいの長さ

  /**
   * 小さいファイルをまとめて展開する。zip を chunk バイトずつ読み、1 件ごとに fn(entry, Uint8Array) を呼ぶ。
   * fn の中で中身を使い終えること（呼び出しのあとは手放す）。
   */
  async function each(file, entries, fn, chunk = 4 * 1024 * 1024) {
    const list = [...entries].sort((a, b) => a.offset - b.offset);
    for (let i = 0; i < list.length;) {
      const start = list[i].offset;
      let j = i;
      let end = start + SPAN(list[i]);
      while (j + 1 < list.length && list[j + 1].offset + SPAN(list[j + 1]) - start <= chunk) {
        j++;
        end = Math.max(end, list[j].offset + SPAN(list[j]));
      }
      const buf = await bytes(file, start, Math.min(end, file.size));
      for (let k = i; k <= j; k++) {
        const e = list[k];
        let out = null;
        try {
          const h = e.offset - start;
          if (u32(buf, h) !== 0x04034b50) throw new Error(`${e.name} が読めません`);
          const s = h + 30 + u16(buf, h + 26) + u16(buf, h + 28);
          const data = s + e.compSize <= buf.length ? buf.subarray(s, s + e.compSize) : await read(file, e, true);
          out = unpack(e, data);
        } catch (err) {
          out = err;
        }
        fn(e, out);
      }
      i = j + 1;
      // 画面の更新とメモリの片付けの時間をとる
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  /** 1 件を読む（raw=true なら展開前のデータ） */
  async function read(file, entry, raw = false) {
    const h = await bytes(file, entry.offset, entry.offset + 30);
    if (u32(h, 0) !== 0x04034b50) throw new Error(`${entry.name} が読めません`);
    const s = entry.offset + 30 + u16(h, 26) + u16(h, 28);
    const data = await bytes(file, s, s + entry.compSize);
    if (raw || entry.method === 0) return data;
    if (entry.method !== 8) return unpack(entry, data);
    if (typeof DecompressionStream === 'undefined') return inflateRaw(data, entry.size);
    // 大きいファイルはブラウザの展開機能で。Blob や Response を作らずにストリームで読む
    const stream = new ReadableStream({
      start(c) { c.enqueue(data); c.close(); },
    }).pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader();
    const out = new Uint8Array(entry.size);
    let op = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (op + value.length > out.length) throw new Error(`${entry.name} のサイズが合いません`);
      out.set(value, op);
      op += value.length;
    }
    return op === out.length ? out : out.subarray(0, op);
  }

  return { list, each, read, inflateRaw };
})();
