import { describe, expect, it } from 'vitest';
import { PathError, normalizePath, splitPath } from '../src/index.js';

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

describe('posix splitPath', () => {
  it('classifies an absolute path', () => {
    const p = splitPath('/usr/lib/x', posix);
    expect(p.kind).toBe('absolute');
    expect(p.root).toBe('/');
    expect(p.segments).toEqual(['usr', 'lib', 'x']);
    expect(p.trailingSeparator).toBe(false);
  });

  it('classifies a relative path', () => {
    const p = splitPath('docs/readme.txt', posix);
    expect(p.kind).toBe('relative');
    expect(p.root).toBe('');
    expect(p.segments).toEqual(['docs', 'readme.txt']);
  });

  it('keeps dot and dot-dot as raw segments; split does not collapse', () => {
    const p = splitPath('a/./b/../c', posix);
    expect(p.segments).toEqual(['a', '.', 'b', '..', 'c']);
  });

  it('treats exactly two leading slashes as a distinct root', () => {
    const p = splitPath('//net/share/x', posix);
    expect(p.kind).toBe('absolute');
    expect(p.root).toBe('//');
    expect(p.segments).toEqual(['net', 'share', 'x']);
  });

  it('treats three or more leading slashes as a single-slash root', () => {
    expect(splitPath('///x', posix).root).toBe('/');
  });

  it('backslash is an ordinary character, not a separator', () => {
    const p = splitPath('a\\b', posix);
    expect(p.segments).toEqual(['a\\b']);
    expect(normalizePath('a\\b', posix)).toBe('a\\b');
  });

  it('records a trailing separator', () => {
    expect(splitPath('a/b/', posix).trailingSeparator).toBe(true);
    expect(splitPath('a/b', posix).trailingSeparator).toBe(false);
  });
});

describe('posix normalizePath', () => {
  it('collapses dot and dot-dot', () => {
    expect(normalizePath('a/./b/../c', posix)).toBe('a/c');
  });

  it('clamps dot-dot at the root: the parent of / is /', () => {
    expect(normalizePath('/../x', posix)).toBe('/x');
    expect(normalizePath('/..', posix)).toBe('/');
  });

  it('preserves leading dot-dot in relative paths', () => {
    expect(normalizePath('../../a', posix)).toBe('../../a');
    expect(normalizePath('../a/../..', posix)).toBe('../..');
  });

  it('returns "." when a relative path collapses to nothing', () => {
    expect(normalizePath('a/..', posix)).toBe('.');
    expect(normalizePath('./.', posix)).toBe('.');
  });

  it('collapses doubled separators in the body', () => {
    expect(normalizePath('/a//b///c', posix)).toBe('/a/b/c');
  });

  it('preserves the implementation-defined // root and only that root', () => {
    expect(normalizePath('//net/share/x', posix)).toBe('//net/share/x');
    expect(normalizePath('//', posix)).toBe('//');
    expect(normalizePath('///x', posix)).toBe('/x');
    expect(normalizePath('/', posix)).toBe('/');
  });

  it('preserves a trailing separator on a non-empty result', () => {
    expect(normalizePath('a/b/', posix)).toBe('a/b/');
    expect(normalizePath('/a/b/../', posix)).toBe('/a/');
  });
});

describe('posix refusals', () => {
  it('refuses the empty string', () => {
    expect(codeOf(() => normalizePath('', posix))).toBe('EMPTY_PATH');
  });

  it('refuses NUL bytes', () => {
    expect(codeOf(() => normalizePath('/etc/passwd\u0000.png', posix))).toBe('NUL_BYTE');
  });

  it('refuses a missing or bogus flavor at runtime', () => {
    const bad = { flavor: 'windows95' } as unknown as { flavor: 'posix' };
    expect(codeOf(() => normalizePath('/x', bad))).toBe('BAD_FLAVOR');
    expect(codeOf(() => splitPath('/x', undefined as unknown as typeof posix))).toBe('BAD_FLAVOR');
  });

  it('throws PathError instances that carry the offending input', () => {
    try {
      normalizePath('', posix);
      throw new Error('unreachable');
    } catch (e) {
      expect(e).toBeInstanceOf(PathError);
      expect((e as PathError).input).toBe('');
      expect((e as PathError).name).toBe('PathError');
    }
  });
});
