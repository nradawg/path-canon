import { describe, expect, it } from 'vitest';
import { PathError, normalizePath, splitPath } from '../src/index.js';

const win = { flavor: 'windows' } as const;

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof PathError) return e.code;
    throw e;
  }
  throw new Error('expected a PathError');
}

describe('windows splitPath classification', () => {
  it('drive-absolute: C:\\Users\\a', () => {
    const p = splitPath('C:\\Users\\a', win);
    expect(p.kind).toBe('drive-absolute');
    expect(p.root).toBe('C:\\');
    expect(p.segments).toEqual(['Users', 'a']);
  });

  it('drive-relative: C:tmp keeps the separator-free root C:', () => {
    const p = splitPath('C:tmp\\x', win);
    expect(p.kind).toBe('drive-relative');
    expect(p.root).toBe('C:');
    expect(p.segments).toEqual(['tmp', 'x']);
  });

  it('drive-relative: bare C: parses with zero segments', () => {
    const p = splitPath('C:', win);
    expect(p.kind).toBe('drive-relative');
    expect(p.segments).toEqual([]);
  });

  it('unc: the root is host plus share, not the double separator', () => {
    const p = splitPath('\\\\host\\share\\dir\\file', win);
    expect(p.kind).toBe('unc');
    expect(p.root).toBe('\\\\host\\share\\');
    expect(p.segments).toEqual(['dir', 'file']);
  });

  it('rooted: \\a is anchored to the current drive', () => {
    const p = splitPath('\\a\\b', win);
    expect(p.kind).toBe('rooted');
    expect(p.root).toBe('\\');
  });

  it('relative: a\\b', () => {
    expect(splitPath('a\\b', win).kind).toBe('relative');
  });

  it('device: \\\\.\\PIPE\\name roots at the device', () => {
    const p = splitPath('\\\\.\\PIPE\\name\\x', win);
    expect(p.kind).toBe('device');
    expect(p.root).toBe('\\\\.\\PIPE\\');
    expect(p.segments).toEqual(['name', 'x']);
  });

  it('verbatim: \\\\?\\C:\\a', () => {
    const p = splitPath('\\\\?\\C:\\a\\b', win);
    expect(p.kind).toBe('verbatim');
    expect(p.root).toBe('\\\\?\\C:\\');
    expect(p.segments).toEqual(['a', 'b']);
  });

  it('verbatim UNC: the root runs through host and share', () => {
    const p = splitPath('\\\\?\\UNC\\host\\share\\a', win);
    expect(p.kind).toBe('verbatim');
    expect(p.root).toBe('\\\\?\\UNC\\host\\share\\');
    expect(p.segments).toEqual(['a']);
  });

  it('forward slashes are separators outside verbatim paths', () => {
    expect(splitPath('C:/a/b', win).kind).toBe('drive-absolute');
    expect(splitPath('//host/share/x', win).root).toBe('\\\\host\\share\\');
  });

  it('forward slash is data inside a verbatim path', () => {
    const p = splitPath('\\\\?\\C:\\a/b', win);
    expect(p.segments).toEqual(['a/b']);
  });

  it('verbatim segments stay literal: dot, dot-dot, device names, trailing dots', () => {
    const p = splitPath('\\\\?\\C:\\NUL.\\..\\.', win);
    expect(p.segments).toEqual(['NUL.', '..', '.']);
  });
});

describe('windows normalizePath', () => {
  it('collapses dot-dot inside a drive-absolute path', () => {
    expect(normalizePath('C:\\a\\..\\b\\.\\c', win)).toBe('C:\\b\\c');
  });

  it('clamps dot-dot at the drive root, like GetFullPathName', () => {
    expect(normalizePath('C:\\..\\..\\b', win)).toBe('C:\\b');
    expect(normalizePath('C:\\..', win)).toBe('C:\\');
  });

  it('clamps dot-dot at the UNC share, never at the host', () => {
    expect(normalizePath('\\\\host\\share\\..\\other', win)).toBe('\\\\host\\share\\other');
    expect(normalizePath('\\\\host\\share\\a\\..\\..\\..\\b', win)).toBe('\\\\host\\share\\b');
    expect(normalizePath('\\\\host\\share\\..', win)).toBe('\\\\host\\share\\');
  });

  it('keeps a drive-relative path drive-relative', () => {
    expect(normalizePath('C:tmp', win)).toBe('C:tmp');
    expect(normalizePath('C:a\\..\\b', win)).toBe('C:b');
    expect(normalizePath('C:.', win)).toBe('C:');
  });

  it('preserves leading dot-dot where there is no root to clamp against', () => {
    expect(normalizePath('..\\..\\a', win)).toBe('..\\..\\a');
    expect(normalizePath('C:..\\b', win)).toBe('C:..\\b');
    expect(normalizePath('C:tmp\\..\\..\\x', win)).toBe('C:..\\x');
  });

  it('returns verbatim paths byte-for-byte unchanged', () => {
    expect(normalizePath('\\\\?\\C:\\a\\..\\b', win)).toBe('\\\\?\\C:\\a\\..\\b');
    expect(normalizePath('\\\\?\\C:\\a/b\\.', win)).toBe('\\\\?\\C:\\a/b\\.');
    expect(normalizePath('\\\\?\\UNC\\h\\s\\..', win)).toBe('\\\\?\\UNC\\h\\s\\..');
  });

  it('clamps dot-dot at the device root', () => {
    expect(normalizePath('\\\\.\\PIPE\\a\\..\\..\\b', win)).toBe('\\\\.\\PIPE\\b');
  });

  it('normalizes the forward-slash device spelling, which Win32 does normalize', () => {
    expect(normalizePath('//./PIPE/name', win)).toBe('\\\\.\\PIPE\\name');
  });

  it('clamps a rooted path at the bare root', () => {
    expect(normalizePath('\\..\\x', win)).toBe('\\x');
  });

  it('canonicalizes separators and collapses doubled ones in the body', () => {
    expect(normalizePath('C:/a//b/', win)).toBe('C:\\a\\b\\');
    expect(normalizePath('a/b\\c', win)).toBe('a\\b\\c');
  });

  it('returns "." when a relative path collapses to nothing', () => {
    expect(normalizePath('a\\..', win)).toBe('.');
    expect(normalizePath('.\\.', win)).toBe('.');
  });

  it('preserves the case of every component', () => {
    expect(normalizePath('c:\\Users\\A', win)).toBe('c:\\Users\\A');
  });
});

