/**
 * Windows parsing and normalization. This file is the reason the library
 * exists, so the load-bearing decisions are spelled out here.
 *
 * The core mistake this file avoids: treating a Windows path as "segments
 * joined by separators" and collapsing dot-dot generically. The root of
 * \\host\share\file is \\host\share\, not \\, and dot-dot cannot climb
 * above it. A generic normalizer turns \\host\share\..\other into
 * \\host\other, which is a path to a DIFFERENT NETWORK SHARE that happens
 * to look tidy. Win32's own GetFullPathName clamps at the share, and so
 * does this file: the host and share are parsed into the root before any
 * dot handling runs, so there is nothing above them for '..' to eat.
 *
 * Two more traps get the same treatment:
 *
 *   'C:tmp' is drive-relative: it names tmp inside the current directory
 *   OF DRIVE C, a per-drive value inherited from CMD-era process state.
 *   Rewriting it to 'C:\tmp' changes which file it names whenever that
 *   current directory is not the drive root. The root here is 'C:' with
 *   no separator, and normalization never invents one.
 *
 *   '\\?\' verbatim paths opt out of Win32 normalization entirely. In
 *   \\?\C:\a\..\b the component '..' is a literal directory name (legal
 *   under the NT namespace), so normalizing it changes a lookup of a real
 *   directory into an escape from it. normalizeWindows returns verbatim
 *   input byte-for-byte unchanged.
 */

import { PathError, requireSaneString, type ParsedPath, type PathKind } from './types.js';
import { collapseDots } from './posix.js';

function isSep(ch: string | undefined): boolean {
  return ch === '\\' || ch === '/';
}

/** Win32 accepts '/' as a separator everywhere except inside \\?\ paths. */
const SEP_RE = /[\\/]/;

/**
 * Characters Win32 refuses in file names, minus the separators (structural)
 * and the colon (handled separately so the error can explain streams).
 * Control characters are included: CreateFile rejects codes 1 through 31.
 */
