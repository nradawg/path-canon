/**
 * Lexical path equality. samePath answers one precise question: do the two
 * inputs canonicalize to the same path text under the flavor's rules? That
 * is deliberately narrower than "do they name the same file". Hardlinks,
 * symlinks, subst drives, and \\localhost\C$ can alias distinct canonical
 * paths to one object, and only the filesystem knows. What a lexical answer
 * CAN do is never be wrong in the direction that matters: when samePath
 * cannot know, it throws instead of returning a plausible boolean.
 */

import { PathError, requireFlavor, type CompareOptions, type ParsedPath } from './types.js';
import { collapseDots, parsePosix } from './posix.js';
import { isAnchoredWindows, parseWindows } from './windows.js';

function segmentsEqual(a: readonly string[], b: readonly string[], fold: boolean): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? '';
    const y = b[i] ?? '';
    // toUpperCase approximates the NTFS $UpCase fold. It differs on a few
    // codepoints (see Known limitations in the README), but folding UP
    // rather than down matches what NTFS itself does, so ASCII and the
    // overwhelming majority of Unicode compare correctly.
    if (fold ? x.toUpperCase() !== y.toUpperCase() : x !== y) return false;
  }
  return true;
}

function samePosix(a: ParsedPath, b: ParsedPath, caseSensitive: boolean): boolean {
  if (a.kind !== b.kind) {
    throw new PathError(
      'UNDECIDABLE_COMPARISON',
      formatKinds(a, b),
      'One path is absolute and the other is relative. Whether they name the same file ' +
        'depends on the working directory, which a lexical library cannot see, so both ' +
        'answers would be guesses. Resolve the relative path against an explicit base ' +
        'directory first, then compare the results.',
    );
  }
  // '/' and '//' are distinct roots on purpose: POSIX makes a leading
  // double slash implementation-defined, so '//net/x' and '/net/x' may be
  // different files and the honest lexical answer is "not the same text".
  if (a.root !== b.root) return false;
  const fold = !caseSensitive;
  return segmentsEqual(collapseDots(a.segments, a.root !== ''), collapseDots(b.segments, b.root !== ''), fold);
}

function sameWindows(a: ParsedPath, b: ParsedPath, caseSensitive: boolean): boolean {
  if (a.kind === 'verbatim' || b.kind === 'verbatim') {
    throw new PathError(
      'VERBATIM_COMPARISON',
      formatKinds(a, b),
      'At least one of the paths is a \\\\?\\ verbatim path. Verbatim paths opt out of ' +
        "normalization, so '.' and '..' are literal names and case behavior depends on " +
        'per-directory filesystem flags this library cannot see; any boolean would be a ' +
        'guess. If byte equality is what you need, compare the strings directly.',
    );
  }

  if (a.kind !== b.kind) {
    // Two fully anchored paths of different kinds (say C:\x and
    // \\host\share\x) have different canonical roots, so "not the same
    // canonical path" is a real answer. But when either side leans on
    // process state (a current drive or a per-drive directory), the pair
    // may or may not collide and no lexical answer exists. C:tmp equals
    // C:\tmp exactly when the current directory on C is the root, and this
    // library cannot know that.
    const aAnchoredFully = a.kind === 'drive-absolute' || a.kind === 'unc' || a.kind === 'device';
    const bAnchoredFully = b.kind === 'drive-absolute' || b.kind === 'unc' || b.kind === 'device';
    if (aAnchoredFully && bAnchoredFully) return false;
    throw new PathError(
      'UNDECIDABLE_COMPARISON',
      formatKinds(a, b),
      `Cannot compare a ${a.kind} path with a ${b.kind} path lexically. At least one of them ` +
        'resolves through process state (the current drive, or the current directory of a ' +
        'drive), so whether they name the same file is not decidable from the text. A common ' +
        "case: 'C:tmp' equals 'C:\\tmp' only when the current directory on C: is the root. " +
        'Resolve both against explicit bases first, then compare.',
    );
  }

  // Drive letters, UNC hosts, UNC shares, and device names are always
  // case-insensitive namespaces on Windows, independent of the per-volume
  // or per-directory case sensitivity the caseSensitive option models. So
  // the root folds unconditionally and the option governs segments only.
  if (a.root.toUpperCase() !== b.root.toUpperCase()) return false;

  const anchored = isAnchoredWindows(a.kind);
  return segmentsEqual(
    collapseDots(a.segments, anchored),
    collapseDots(b.segments, anchored),
    !caseSensitive,
  );
}

function formatKinds(a: ParsedPath, b: ParsedPath): string {
  return `${a.kind}: ${a.root}[${a.segments.join(', ')}] vs ${b.kind}: ${b.root}[${b.segments.join(', ')}]`;
}

/**
 * Trailing separators are ignored throughout: 'a\\b\\' and 'a\\b'
 * canonicalize to the same directory entry. (If b is a symlink the OS
 * treats the trailing-slash form differently at resolution time; that is
 * filesystem behavior, out of lexical scope, and noted in the README.)
 */
export function samePathImpl(a: string, b: string, options: CompareOptions): boolean {
  const flavor = requireFlavor(options, `${a} vs ${b}`);
  // Windows filesystems are case-insensitive by default and POSIX ones are
  // not; these defaults follow the flavor rather than forcing every caller
  // to restate them. The option exists for the exceptions (a case-sensitive
  // directory on Windows, a case-insensitive APFS volume).
  const caseSensitive = options.caseSensitive ?? (flavor === 'posix');
  if (flavor === 'posix') {
    return samePosix(parsePosix(a), parsePosix(b), caseSensitive);
  }
  return sameWindows(parseWindows(a), parseWindows(b), caseSensitive);
}