describe('windows refusals', () => {
  it('refuses forward-slash and mixed verbatim prefixes as ambiguous', () => {
    expect(codeOf(() => normalizePath('//?/C:/x', win))).toBe('AMBIGUOUS_DEVICE_PREFIX');
    expect(codeOf(() => normalizePath('\\\\?/C:\\x', win))).toBe('AMBIGUOUS_DEVICE_PREFIX');
    expect(codeOf(() => normalizePath('/\\?\\C:\\x', win))).toBe('AMBIGUOUS_DEVICE_PREFIX');
  });

  it('refuses host-only UNC paths', () => {
    expect(codeOf(() => normalizePath('\\\\host', win))).toBe('UNC_MISSING_SHARE');
    expect(codeOf(() => normalizePath('\\\\host\\', win))).toBe('UNC_MISSING_SHARE');
  });

  it('refuses dot-dot or dot where the share name belongs', () => {
    expect(codeOf(() => normalizePath('\\\\host\\..\\x', win))).toBe('UNC_MISSING_SHARE');
    expect(codeOf(() => normalizePath('\\\\host\\.\\x', win))).toBe('UNC_MISSING_SHARE');
  });

  it('refuses empty or dot-dot hosts', () => {
    expect(codeOf(() => normalizePath('\\\\\\x', win))).toBe('UNC_EMPTY_HOST');
    expect(codeOf(() => normalizePath('\\\\', win))).toBe('UNC_EMPTY_HOST');
    expect(codeOf(() => normalizePath('\\\\..\\share\\x', win))).toBe('UNC_EMPTY_HOST');
  });

  it('refuses an empty component where the share belongs', () => {
    expect(codeOf(() => normalizePath('\\\\host\\\\x', win))).toBe('UNC_EMPTY_COMPONENT');
  });

  it('refuses components with trailing dots or spaces outside verbatim paths', () => {
    expect(codeOf(() => normalizePath('C:\\foo.', win))).toBe('TRAILING_DOT_OR_SPACE');
    expect(codeOf(() => normalizePath('C:\\foo \\bar', win))).toBe('TRAILING_DOT_OR_SPACE');
  });

  it('refuses reserved DOS device names, with or without an extension', () => {
    expect(codeOf(() => normalizePath('C:\\NUL', win))).toBe('DOS_DEVICE_NAME');
    expect(codeOf(() => normalizePath('C:\\logs\\nul.txt', win))).toBe('DOS_DEVICE_NAME');
    expect(codeOf(() => normalizePath('com1.tar.gz', win))).toBe('DOS_DEVICE_NAME');
  });

  it('does not confuse ordinary names with device names', () => {
    expect(normalizePath('C:\\NULL\\CONFIG\\com10', win)).toBe('C:\\NULL\\CONFIG\\com10');
  });

  it('refuses colons outside a drive specifier (alternate data streams)', () => {
    expect(codeOf(() => normalizePath('a\\b:stream', win))).toBe('STREAM_SUFFIX');
    expect(codeOf(() => normalizePath('C:\\a\\b:$DATA', win))).toBe('STREAM_SUFFIX');
  });

  it('refuses reserved characters and wildcards', () => {
    expect(codeOf(() => normalizePath('C:\\a<b', win))).toBe('RESERVED_CHARACTER');
    expect(codeOf(() => normalizePath('C:\\logs\\*.txt', win))).toBe('RESERVED_CHARACTER');
    expect(codeOf(() => normalizePath('C:\\a\tb', win))).toBe('RESERVED_CHARACTER');
  });

  it('refuses a bare or empty verbatim prefix', () => {
    expect(codeOf(() => normalizePath('\\\\?\\', win))).toBe('VERBATIM_MISSING_ROOT');
  });

  it('refuses doubled backslashes inside verbatim paths instead of collapsing them', () => {
    expect(codeOf(() => normalizePath('\\\\?\\C:\\a\\\\b', win))).toBe('VERBATIM_EMPTY_COMPONENT');
  });

  it('refuses verbatim UNC paths missing a host or share', () => {
    expect(codeOf(() => normalizePath('\\\\?\\UNC\\host', win))).toBe('UNC_MISSING_SHARE');
    expect(codeOf(() => normalizePath('\\\\?\\UNC\\', win))).toBe('UNC_EMPTY_HOST');
  });

  it('refuses a device prefix with no device name', () => {
    expect(codeOf(() => normalizePath('\\\\.\\', win))).toBe('DEVICE_MISSING_NAME');
    expect(codeOf(() => normalizePath('\\\\.', win))).toBe('DEVICE_MISSING_NAME');
  });

  it('refuses NUL bytes and empty strings like the posix side', () => {
    expect(codeOf(() => normalizePath('C:\\a\u0000b', win))).toBe('NUL_BYTE');
    expect(codeOf(() => normalizePath('', win))).toBe('EMPTY_PATH');
  });
});
