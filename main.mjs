// Fastest bulk IBAN checksum validator.
//
// Reads candidate IBANs (one per line), strips ASCII spaces, uppercases
// ASCII letters, and writes "<CC> VALID" / "<CC> INVALID" per line
// ("XX INVALID" when the first two stripped characters are not both
// ASCII letters). Valid iff length 15..34, pattern ^[A-Z]{2}[0-9]{2}
// [A-Z0-9]+$, and the rotated (first 4 chars moved to the end,
// A-Z -> 10..35) integer is 1 mod 97.
//
// I/O modes, in order:
//   1. argv:  node main.mjs <input> [output]
//   2. /input/*.in  ->  /output/<id>.out   (when /input has .in files)
//   3. stdin -> stdout
//
// Design: one pass over the raw input Buffer. No per-line strings, no
// regex, no BigInt, no division in the hot loop. A 256-entry table
// classifies each byte (digit value 0..9, letter value 10..35, or a
// negative special code). The mod-97 remainder over the body (chars
// 4..end) is a single lookup in a precomputed 97x36 transition table:
// MOD[rem*36+v] is the next remainder after a digit (rem*10+v) or a
// letter (rem*100+v), so the body loop needs no digit/letter branch.
// The first four values are kept in locals and folded in at end of
// line, which is exactly the rotated order. Output goes into a
// growable preallocated Buffer and is written once.

import { readFileSync, writeFileSync, writeSync, readdirSync, mkdirSync, existsSync } from 'node:fs';

// Byte classification table.
//   0..9   digit value
//   10..35 letter value (both cases map here)
//   -1     other content byte (invalid in an IBAN)
//   -2     space (stripped)
//   -3     '\n' (line terminator)
//   -4     '\r' (terminator only when trailing: before '\n' or at EOF)
const CLS = new Int8Array(256).fill(-1);
for (let i = 0; i < 10; i++) CLS[48 + i] = i;          // 0-9
for (let i = 0; i < 26; i++) {
  CLS[65 + i] = 10 + i;                                // A-Z
  CLS[97 + i] = 10 + i;                                // a-z
}
CLS[32] = -2;
CLS[10] = -3;
CLS[13] = -4;

// Mod-97 transition table: MOD[rem*36+v], v = digit 0..9 or letter 10..35.
const MOD = new Uint8Array(97 * 36);
for (let rem = 0; rem < 97; rem++) {
  const base = rem * 36;
  for (let v = 0; v < 10; v++) MOD[base + v] = (rem * 10 + v) % 97;
  for (let v = 10; v < 36; v++) MOD[base + v] = (rem * 100 + v) % 97;
}

