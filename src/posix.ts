/**
 * POSIX parsing and normalization.
 *
 * POSIX is the easy half of this library, with one trap worth naming: a
 * pathname that begins with exactly two slashes is implementation-defined
 * (POSIX.1-2017, section 4.13). Cygwin and some network filesystems treat
 * //host/share as a remote root. Three or more leading slashes, by the same
 * clause, must be treated as one. A normalizer that folds '//net/x' to
 * '/net/x' has therefore moved the path from a network root to a local
 * directory, which is the same class of bug as the Windows UNC collapse
 * this library exists to prevent. So '//' survives as a distinct root and
 * '///' does not.
 */

import { PathError, requireSaneString, type ParsedPath } from './types.js';

export function parsePosix(input: string): ParsedPath {
  requireSaneString(input);

  let root = '';
  let i = 0;
  while (i < input.length && input.charCodeAt(i) === 0x2f /* '/' */) i++;
  if (i === 1) root = '/';
  else if (i === 2) root = '//';
  else if (i >= 3) root = '/';

  const rest = input.slice(i);
  // Doubled separators inside the body collapse. POSIX says "one or more
  // slashes" delimit components, so 'a//b' and 'a/b' are the same path by
  // specification, not by our choice.
  const segments = rest.split('/').filter((s) => s.length !== 0);
  const trailingSeparator = segments.length > 0 && rest.endsWith('/');

  return {
    flavor: 'posix',
    kind: root === '' ? 'relative' : 'absolute',
    root,
    segments,
    trailingSeparator,
  };
}

/**
 * Collapse '.' and '..' against a known root. Shared with the Windows side,
 * which is why it lives here as a plain function over segments: the logic
 * is identical once the root has been identified, and identifying the root
 * is the part each flavor does differently.
 *
 * When `anchored` is true, '..' at the top is dropped: the parent of a root
 * is the root, on every system this library models. When false (relative
 * paths), leading '..' must survive, because it still has climbing to do
 * once the caller resolves the path against a base.
 */
export function collapseDots(segments: readonly string[], anchored: boolean): string[] {
  const out: string[] = [];
  for (const seg of segments) {
    if (seg === '.') continue;
    if (seg === '..') {
      const last = out[out.length - 1];
      if (last !== undefined && last !== '..') {
        out.pop();
      } else if (!anchored) {
        out.push('..');
      }
      // anchored with nothing to pop: '..' of the root is the root; drop it.
      continue;
    }
    out.push(seg);
  }
  return out;
}

export function normalizePosixParsed(parsed: ParsedPath): string {
  const collapsed = collapseDots(parsed.segments, parsed.root !== '');
  if (collapsed.length === 0) {
    // A relative path that collapses to nothing still has to name the
    // current directory; '' would fail requireSaneString on the next pass
    // and reads as a lost value to every other API.
    return parsed.root === '' ? '.' : parsed.root;
  }
  const body = collapsed.join('/');
  const tail = parsed.trailingSeparator ? '/' : '';
  return parsed.root + body + tail;
}

export function normalizePosix(input: string): string {
  return normalizePosixParsed(parsePosix(input));
}

/**
 * Guard used by samePath: comparing an absolute path to a relative one is
 * not answerable without the working directory, and "false" would be a
 * guess dressed up as an answer. See compare.ts for the full argument.
 */
export function posixComparable(a: ParsedPath, b: ParsedPath): void {
  if (a.kind !== b.kind) {
    throw new PathError(
      'UNDECIDABLE_COMPARISON',
      `${a.root}... vs ${b.root}...`,
      'One path is absolute and the other is relative. Whether they name the same file ' +
        'depends on the working directory, which a lexical library cannot see. Resolve the ' +
        'relative path against an explicit base first, then compare.',
    );
  }
}
