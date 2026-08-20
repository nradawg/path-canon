import { describe, expect, it } from 'vitest';
import { PathError, samePath } from '../src/index.js';

const win = { flavor: 'windows' } as const;
const posix = { flavor: 'posix' } as const;

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof PathError) return e.code;
    throw e;
  }
  throw new Error('expected a PathError');
}

describe('samePath on windows', () => {
  it('is case-insensitive by default, like the filesystems it models', () => {
    expect(samePath('C:\\Users\\Nick', 'c:\\users\\NICK', win)).toBe(true);
  });

  it('folds the root even when caseSensitive is true; the option governs file names', () => {
    expect(samePath('C:\\Data', 'c:\\Data', { ...win, caseSensitive: true })).toBe(true);
    expect(samePath('C:\\data', 'C:\\Data', { ...win, caseSensitive: true })).toBe(false);
  });

  it('folds UNC hosts and shares unconditionally: DNS and share names have no case', () => {
    expect(samePath('\\\\HOST\\Share\\x', '\\\\host\\share\\X', win)).toBe(true);
    expect(
      samePath('\\\\HOST\\Share\\x', '\\\\host\\share\\x', { ...win, caseSensitive: true }),
    ).toBe(true);
  });

  it('compares after dot collapsing', () => {
    expect(samePath('C:\\a\\b\\..\\c', 'C:\\a\\c', win)).toBe(true);
    expect(samePath('\\\\h\\s\\sub\\..\\x', '\\\\h\\s\\x', win)).toBe(true);
  });

  it('a dot-dot that clamps at the share never reaches the sibling share', () => {
    expect(samePath('\\\\h\\s\\..\\x', '\\\\h\\s\\x', win)).toBe(true);
    expect(samePath('\\\\h\\s\\..\\x', '\\\\h\\x', win)).toBe(false);
  });

  it('ignores trailing separators', () => {
    expect(samePath('C:\\a\\', 'C:\\a', win)).toBe(true);
  });

  it('compares relative paths as resolved against the same base', () => {
    expect(samePath('a\\x\\..\\b', 'a\\b', win)).toBe(true);
    expect(samePath('..\\a', '..\\b', win)).toBe(false);
  });

  it('compares drive-relative paths on the same drive, and rejects equality across drives', () => {
    expect(samePath('C:a\\x\\..\\y', 'C:a\\y', win)).toBe(true);
    expect(samePath('C:y', 'D:y', win)).toBe(false);
  });

  it('answers false for two fully anchored paths with different roots', () => {
    expect(samePath('C:\\x', 'D:\\x', win)).toBe(false);
    expect(samePath('C:\\x', '\\\\host\\share\\x', win)).toBe(false);
    expect(samePath('\\\\.\\PIPE\\x', 'C:\\PIPE\\x', win)).toBe(false);
  });

  it("refuses 'C:tmp' vs 'C:\\tmp': the answer depends on the current directory of C:", () => {
    expect(codeOf(() => samePath('C:tmp', 'C:\\tmp', win))).toBe('UNDECIDABLE_COMPARISON');
  });

  it('refuses relative vs absolute', () => {
    expect(codeOf(() => samePath('a\\b', 'C:\\a\\b', win))).toBe('UNDECIDABLE_COMPARISON');
  });

  it('refuses rooted vs drive-absolute: \\x may or may not be C:\\x', () => {
    expect(codeOf(() => samePath('\\x', 'C:\\x', win))).toBe('UNDECIDABLE_COMPARISON');
  });

  it('refuses verbatim paths entirely, even when the strings are identical', () => {
    expect(codeOf(() => samePath('\\\\?\\C:\\a', '\\\\?\\C:\\a', win))).toBe('VERBATIM_COMPARISON');
    expect(codeOf(() => samePath('\\\\?\\C:\\a', 'C:\\a', win))).toBe('VERBATIM_COMPARISON');
  });
});

describe('samePath on posix', () => {
  it('is case-sensitive by default', () => {
    expect(samePath('/a/B', '/a/b', posix)).toBe(false);
    expect(samePath('/a/B', '/a/b', { ...posix, caseSensitive: false })).toBe(true);
  });

  it('compares after dot collapsing and ignores trailing separators', () => {
    expect(samePath('/a/b/../c', '/a/c', posix)).toBe(true);
    expect(samePath('a/b/', 'a/b', posix)).toBe(true);
  });

  it('never equates the implementation-defined // root with /', () => {
    expect(samePath('//net/x', '/net/x', posix)).toBe(false);
  });

  it('refuses relative vs absolute', () => {
    expect(codeOf(() => samePath('a/b', '/a/b', posix))).toBe('UNDECIDABLE_COMPARISON');
  });

  it('compares relative paths, leading dot-dot included', () => {
    expect(samePath('../a/./b', '../a/b', posix)).toBe(true);
    expect(samePath('../../a', '../a', posix)).toBe(false);
  });
});
