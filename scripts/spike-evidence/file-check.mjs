#!/usr/bin/env node
import { openSync, readSync, writeSync, ftruncateSync, closeSync, statSync, realpathSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, isAbsolute, sep } from "node:path";
import assert from "node:assert/strict";
// Non-ISO header scans are bounded to 16 MiB; later metadata is unknown.
const LIMIT = 16 * 1024 * 1024;
const text = (b, start, end) => b.toString("ascii", start, end);
function mp4Duration(b) {
  const version = b[0];
  if (version !== 0 && version !== 1) return;
  const offset = version === 1 ? 20 : 12, length = version === 1 ? 12 : 8;
  if (offset + length > b.length) return;
  const scale = b.readUInt32BE(offset);
  const duration = version === 1 ? Number(b.readBigUInt64BE(offset + 4)) : b.readUInt32BE(offset + 4);
  if (scale && duration !== (version === 1 ? Number(0xffffffffffffffffn) : 0xffffffff)) return duration / scale;
}
function vint(b, p, id = false) {
  if (p >= b.length || !b[p]) return;
  let mask = 0x80, length = 1;
  while (!(b[p] & mask)) { mask >>= 1; length++; }
  if (p + length > b.length || (id && length > 4)) return;
  let value = id ? b[p] : b[p] & (mask - 1);
  for (let i = 1; i < length; i++) value = value * 256 + b[p + i];
  return [value, length, !id && value === 2 ** (7 * length) - 1];
}
function elements(b, start, end, visit) {
  for (let p = start; p < end;) {
    const id = vint(b, p, true); if (!id) break; const size = vint(b, p + id[1]); if (!size) break;
    const data = p + id[1] + size[1];
    const next = size[2] || (id[0] === 0x18538067 && data + size[0] > end) ? end : data + size[0];
    if (next > end || next < data) break;
    visit(id[0], data, next);
    p = next;
  }
}
function webmDuration(b) {
  let duration, scale = 1000000;
  elements(b, 0, b.length, (id, start, end) => {
    if (id !== 0x18538067) return;
    elements(b, start, end, (child, a, z) => {
      if (child !== 0x1549a966) return;
      elements(b, a, z, (field, x, y) => {
        if (field === 0x2ad7b1 && y > x && y - x <= 6) scale = b.readUIntBE(x, y - x);
        if (field === 0x4489 && y - x === 4) duration = b.readFloatBE(x);
        if (field === 0x4489 && y - x === 8) duration = b.readDoubleBE(x);
      });
    });
  });
  if (Number.isFinite(duration) && duration >= 0 && scale > 0) return duration * scale / 1e9;
}
function parseHeader(b) {
  let format = "other", width, height, duration;
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) {
    format = "PNG";
    if (b.length >= 24 && b.readUInt32BE(8) === 13 && text(b, 12, 16) === "IHDR") { width = b.readUInt32BE(16); height = b.readUInt32BE(20); }
  } else if (b.length >= 2 && b[0] === 0xff && b[1] === 0xd8) {
    format = "JPEG";
    for (let p = 2; p + 1 < b.length;) {
      if (b[p++] !== 0xff) break;
      while (p < b.length && b[p] === 0xff) p++;
      const marker = b[p++];
      if (marker === 0xd9 || marker === 0xda || marker === undefined) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (p + 2 > b.length) break; const size = b.readUInt16BE(p);
      if (size < 2 || p + size > b.length) break;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && size >= 7) { height = b.readUInt16BE(p + 3); width = b.readUInt16BE(p + 5); break; }
      p += size;
    }
  } else if (b.length >= 12 && text(b, 0, 4) === "RIFF" && text(b, 8, 12) === "WEBP") format = "WebP";
  else if (b.length >= 6 && ["GIF87a", "GIF89a"].includes(text(b, 0, 6))) format = "GIF";
  else if (b.length >= 12 && text(b, 4, 8) === "ftyp" && b.readUInt32BE(0) >= 12) {
    format = text(b, 8, 12) === "qt  " ? "MOV" : "MP4";
  } else if (b.length >= 4 && b.readUInt32BE(0) === 0x1a45dfa3) { format = "WebM"; duration = webmDuration(b); }
  return { format, width, height, duration };
}
function inside(path, root) {
  const r = relative(root, path);
  return r === "" || (r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r));
}
function readAt(fd, offset, length) {
  const b = Buffer.alloc(length); let n = 0;
  while (n < length) { const count = readSync(fd, b, n, length - n, offset + n); if (!count) break; n += count; }
  return b.subarray(0, n);
}
function findBox(fd, start, end, target) {
  for (let p = start; p + 8 <= end;) {
    const b = readAt(fd, p, 16); if (b.length < 8) break;
    let size = b.readUInt32BE(0), head = 8;
    if (size === 1) { if (b.length < 16 || b.readBigUInt64BE(8) > BigInt(Number.MAX_SAFE_INTEGER)) break; size = Number(b.readBigUInt64BE(8)); head = 16; }
    else if (!size) size = end - p;
    if (size < head || size > end - p) break;
    if (text(b, 4, 8) === target) return [p + head, p + size];
    p += size;
  }
}
function inspect(path, roots) {
  const real = realpathSync(path), size = statSync(real).size, fd = openSync(real, "r");
  let header;
  try {
    header = parseHeader(readAt(fd, 0, Math.min(size, 12)));
    if (header.format === "MP4" || header.format === "MOV") {
      const moov = findBox(fd, 0, size, "moov"), mvhd = moov && findBox(fd, ...moov, "mvhd");
      if (mvhd) header.duration = mp4Duration(readAt(fd, mvhd[0], Math.min(mvhd[1] - mvhd[0], 32)));
    } else header = parseHeader(readAt(fd, 0, Math.min(size, LIMIT)));
  } finally { closeSync(fd); }
  return { size, ...header, worktree: inside(real, roots[0]), temp: inside(real, roots[1]) };
}
function selfTest() {
  const base = mkdtempSync(join(tmpdir(), "file-check-"));
  try {
    const roots = [join(base, "work"), join(base, "temp"), join(base, "outside")];
    for (const root of roots) roots[roots.indexOf(root)] = realpathSync(mkdtempSync(root));
    const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000140000000f0", "hex");
    const jpeg = Buffer.from("ffd8ffc0000b0800f0014001011100ffd9", "hex");
    const box = (type, body) => { const h = Buffer.alloc(8); h.writeUInt32BE(body.length + 8); h.write(type, 4); return Buffer.concat([h, body]); };
    const mvhd = Buffer.alloc(24); mvhd.writeUInt32BE(1000, 12); mvhd.writeUInt32BE(2500, 16);
    const mvhd1 = Buffer.alloc(32); mvhd1[0] = 1; mvhd1.writeUInt32BE(1000, 20); mvhd1.writeBigUInt64BE(3500n, 24);
    const movie = (brand, header) => Buffer.concat([box("ftyp", Buffer.from(brand)), box("moov", box("mvhd", header))]);
    const webm = Buffer.from("1a45dfa38018538067931549a9668e2ad7b1830f424044898440200000", "hex");
    const fixtures = [["fake.jpg", png, "PNG", 320, 240], ["a.jpeg", jpeg, "JPEG", 320, 240], ["a.gif", Buffer.from("GIF89a"), "GIF"], ["a.webp", Buffer.from("RIFF0000WEBP"), "WebP"], ["a.webm", webm, "WebM", undefined, undefined, 0.0025], ["a.mp4", movie("isom", mvhd), "MP4", undefined, undefined, 2.5], ["a.mov", movie("qt  ", mvhd1), "MOV", undefined, undefined, 3.5]];
    for (const [name, data, format, width, height, duration] of fixtures) for (let i = 0; i < roots.length; i++) {
      const path = join(roots[i], name); writeFileSync(path, data); const result = inspect(path, roots);
      assert.deepEqual([result.format, result.width, result.height, result.duration, result.worktree, result.temp], [format, width, height, duration, i === 0, i === 1]);
    }
    assert.equal(parseHeader(Buffer.from("ffd8ffc00001", "hex")).width, undefined);
    const sparse = join(roots[0], "sparse.mp4"), fd = openSync(sparse, "w");
    try {
      const ftyp = box("ftyp", Buffer.from("isom")), mdatSize = LIMIT + 1024, mdat = Buffer.alloc(8), moov = box("moov", box("mvhd", mvhd));
      mdat.writeUInt32BE(mdatSize); mdat.write("mdat", 4);
      writeSync(fd, ftyp, 0, ftyp.length, 0); writeSync(fd, mdat, 0, 8, ftyp.length);
      ftruncateSync(fd, ftyp.length + mdatSize); writeSync(fd, moov, 0, moov.length, ftyp.length + mdatSize);
    } finally { closeSync(fd); }
    assert.equal(inspect(sparse, roots).duration, 2.5); console.log("file-check self-test passed");
  } finally { rmSync(base, { recursive: true, force: true }); }
}
try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--self-test") selfTest();
  else {
    if (args[0] !== "--worktree" || args.length < 3) throw new Error("usage: file-check.mjs --worktree PATH FILE...");
    const roots = [realpathSync(args[1]), realpathSync(tmpdir())];
    for (const path of args.slice(2)) {
      try {
        const r = inspect(path, roots); console.log(`${path}\t${r.size} bytes\t${(r.size / 1024).toFixed(2)} KiB\t${r.format}\t${r.width !== undefined ? `${r.width}x${r.height}` : "unknown"}\t${r.duration !== undefined ? `${r.duration} s` : "unknown"}\tworktree=${r.worktree}\ttemp=${r.temp}`);
      } catch (error) { console.error(`${path}: ${error.message}`); process.exitCode = 1; }
    }
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
