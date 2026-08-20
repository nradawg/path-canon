# path-canon

Normalize, split, and compare Windows and POSIX file paths lexically, with zero filesystem access and zero dependencies. The flavor is explicit, dot-dot clamps at the real root, and every ambiguous input is refused with an error that says why.

```ts
import { normalizePath, splitPath, samePath } from 'path-canon';

normalizePath('\\\\host\\share\\..\\other', { flavor: 'windows' });
// '\\\\host\\share\\other'   (not \\host\other: dot-dot cannot leave the share)

splitPath('C:tmp\\x', { flavor: 'windows' });
// { kind: 'drive-relative', root: 'C:', segments: ['tmp', 'x'], ... }

samePath('/a/b/../c', '/a/c', { flavor: 'posix' });   // true
samePath('C:tmp', 'C:\\tmp', { flavor: 'windows' });  // throws PathError, and should
```

Three functions. `splitPath` classifies a path and separates the root from the raw components. `normalizePath` collapses `.` and `..` and canonicalizes separators. `samePath` answers whether two paths canonicalize to the same text, with case handling that matches the flavor. All three throw `PathError` (with a stable `code`) instead of guessing; assert on the code, not the message.

## The bug this library exists to avoid

The naive normalizer everyone writes first is: split on separators, drop empty and `.` components, pop one component per `..`, rejoin. It is four lines, it passes every test built from plain `C:\a\b\c` paths, and it is wrong three different ways on Windows.

**It walks out of UNC shares.** In `\\host\share\..\other` the naive version treats `share` as an ordinary directory and lets `..` eat it, producing `\\host\other`. That is not a tidier spelling of the input. It is a path to a different network share on the same host, with different permissions and different data. The root of a UNC path is `\\host\share\`, and Win32's own GetFullPathName clamps dot-dot there. path-canon parses the host and share into the root before any dot handling runs, so there is nothing above them for `..` to consume: the input normalizes to `\\host\share\other`. The same construction protects device roots (`\\.\PIPE\`), the drive root (`C:\..` is `C:\`), and the bare root (`\..\x` is `\x`).

**It rewrites drive-relative paths.** `C:tmp` does not mean `C:\tmp`. It means `tmp` inside the current directory of drive C, a per-drive value each process inherits. Any normalization that inserts the separator changes which file the path names whenever that directory is not the drive root. Here the root is `C:` with no separator and nothing downstream may add one: `normalizePath('C:tmp')` is `C:tmp`, and `samePath('C:tmp', 'C:\\tmp')` throws `UNDECIDABLE_COMPARISON`, because both `true` and `false` would be guesses about process state.

**It edits verbatim paths.** A path with the exact prefix `\\?\` opts out of Win32 normalization entirely, which means `\\?\C:\a\..\b` names a directory literally called `..` inside `a`. Collapsing it changes a lookup of a real component into an escape from it. `normalizePath` returns verbatim input byte-for-byte unchanged (after structural validation), and `samePath` refuses verbatim input outright: under `\\?\` case behavior depends on per-directory filesystem flags, so no lexical boolean is honest. Forward slashes are data inside verbatim paths, not separators, and the spellings `//?/` and `\\?/` are refused as `AMBIGUOUS_DEVICE_PREFIX` because different Windows APIs disagree about whether to normalize them.

POSIX gets a smaller cousin of the same care: a pathname beginning with exactly two slashes is implementation-defined (POSIX.1-2017, 4.13) and used by Cygwin and some network filesystems as a remote root, so `//net/x` survives normalization while `///x` correctly becomes `/x`.

## Refusals

The module throws instead of answering whenever the answer would depend on state it cannot see or would silently change which file is named. The `PathErrorCode` union lists all of them; the notable ones:

- `UNC_MISSING_SHARE`, `UNC_EMPTY_HOST`: `\\host` alone names nothing, and `\\host\..\x` puts a traversal where the share belongs. These are usually attacker-controlled suffixes glued onto a UNC prefix, and refusing is the only answer that is not a new path.
- `TRAILING_DOT_OR_SPACE`: Win32 strips trailing dots and spaces before opening, so `C:\foo.` opens `C:\foo` while comparing as a different string. Allow-list checks built on that comparison are bypassable, so the input is refused rather than compared.
- `DOS_DEVICE_NAME`: `C:\logs\NUL.txt` reaches the NUL device on stock Windows, in any directory, extension or not.
- `STREAM_SUFFIX`: a colon outside a drive specifier addresses an NTFS alternate data stream, and lexical comparison cannot tell which spellings reach the same stream.
- `BAD_FLAVOR`: the flavor is required and never inferred, because `C:\temp` is a legal POSIX file name for a single file in the current directory.
- `NUL_BYTE`, `EMPTY_PATH`: classic validator-smuggling inputs, rejected at the door.

## What samePath means

`samePath` decides whether two inputs canonicalize to the same path text. That is deliberately narrower than "name the same file": hardlinks, symlinks, `subst` drives, and administrative shares like `\\localhost\C$` can alias distinct canonical paths to one object, and only a filesystem can see that. Within its lexical scope the rules are: Windows roots (drive letters, hosts, shares, device names) always fold case because those namespaces have no case; segments fold according to `caseSensitive`, which defaults to the flavor's filesystem default; trailing separators are ignored; comparisons that would require process state (relative vs absolute, `C:tmp` vs `C:\tmp`, rooted `\x` vs `C:\x`) throw.

## Known limitations

- Lexical only, by design. Nothing here resolves symlinks, checks existence, or knows the working directory. `a/b/../c` and `a/c` compare equal even though they differ when `b` is a symlink; the trailing-slash form of a symlink path resolves differently at the OS level and is likewise out of scope.
- Case folding uses JavaScript `toUpperCase`, which approximates the NTFS `$UpCase` table but disagrees on a few codepoints (German sharp s becomes SS under full uppercasing; NTFS leaves it alone). ASCII and the overwhelming majority of Unicode compare correctly.
- Refusals target stock Win32 semantics. Windows 11 relaxed some DOS device name handling, and per-directory case sensitivity exists on modern NTFS; the library refuses or defaults conservatively rather than modeling per-version behavior.
- The superscript COM device names (COM with a superscript digit) are not detected, only COM1 through COM9 and LPT1 through LPT9.
- There is no join or resolve. Resolution against a base requires deciding whose state the base represents, which is a different library.
- Windows path length limits (260 and 32767) are not enforced; they belong to the API the path is eventually passed to.

## Tests

```
npm ci
npx tsc --noEmit
npx vitest run
```

92 tests cover classification, normalization, comparison, and every refusal. `test/adversarial.test.ts` runs a representative naive normalizer next to path-canon and asserts that the naive answers really are wrong in the documented ways, so a regression toward generic segment collapsing fails visibly rather than quietly.

## License

MIT