function processBuffer(input) {
  const cls = CLS;
  const mod = MOD;
  const n = input.length;
  // Output is ~half the input for real IBAN lines; allocate the input
  // length (unsafe = no zero-fill) and grow by doubling for pathological
  // short-line inputs (a blank line is 1 byte in, 11 bytes out).
  let cap = n + 16;
  let out = Buffer.allocUnsafe(cap);
  let op = 0;

  // Per-line state. cc0/cc1 hold the country-code bytes, or 0 when the
  // corresponding leading character was not a letter ('X' itself is 88,
  // so 0 is the only safe sentinel). They need no reset between lines:
  // any line reaching pos >= 2 has set both, and shorter lines emit XX.
  let pos = 0;        // stripped length so far
  let bad = 0;        // pattern violation seen
  let rem = 0;        // mod-97 remainder over body chars (pos >= 4)
  let v0 = 0, v1 = 0, v2 = 0, v3 = 0;  // first four values
  let cc0 = 0, cc1 = 0;

  for (let i = 0; i < n; i++) {
    const v = cls[input[i]];
    if (v >= 0) {
      if (pos < 4) {
        if (pos === 0) {
          v0 = v;
          if (v >= 10) cc0 = v + 55; else { cc0 = 0; bad = 1; }
        } else if (pos === 1) {
          v1 = v;
          if (v >= 10) cc1 = v + 55; else { cc1 = 0; bad = 1; }
        } else if (pos === 2) {
          v2 = v;
          if (v >= 10) bad = 1;                      // must be a digit
        } else {
          v3 = v;
          if (v >= 10) bad = 1;                      // must be a digit
        }
      } else {
        rem = mod[rem * 36 + v];
      }
      pos++;
    } else if (v === -2) {
      // Space: stripped, nothing to do.
    } else if (v === -3) {
      // End of line: emit.
      if (op + 11 > cap) {
        const grown = Buffer.allocUnsafe(cap * 2);
        out.copy(grown, 0, 0, op);
        out = grown;
        cap *= 2;
      }
      let a = cc0, b = cc1;
      if (pos < 2 || a === 0 || b === 0) { a = 88; b = 88; }
      out[op++] = a;
      out[op++] = b;
      out[op++] = 32;
      // Fold in the first four chars (letter, letter, digit, digit
      // when the pattern held) to complete the rotated order; the
      // intermediate stays below 2^31, so one % finishes the check.
      if (!bad && pos >= 15 && pos <= 34 &&
          ((((rem * 100 + v0) * 100 + v1) * 10 + v2) * 10 + v3) % 97 === 1) {
        out[op++] = 86; out[op++] = 65; out[op++] = 76;  // VAL
        out[op++] = 73; out[op++] = 68;                  // ID
      } else {
        out[op++] = 73; out[op++] = 78; out[op++] = 86;  // INV
        out[op++] = 65; out[op++] = 76; out[op++] = 73;  // ALI
        out[op++] = 68;                                  // D
      }
      out[op++] = 10;
      pos = 0; bad = 0; rem = 0;
    } else if (v === -4) {
      // '\r' is a terminator only when trailing (CRLF or final byte);
      // an interior '\r' is content and breaks the pattern.
      if (i + 1 !== n && input[i + 1] !== 10) {
        if (pos === 0) cc0 = 0;
        if (pos === 1) cc1 = 0;
        bad = 1;
        pos++;
      }
    } else {
      // Other content byte: counts toward length, breaks the pattern,
      // and is not a letter for CC purposes.
      if (pos === 0) cc0 = 0;
      if (pos === 1) cc1 = 0;
      bad = 1;
      pos++;
    }
  }

  if (n > 0 && input[n - 1] !== 10) {
    // Final line without a trailing newline still counts (a trailing
    // newline creates no extra line, and empty input emits nothing).
    if (op + 11 > cap) {
      const grown = Buffer.allocUnsafe(cap * 2 + 16);
      out.copy(grown, 0, 0, op);
      out = grown;
      cap = cap * 2 + 16;
    }
    let a = cc0, b = cc1;
    if (pos < 2 || a === 0 || b === 0) { a = 88; b = 88; }
    out[op++] = a;
    out[op++] = b;
    out[op++] = 32;
    if (!bad && pos >= 15 && pos <= 34 &&
        ((((rem * 100 + v0) * 100 + v1) * 10 + v2) * 10 + v3) % 97 === 1) {
      out[op++] = 86; out[op++] = 65; out[op++] = 76;
      out[op++] = 73; out[op++] = 68;
    } else {
      out[op++] = 73; out[op++] = 78; out[op++] = 86;
      out[op++] = 65; out[op++] = 76; out[op++] = 73;
      out[op++] = 68;
    }
    out[op++] = 10;
  }

  return out.subarray(0, op);
}

function writeAll(fd, buf) {
  let off = 0;
  while (off < buf.length) {
    off += writeSync(fd, buf, off, buf.length - off);
  }
}

const argIn = process.argv[2];
const argOut = process.argv[3];

if (argIn !== undefined) {
  const result = processBuffer(readFileSync(argIn));
  if (argOut !== undefined) writeFileSync(argOut, result);
  else writeAll(1, result);
} else {
  let files = null;
  if (existsSync('/input')) {
    try {
      files = readdirSync('/input').filter((f) => f.endsWith('.in'));
    } catch {
      files = null;
    }
  }
  if (files !== null && files.length > 0) {
    mkdirSync('/output', { recursive: true });
    for (const f of files) {
      const id = f.slice(0, -3);
      writeFileSync('/output/' + id + '.out', processBuffer(readFileSync('/input/' + f)));
    }
  } else {
    writeAll(1, processBuffer(readFileSync(0)));
  }
}