const RESERVED_RE = /[<>"|?*\u0001-\u001f]/;

/**
 * Names that Win32 resolves to devices no matter what directory they sit
 * in, including with an extension: opening C:\logs\NUL.txt reaches the NUL
 * device on stock Windows, not a file. Windows 11 relaxed some of these,
 * but a path that names a file on one supported Windows and a device on
 * another is exactly the ambiguity this library refuses.
 */
const DOS_DEVICE_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

function validateSegment(seg: string, input: string): void {
  if (seg === '.' || seg === '..') return;

  const reserved = RESERVED_RE.exec(seg);
  if (reserved) {
    throw new PathError(
      'RESERVED_CHARACTER',
      input,
      `Component ${JSON.stringify(seg)} contains ${JSON.stringify(reserved[0])}, which ` +
        'Windows does not allow in file names. A path carrying it cannot name a file, and ' +
        'when the character is ? or * it is usually an unexpanded wildcard: expand the ' +
        'pattern first and pass the concrete paths it matched.',
    );
  }

  if (seg.includes(':')) {
    throw new PathError(
      'STREAM_SUFFIX',
      input,
      `Component ${JSON.stringify(seg)} contains a colon outside a drive specifier. On NTFS ` +
        'that syntax addresses an alternate data stream (name:stream), and lexical comparison ' +
        'cannot tell whether two spellings reach the same stream. Strip the stream suffix and ' +
        'handle it explicitly, or fix the input if the colon was never meant to be there.',
    );
  }

  const last = seg[seg.length - 1];
  if (last === '.' || last === ' ') {
    throw new PathError(
      'TRAILING_DOT_OR_SPACE',
      input,
      `Component ${JSON.stringify(seg)} ends with a ${last === '.' ? 'dot' : 'space'}. Win32 ` +
        'strips trailing dots and spaces before opening, so this path opens a different name ' +
        'than it compares as, a mismatch attackers use to slip past allow-lists. Strip it in ' +
        'the caller if you mean the stripped name, or use a \\\\?\\ verbatim path if the name ' +
        'on disk really ends this way.',
    );
  }

  const dot = seg.indexOf('.');
  const base = (dot === -1 ? seg : seg.slice(0, dot)).toUpperCase();
  if (DOS_DEVICE_NAMES.has(base)) {
    throw new PathError(
      'DOS_DEVICE_NAME',
      input,
      `Component ${JSON.stringify(seg)} is the reserved DOS device name ${base}. On Win32 it ` +
        'resolves to the device in every directory, extension or not, so code that checks the ' +
        'path as a file and then opens it reaches a device instead. Rename the entry, or use ' +
        'a \\\\?\\ verbatim path to address the literal on-disk name.',
    );
  }
}

/**
 * Hosts and shares live in namespaces with different rules than file names:
 * a host may legally end with a dot (an absolute DNS name), and neither can
 * carry an NTFS stream. So they get the reserved-character check only, plus
 * a colon check with a message that points at the real fix for IPv6.
 */
function validateHostOrShare(name: string, input: string, what: 'host' | 'share'): void {
  const reserved = RESERVED_RE.exec(name);
  if (reserved) {
    throw new PathError(
      'RESERVED_CHARACTER',
      input,
      `The UNC ${what} ${JSON.stringify(name)} contains ${JSON.stringify(reserved[0])}, ` +
        `which cannot appear in a ${what} name. The path cannot reach any server as written; ` +
        'fix the input rather than passing it on.',
    );
  }
  if (name.includes(':')) {
    throw new PathError(
      'STREAM_SUFFIX',
      input,
      `The UNC ${what} ${JSON.stringify(name)} contains a colon. If this is an IPv6 address, ` +
        'Windows cannot use colons in UNC hosts: rewrite it in the .ipv6-literal.net form ' +
        '(fe80--1.ipv6-literal.net). Otherwise the colon makes the path unreachable as written.',
    );
  }
}

interface Finished {
  kind: PathKind;
  root: string;
  rawParts: string[];
}

function finish(input: string, f: Finished): ParsedPath {
  const endedWithSep = f.rawParts.length > 0 && f.rawParts[f.rawParts.length - 1] === '';
  // Doubled separators inside the body collapse, matching GetFullPathName.
  // This is safe only because every prefix that gives doubled separators
  // meaning (\\host, \\?, \\.) has already been peeled off into the root.
  const segments = f.rawParts.filter((s) => s !== '');
  for (const seg of segments) validateSegment(seg, input);
  return {
    flavor: 'windows',
    kind: f.kind,
    root: f.root,
    segments,
    trailingSeparator: endedWithSep && segments.length > 0,
  };
}

function parseVerbatim(input: string): ParsedPath {
  // Inside \\?\ only the backslash separates; a forward slash is data.
  const parts = input.slice(4).split('\\');
  const head = parts[0] ?? '';
  if (head === '') {
    throw new PathError(
      'VERBATIM_MISSING_ROOT',
      input,
      'The path is the verbatim prefix \\\\?\\ with nothing after it (or an empty first ' +
        'component). The prefix alone does not name anything: it must be followed by a drive ' +
        'like \\\\?\\C:\\, a volume GUID, or \\\\?\\UNC\\host\\share.',
    );
  }

  let root: string;
  let body: string[];
  if (head.toUpperCase() === 'UNC') {
    const host = parts[1];
    const share = parts[2];
    if (host === undefined || host === '') {
      throw new PathError(
        'UNC_EMPTY_HOST',
        input,
        'The verbatim UNC prefix \\\\?\\UNC\\ is not followed by a host name. Without a host ' +
          'and share the path does not name anything; write \\\\?\\UNC\\host\\share\\file.',
      );
    }
    if (share === undefined || share === '') {
      throw new PathError(
        'UNC_MISSING_SHARE',
        input,
        `The verbatim UNC path names host ${JSON.stringify(host)} but no share. The share is ` +
          'part of the root and a host-only path does not name a file or directory; write ' +
          '\\\\?\\UNC\\host\\share\\file.',
      );
    }
    root = '\\\\?\\' + head + '\\' + host + '\\' + share + '\\';
    body = parts.slice(3);
  } else {
    root = '\\\\?\\' + head + '\\';
    body = parts.slice(1);
  }

  let trailing = false;
  if (body.length > 0 && body[body.length - 1] === '') {
    trailing = true;
    body = body.slice(0, -1);
  }
  for (const seg of body) {
    if (seg === '') {
      throw new PathError(
        'VERBATIM_EMPTY_COMPONENT',
        input,
        'The verbatim path contains a doubled backslash, which would name an empty component. ' +
          'No Windows namespace accepts one, and because \\\\?\\ paths are passed through ' +
          'without normalization this library will not silently collapse it the way it would ' +
          'elsewhere. Remove the extra backslash in the caller.',
      );
    }
    // Deliberately no other validation: '..', 'NUL', trailing dots, and
    // reserved characters are all literal bytes under \\?\, and refusing
    // them here would defeat the one mechanism Windows offers for reaching
    // such names.
  }

  return {
    flavor: 'windows',
    kind: 'verbatim',
    root,
    segments: body,
    trailingSeparator: trailing && body.length > 0,
  };
}

export function parseWindows(input: string): ParsedPath {
  requireSaneString(input);

  // Exact backslashes only. The forward-slash spellings are handled below,
  // and not the way you might hope.
  if (input.startsWith('\\\\?\\')) return parseVerbatim(input);

  if (isSep(input[0]) && isSep(input[1])) {
    const parts = input.slice(2).split(SEP_RE);
    const head = parts[0] ?? '';

    if (head === '?') {
      // //?/ and mixed spellings are the worst case: some Windows APIs
      // normalize them into \\?\ (making the rest literal), others treat
      // them as an ordinary device path and keep normalizing. The same
      // string can therefore name two different objects depending on which
      // API eventually receives it. There is no correct parse, so refuse.
      throw new PathError(
        'AMBIGUOUS_DEVICE_PREFIX',
        input,
        'The path starts with a verbatim-style prefix written with forward slashes or mixed ' +
          'separators (like //?/). Windows only disables normalization for the exact spelling ' +
          '\\\\?\\ with backslashes; other spellings are normalized by some APIs and passed ' +
          'through by others, so the same string can name two different objects. Write \\\\?\\ ' +
          'exactly if you mean a verbatim path, or \\\\.\\ if you mean a device path.',
      );
    }

    if (head === '.') {
      // \\.\ device paths ARE normalized by Win32 (unlike \\?\), so the
      // forward-slash spelling //./ is fine and dot-dot collapses below,
      // clamped at the device: nothing sits above \\.\PIPE\ to climb into.
      const device = parts[1];
      if (device === undefined || device === '') {
        throw new PathError(
          'DEVICE_MISSING_NAME',
          input,
          'The device prefix \\\\.\\ is not followed by a device name. The prefix alone does ' +
            'not name anything; write \\\\.\\PIPE\\name, \\\\.\\C:, or another device path.',
        );
      }
      const reserved = /[<>"|?*\u0001-\u001f]/.exec(device);
      if (reserved) {
        throw new PathError(
          'RESERVED_CHARACTER',
          input,
          `The device name ${JSON.stringify(device)} contains ${JSON.stringify(reserved[0])}, ` +
            'which cannot appear in a device name. Fix the input rather than passing it on.',
        );
      }
      return finish(input, { kind: 'device', root: '\\\\.\\' + device + '\\', rawParts: parts.slice(2) });
    }

    if (head === '') {
      throw new PathError(
        'UNC_EMPTY_HOST',
        input,
        'The path starts with two separators but the host name is empty (three or more leading ' +
          'separators, or nothing after the two). POSIX collapses extra slashes; Windows does ' +
          'not, and \\\\ with no host names nothing. Supply the host, as in \\\\host\\share\\file.',
      );
    }
    if (head === '..') {
      throw new PathError(
        'UNC_EMPTY_HOST',
        input,
        "The component where the UNC host belongs is '..'. Dot-dot cannot appear above a UNC " +
          'root because there is nothing above a host to climb to, and no host is named ' +
          "'..'. This input is usually a relative path that was glued onto a UNC prefix; fix " +
          'the caller that built the string.',
      );
    }
    validateHostOrShare(head, input, 'host');

    const share = parts[1];
    if (share === undefined || (share === '' && parts.length === 2)) {
      throw new PathError(
        'UNC_MISSING_SHARE',
        input,
        `The UNC path names host ${JSON.stringify(head)} but no share. The share name is part ` +
          'of the UNC root, dot-dot cannot climb above it, and a host-only path like ' +
          '\\\\host does not name a file or directory. Include the share, as in ' +
          `\\\\${head}\\share\\file.txt.`,
      );
    }
    if (share === '') {
      throw new PathError(
        'UNC_EMPTY_COMPONENT',
        input,
        'The component where the UNC share belongs is empty (a doubled separator right after ' +
          'the host). Collapsing it would promote the next component to share, silently ' +
          'changing the root that dot-dot clamps against. Remove the extra separator in the ' +
          'caller that built the string.',
      );
    }
    if (share === '.' || share === '..') {
      throw new PathError(
        'UNC_MISSING_SHARE',
        input,
        `The component where the UNC share belongs is '${share}', and no share has that name. ` +
          'Dot handling below a UNC prefix cannot run until a real share establishes the root, ' +
          'because dot-dot must clamp at \\\\host\\share\\ and there is no share to clamp at. ' +
          'This input is usually a relative path glued onto a UNC prefix; fix the caller.',
      );
    }
    validateHostOrShare(share, input, 'share');

    return finish(input, {
      kind: 'unc',
      root: '\\\\' + head + '\\' + share + '\\',
      rawParts: parts.slice(2),
    });
  }

  const first = input[0];
  if (first !== undefined && /[A-Za-z]/.test(first) && input[1] === ':') {
    if (isSep(input[2])) {
      return finish(input, {
        kind: 'drive-absolute',
        root: input.slice(0, 2) + '\\',
        rawParts: input.slice(3).split(SEP_RE),
      });
    }
    // 'C:tmp'. The missing separator is meaningful, not sloppy: the path is
    // relative to the current directory of drive C. Root stays 'C:' with no
    // separator, and nothing downstream may add one.
    return finish(input, {
      kind: 'drive-relative',
      root: input.slice(0, 2),
      rawParts: input.slice(2).split(SEP_RE),
    });
  }

  if (isSep(first)) {
    // '\a' is absolute on whichever drive is current, so it is anchored
    // (dot-dot clamps at '\') but not comparable to a drive-absolute path
    // without process state. compare.ts enforces that separation.
    return finish(input, { kind: 'rooted', root: '\\', rawParts: input.slice(1).split(SEP_RE) });
  }

  return finish(input, { kind: 'relative', root: '', rawParts: input.split(SEP_RE) });
}

/** Kinds whose root pins dot-dot: the parent of the root is the root. */
export function isAnchoredWindows(kind: PathKind): boolean {
  return kind === 'drive-absolute' || kind === 'rooted' || kind === 'unc' || kind === 'device';
}

export function formatWindowsParsed(parsed: ParsedPath): string {
  const collapsed = collapseDots(parsed.segments, isAnchoredWindows(parsed.kind));
  if (collapsed.length === 0) {
    // 'C:' (current directory on C) and '' (current directory) are what the
    // kinds actually mean with no segments left, but '' is not a usable
    // path, so plain relative becomes '.'.
    return parsed.kind === 'relative' ? '.' : parsed.root;
  }
  const tail = parsed.trailingSeparator ? '\\' : '';
  return parsed.root + collapsed.join('\\') + tail;
}

export function normalizeWindows(input: string): string {
  const parsed = parseWindows(input);
  if (parsed.kind === 'verbatim') {
    // Byte-for-byte, on purpose. \\?\C:\a\..\b names a directory literally
    // called '..'; separators stay backslashes because a forward slash is
    // data here; case stays as written. Parsing above still ran, so a
    // structurally broken verbatim path (empty component, missing share)
    // was refused rather than returned.
    return input;
  }
  return formatWindowsParsed(parsed);
}
