/**
 * Shared types and the error class for path-canon.
 *
 * Everything in this library is lexical: it looks at the characters of a
 * path string and never at a filesystem. That constraint is why several
 * operations refuse instead of answering. A lexical tool that guesses about
 * process state (the current drive, the working directory, a share mapping)
 * returns answers that are wrong in exactly the situations where callers
 * rely on them.
 */

export type Flavor = 'posix' | 'windows';

/**
 * How a path is anchored. The kind decides what dot-dot may climb over,
 * which is the whole reason this library exists.
 *
 * POSIX kinds:
 *   'absolute'        /etc/hosts, and the special two-slash root //net/x
 *   'relative'        docs/readme.txt
 *
 * Windows kinds:
 *   'drive-absolute'  C:\Users\a          root is C:\
 *   'drive-relative'  C:tmp\a             relative to the CWD on drive C
 *   'rooted'          \Users\a            absolute on the current drive
 *   'unc'             \\host\share\a      root is \\host\share\
 *   'device'          \\.\PIPE\name       root is \\.\PIPE\
 *   'verbatim'        \\?\C:\a            never normalized, segments literal
 *   'relative'        docs\readme.txt
 */
export type PathKind =
  | 'absolute'
  | 'relative'
  | 'drive-absolute'
  | 'drive-relative'
  | 'rooted'
  | 'unc'
  | 'device'
  | 'verbatim';

export interface ParsedPath {
  readonly flavor: Flavor;
  readonly kind: PathKind;
  /**
   * The literal root prefix, including its trailing separator when the kind
   * is anchored: '/' or '//' on POSIX, 'C:\', '\', '\\host\share\',
   * '\\.\PIPE\', or '\\?\C:\' on Windows. 'C:' (no separator) for a
   * drive-relative path, and '' for a plain relative path.
   */
  readonly root: string;
  /**
   * The components after the root, exactly as written. splitPath does not
   * collapse '.' or '..'; that is normalizePath's job, because collapsing
   * needs to know what the root is and a caller inspecting segments usually
   * wants to see what the input actually said.
   */
  readonly segments: readonly string[];
  /** True when the input ended with a separator after at least one segment. */
  readonly trailingSeparator: boolean;
}

export interface PathOptions {
  /**
   * Required, never inferred. 'C:\\temp' is a legal POSIX file name (one
   * relative component containing a colon and a backslash), so any guess
   * silently changes which file the path names.
   */
  readonly flavor: Flavor;
}

export interface CompareOptions extends PathOptions {
  /**
   * Defaults to false for 'windows' and true for 'posix', matching what
   * each family of filesystems does by default. Override it when you know
   * the target volume differs (for example a case-sensitive directory on
   * Windows, or a case-insensitive APFS volume).
   */
  readonly caseSensitive?: boolean;
}

export type PathErrorCode =
  | 'BAD_FLAVOR'
  | 'EMPTY_PATH'
  | 'NUL_BYTE'
  | 'RESERVED_CHARACTER'
  | 'STREAM_SUFFIX'
  | 'TRAILING_DOT_OR_SPACE'
  | 'DOS_DEVICE_NAME'
  | 'UNC_EMPTY_HOST'
  | 'UNC_MISSING_SHARE'
  | 'UNC_EMPTY_COMPONENT'
  | 'DEVICE_MISSING_NAME'
  | 'AMBIGUOUS_DEVICE_PREFIX'
  | 'VERBATIM_MISSING_ROOT'
  | 'VERBATIM_EMPTY_COMPONENT'
  | 'VERBATIM_COMPARISON'
  | 'UNDECIDABLE_COMPARISON';

/**
 * Every refusal in this library throws a PathError. Assert on `code`, not
 * on the message text: messages are prose for humans and may be reworded.
 */
export class PathError extends Error {
  readonly code: PathErrorCode;
  readonly input: string;

  constructor(code: PathErrorCode, input: string, message: string) {
    super(message);
    this.name = 'PathError';
    this.code = code;
    this.input = input;
  }
}

/**
 * Runtime validation exists for JavaScript callers; TypeScript callers are
 * already stopped by the types. Guessing the flavor from the string is the
 * one shortcut this library will never take, so the check is loud.
 */
export function requireFlavor(options: PathOptions | undefined, input: string): Flavor {
  const flavor = options?.flavor;
  if (flavor === 'posix' || flavor === 'windows') return flavor;
  throw new PathError(
    'BAD_FLAVOR',
    input,
    `Expected options.flavor to be 'posix' or 'windows', got ${JSON.stringify(flavor)}. ` +
      `The flavor cannot be guessed from the path text: 'C:\\temp' is a legal POSIX ` +
      `file name for a single file in the current directory, and a guess would silently ` +
      `change which file the path names. Pass the flavor of the system the path is for.`,
  );
}

/** Checks shared by both flavors. NUL is the one character no filesystem accepts. */
export function requireSaneString(input: string): void {
  if (input.length === 0) {
    throw new PathError(
      'EMPTY_PATH',
      input,
      'The path is an empty string, which does not name any file or directory. ' +
        'An empty path usually means the value was lost earlier (an unset variable, ' +
        'a bad split, a missing field). Fix the caller instead of treating "" as a path.',
    );
  }
  const nul = input.indexOf('\u0000');
  if (nul !== -1) {
    throw new PathError(
      'NUL_BYTE',
      input,
      `The path contains a NUL byte at index ${nul}. No filesystem accepts NUL in a name, ` +
        'and embedded NUL is a classic way to smuggle a shorter path past a validator that ' +
        'checks the JavaScript string while the OS stops reading at the NUL. Reject the ' +
        'input rather than stripping the byte.',
    );
  }
}
