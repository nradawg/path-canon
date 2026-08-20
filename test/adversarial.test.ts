/**
 * These tests pin the exact failures that motivate the library. Each one
 * runs a representative naive normalizer (split on separators, drop empties
 * and dots, pop a segment per dot-dot, rejoin) next to path-canon and
 * asserts, first, that the naive answer really is wrong in the documented
 * way, and second, that path-canon gives the correct answer or refuses.
 * If someone "simplifies" the internals back into generic segment
 * collapsing, this file is what goes red.
 */

import { describe, expect, it } from 'vitest';
import { PathError, normalizePath, samePath } from '../src/index.js';

const win = { flavor: 'windows' } as const;
const posix = { flavor: 'posix' } as const;

/**
 * The four-liner that passes every test suite built from plain C:\a\b\c
 * paths. It preserves the leading separators verbatim, which is the
 * "careful" variant; the careless variant that collapses them is wrong in
 * even more cases.
 */
function naiveNormalize(input: string, sep: string): string {
  const lead = (/^[\\/]+/.exec(input) ?? [''])[0];
  const out: string[] = [];
  for (const seg of input.split(/[\\/]+/)) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop();
      else if (lead === '') out.push('..');
      continue;
    }
    out.push(seg);
  }
  return lead + out.join(sep);
}

describe('the UNC dot-dot collapse', () => {
  const input = '\\\\host\\share\\..\\other';

  it('naive normalization walks out of the share and names a different one', () => {
    // This is the bug, demonstrated: 'share' is eaten as if it were an
    // ordinary directory, and the result points at the network share
    // 'other' on the same host. Same host, different share, different
    // access control, different data.
    expect(naiveNormalize(input, '\\')).toBe('\\\\host\\other');
  });

  it('path-canon clamps at the share root instead', () => {
    expect(normalizePath(input, win)).toBe('\\\\host\\share\\other');
  });

  it('and samePath refuses to be talked into the naive equivalence', () => {
    // A naive comparator (normalize both sides, lowercase, compare) is
    // fooled into equating the traversal with the sibling share.
    const naiveEqual =
      naiveNormalize(input, '\\').toLowerCase() ===
      naiveNormalize('\\\\host\\other', '\\').toLowerCase();
    expect(naiveEqual).toBe(true);
    expect(samePath(input, '\\\\host\\other', win)).toBe(false);
    expect(samePath(input, '\\\\host\\share\\other', win)).toBe(true);
  });
});

describe('the drive-relative rewrite', () => {
  it('C:tmp stays drive-relative through normalization', () => {
    expect(normalizePath('C:tmp', win)).toBe('C:tmp');
    expect(normalizePath('C:tmp', win)).not.toBe('C:\\tmp');
  });

  it('naive dot-dot handling eats the C:-prefixed segment as if it were a name', () => {
    // 'C:tmp' is one segment to the naive splitter, so '..' consumes the
    // drive reference itself and the drive is simply gone from the result.
    expect(naiveNormalize('C:tmp\\..\\..\\x', '\\')).toBe('..\\x');
    expect(normalizePath('C:tmp\\..\\..\\x', win)).toBe('C:..\\x');
  });

  it('comparing C:tmp with C:\\tmp is refused, not answered', () => {
    // Both true and false are guesses: they coincide exactly when the
    // current directory on drive C happens to be the root.
    expect(() => samePath('C:tmp', 'C:\\tmp', win)).toThrowError(PathError);
  });
});

describe('the verbatim rewrite', () => {
  const input = '\\\\?\\C:\\real\\..\\decoy';

  it('naive normalization deletes a literal directory named ".."', () => {
    // Under \\?\ the '..' is a directory name, so the naive result names
    // a path that skips a real component. (It also mangles the prefix if
    // the splitter collapses separators; this variant preserves them.)
    expect(naiveNormalize(input, '\\')).toBe('\\\\?\\C:\\decoy');
  });

  it('path-canon returns the verbatim path byte-for-byte', () => {
    expect(normalizePath(input, win)).toBe(input);
  });
});

describe('the glued-prefix traversal', () => {
  it('naive code happily produces a host named by attacker-controlled dot-dot', () => {
    // Server code that does join('\\\\fileserver\\', userInput) and then
    // naive-normalizes will emit '\\\\x' here: the traversal replaced the
    // HOST. path-canon refuses the string outright because the component
    // where the share belongs is '..'.
    expect(naiveNormalize('\\\\fileserver\\..\\x', '\\')).toBe('\\\\x');
    expect(() => normalizePath('\\\\fileserver\\..\\x', win)).toThrowError(PathError);
  });
});

describe('the POSIX double-slash root', () => {
  it('naive collapsing of leading slashes moves //net/x onto the local filesystem', () => {
    const careless = '//net/x'.replace(/\/+/g, '/');
    expect(careless).toBe('/net/x');
    expect(normalizePath('//net/x', posix)).toBe('//net/x');
    expect(samePath('//net/x', '/net/x', posix)).toBe(false);
  });
});

describe('the trailing-dot mismatch', () => {
  it('naive string comparison and Win32 disagree about C:\\foo. and path-canon refuses', () => {
    // Win32 opens both spellings as the same file; a string comparison
    // says they differ. Allow-list checks built on the comparison are
    // bypassable, which is why the input is refused rather than compared.
    expect('C:\\foo.' === 'C:\\foo').toBe(false);
    expect(() => normalizePath('C:\\foo.', win)).toThrowError(PathError);
    expect(() => samePath('C:\\foo.', 'C:\\foo', win)).toThrowError(PathError);
  });
});

describe('ground truth spot checks against documented Win32 clamping', () => {
  // GetFullPathName clamps dot-dot at the root it recognizes. These pairs
  // restate its documented behavior so a regression toward generic
  // collapsing cannot pass quietly.
  const cases: Array<[string, string]> = [
    ['C:\\..\\..\\x', 'C:\\x'],
    ['C:\\a\\..\\..\\..\\b\\c', 'C:\\b\\c'],
    ['\\\\srv\\share\\..', '\\\\srv\\share\\'],
    ['\\\\srv\\share\\a\\..\\..\\b', '\\\\srv\\share\\b'],
    ['\\..\\..\\x', '\\x'],
    ['\\\\.\\PIPE\\..\\name', '\\\\.\\PIPE\\name'],
  ];

  for (const [input, expected] of cases) {
    it(`${JSON.stringify(input)} normalizes to ${JSON.stringify(expected)}`, () => {
      expect(normalizePath(input, win)).toBe(expected);
    });
  }
});
