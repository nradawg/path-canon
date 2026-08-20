/**
 * path-canon: normalize, split, and compare Windows and POSIX paths
 * lexically, with zero filesystem access.
 *
 * The point of this library is that generic dot-dot collapsing changes
 * which file a Windows path names:
 *
 *   \\host\share\..\other   naively becomes   \\host\other
 *
 * but the UNC root is \\host\share\ and dot-dot cannot climb above it, so
 * the naive output names a different network share. Likewise 'C:tmp' is
 * relative to the current directory of drive C and must not become
 * 'C:\tmp', and a \\?\ verbatim path must not be normalized at all,
 * because in \\?\C:\a\..\b the '..' is a literal directory name.
 *
 * Three functions, and every one of them refuses ambiguity instead of
 * guessing. See PathError and the README for the full list of refusals.
 */

import { requireFlavor, type CompareOptions, type ParsedPath, type PathOptions } from './types.js';
import { normalizePosixParsed, parsePosix } from './posix.js';
import { normalizeWindows, parseWindows } from './windows.js';
import { samePathImpl } from './compare.js';

export {
  PathError,
  type CompareOptions,
  type Flavor,
  type ParsedPath,
  type PathErrorCode,
  type PathKind,
  type PathOptions,
} from './types.js';

/**
 * Classify a path and split it into a root and its raw components.
 *
 * The root is the part dot-dot can never climb above: '/' or '//' on
 * POSIX; 'C:\', '\\host\share\', '\\.\PIPE\', '\\?\C:\', '\', or 'C:' on
 * Windows. Segments are returned exactly as written, '.' and '..'
 * included: splitting reports what the input says, normalizePath is the
 * function that collapses.
 *
 * Throws PathError for inputs that do not name anything or cannot be
 * parsed without guessing (empty string, NUL bytes, host-only UNC paths,
 * reserved Windows characters, //?/ prefixes, and more; see PathErrorCode).
 */
export function splitPath(input: string, options: PathOptions): ParsedPath {
  const flavor = requireFlavor(options, input);
  return flavor === 'posix' ? parsePosix(input) : parseWindows(input);
}

/**
 * Collapse '.' and '..' lexically and canonicalize separators, without
 * touching the filesystem and without changing which file the path names:
 *
 *   dot-dot clamps at the root ('C:\..' is 'C:\', '\\h\s\..\x' is
 *   '\\h\s\x'), leading '..' survives in relative paths, 'C:tmp' stays
 *   drive-relative, a POSIX '//' root survives, and a \\?\ verbatim path
 *   is returned byte-for-byte unchanged after structural validation.
 *
 * Throws PathError on the same inputs splitPath refuses.
 */
export function normalizePath(input: string, options: PathOptions): string {
  const flavor = requireFlavor(options, input);
  return flavor === 'posix' ? normalizePosixParsed(parsePosix(input)) : normalizeWindows(input);
}

/**
 * True when the two inputs canonicalize to the same path text under the
 * flavor's rules. Case folding defaults to the flavor's filesystem default
 * (insensitive on Windows, sensitive on POSIX); Windows roots (drive
 * letters, hosts, shares, device names) always fold. Trailing separators
 * are ignored.
 *
 * Throws PathError instead of answering when no lexical answer exists:
 * relative vs absolute, 'C:tmp' vs 'C:\tmp', or any \\?\ verbatim input.
 * Lexical equality is not filesystem identity: hardlinks, symlinks, subst
 * drives, and administrative shares can alias distinct canonical paths.
 */
export function samePath(a: string, b: string, options: CompareOptions): boolean {
  return samePathImpl(a, b, options);
}
