# Fastest Bulk IBAN Checksum Validator in Node

[![make.fun](https://make.fun/badge/u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9.svg)](https://make.fun/bounty/u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9)
[![rank](https://make.fun/badge/u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9/vjmunggahari-ui/iban-validator-ono10/rank.svg)](https://make.fun/bounty/u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9/leaderboard)
[![reward](https://make.fun/badge/u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9/vjmunggahari-ui/iban-validator-ono10/reward.svg)](https://make.fun/bounty/u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9/leaderboard)

Single-pass, table-driven IBAN checksum validation in plain Node —
no BigInt, no regex, no per-line string allocation, and no division
in the hot loop.

## Usage

```sh
node main.mjs < sample.txt        # stdin -> stdout
node main.mjs input.txt output.txt
```

If `/input` exists and contains `*.in` files (and no argv paths are
given), each `/input/<id>.in` is processed to `/output/<id>.out`
(`/output` is created if missing). It never blocks on stdin when
`/input` files exist.

Sample:

```text
$ printf 'GB82 WEST 1234 5698 7654 32\nDE89 3704 0044 0532 0130 01\n12345\n' | node main.mjs
GB VALID
DE INVALID
XX INVALID
```

## Exact semantics

One output line per input line: `<CC> VALID` or `<CC> INVALID`.

- ASCII spaces are stripped and ASCII letters uppercased first.
  Nothing else is stripped (a tab is content and breaks the pattern).
- `CC` is the first two stripped characters when both are ASCII
  letters; otherwise the line reports `XX INVALID`. (A literal `XX`
  or `XB` country code is reported as-is and can be `VALID`.)
- Valid iff all of: stripped length 15..34; pattern
  `^[A-Z]{2}[0-9]{2}[A-Z0-9]+$`; and moving the first 4 characters
  to the end, replacing A-Z with 10-35, gives an integer that is
  1 mod 97.
- CRLF line endings are accepted (a trailing `\r` is a terminator,
  not content; an interior `\r` is content). An interior blank line
  yields `XX INVALID`. A final trailing newline creates no extra
  output line; a last line without a newline still counts. Empty
  input produces empty output.

## How it works

The whole input is read as one `Buffer` and scanned exactly once:

1. **Byte classification table** (256 entries): each byte maps to a
   digit value 0-9, a letter value 10-35 (both cases), or a negative
   code for space / newline / carriage return / other content. No
   string is ever built for a line.
2. **Mod-97 transition table** (97 x 36): the remainder over the body
   (characters 4..end) updates with a single lookup,
   `rem = MOD[rem * 36 + v]`, where the entry already encodes
   `rem * 10 + v` for digits and `rem * 100 + v` for letters. The
   body loop therefore needs no digit/letter branch and no `%`.
3. **Rotated order for free**: the first four values are kept in
   locals while the body is scanned, then folded into the remainder
   at end of line with one final `% 97` — exactly the
   move-first-4-to-the-end order the checksum specifies.
4. **Pattern/length validation in the same scan**: position-aware
   flags check the two-letter / two-digit prefix and overall length;
   the country-code bytes are captured as they pass.
5. **One preallocated output buffer** (growable by doubling for
   pathological short-line inputs), written once at the end.

Design choices were measured, not guessed. Against the first version
(per-character `% 97` with a digit/letter branch), the combined
transition table cut the in-process scan of the benchmark corpus from
a 450 ms median to 293 ms over interleaved rounds. Deferred-modulo
variants (countdown and threshold schemes), a 97x36x36 pair table,
skip-on-invalid, and a JIT warmup pass were all benchmarked and
rejected — each was neutral or slower on the same corpus.

## Benchmark

Corpus: 1,000,000 generated lines (25,746,301 bytes; ~80% valid
constructed IBANs in mixed case/spacing, ~10% single-character
mutations, ~10% random short strings; 803,295 lines `VALID`).
Baseline: a naive spec-literal implementation (split lines, strip,
regex, build the rotated digit string, `BigInt(...) % 97n`).
Both run as `node <script> in.txt out.txt`, so timings include Node
startup and file I/O; 7 interleaved rounds each on a shared VM
(absolute numbers vary with machine load, the ratio is the point).
Outputs of the two implementations are byte-identical on this corpus.

| Implementation | min | median |
| --- | ---: | ---: |
| `main.mjs` (this entry) | 709 ms | 805 ms |
| Naive BigInt baseline | 6,802 ms | 7,646 ms |

That is roughly **9.5x faster** than the BigInt baseline
(~1.24M lines/sec at the median).

## Verification

- Public sample, in both stdin and argv-file modes.
- Known-valid IBANs (`GB82WEST12345698765432`,
  `DE89370400440532013000`, `FR1420041010050500013M02606`,
  `CH9300762011623852957`), lowercase/spaced forms, and every
  single-character mutation of each (all correctly `INVALID`).
- Constructed valid IBANs with country codes `XB`, `XX`, `AX`, `ZZ`;
  length edges at 14/15/34/35 characters.
- `XX` cases (digits first, one letter then digit/punctuation,
  single letter), interior blank and spaces-only lines, empty
  input, CRLF, final `\r`, interior `\r`, tabs, no trailing newline,
  very long lines.
- Differential test against the naive BigInt reference on 130,000
  randomized lines (valid-constructed, mutated, random alphanumeric,
  and garbage including punctuation/tabs; mixed LF/CRLF; with and
  without a final newline): zero mismatches.
- Output byte-identical across repeated runs.

## License

MIT — see [LICENSE](LICENSE).
