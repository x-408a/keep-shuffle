/*
 * 最小限の ZIP 読み取り。
 * ファイル全体をメモリに載せず、File.slice で必要な部分だけ読む（数 GB の zip でも動く）。
 * 対応: 無圧縮(0) / deflate(8)、ZIP64、UTF-8 のファイル名。
 */
const Zip = (() => {
  const td = new TextDecoder('utf-8');

  async function bytes(blob, start, end) {
    return new Uint8Array(await blob.slice(start, end).arrayBuffer());
  }
  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
  const u64 = (b, o) => u32(b, o) + u32(b, o + 4) * 0x100000000;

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

  /** 1 ファイル分を展開して Blob で返す */
  async function blob(file, entry, type = '') {
    let raw;
    if (entry.compSize < 4 * 1024 * 1024) {
      // 小さいファイルは、ヘッダーと中身をまとめて 1 回で読む
      const end = Math.min(file.size, entry.offset + 30 + entry.hint + 512 + entry.compSize);
      let b = await bytes(file, entry.offset, end);
      if (u32(b, 0) !== 0x04034b50) throw new Error(`${entry.name} が読めません`);
      const s = 30 + u16(b, 26) + u16(b, 28);
      if (s + entry.compSize > b.length) b = await bytes(file, entry.offset, entry.offset + s + entry.compSize);
      raw = new Blob([b.subarray(s, s + entry.compSize)]);
    } else {
      const h = await bytes(file, entry.offset, entry.offset + 30);
      if (u32(h, 0) !== 0x04034b50) throw new Error(`${entry.name} が読めません`);
      const start = entry.offset + 30 + u16(h, 26) + u16(h, 28);
      raw = file.slice(start, start + entry.compSize);
    }
    if (entry.method === 0) return new Blob([raw], { type });
    if (entry.method === 8) {
      const out = await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
      return new Blob([out], { type });
    }
    throw new Error(`${entry.name} は未対応の圧縮形式です（${entry.method}）`);
  }

  return { list, blob };
})();
