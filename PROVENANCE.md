# PROVENANCE - vendored bash runtime

This file records exactly what ships in `runtime/win32-x64/`, where it
came from, how it was reduced, and what licenses apply. Nothing here is
generated at install time: the payload is committed to the repository and
verified by SHA256 on every mount.

## Upstream

The payload has TWO source assets. Both come from the same Git for Windows
release, `v2.56.0.windows.2` (latest stable, not a prerelease, published
2026-10-05), and both are downloaded from the same release page prefix
`https://github.com/git-for-windows/git/releases/download/v2.56.0.windows.2/`.

| Asset | What it supplies | Bytes | SHA256 |
| --- | --- | --- | --- |
| `MinGit-2.56.0.2-64-bit.zip` | the shell and the base userland: the MinGit `usr/bin` minus the excluded names below, plus `etc/` and the base license texts | 39806486 | `da35e72aa21c005a5a0d298cfbae110bc1609a815730ea0dde84b01a1b3cd3be` |
| `Git-2.56.0.2-64-bit.tar.bz2` | the named additions below: the base additions (`usr/bin/sleep.exe`, `usr/bin/seq.exe`, 17 command-line tools, 5 DLLs, `usr/share/misc/magic.mgc` and 6 license texts) and the extended POSIX userland listed below (96 files, 1 DLL and 1 license text) | 118485193 | `16ca394bdb94b372267d79e1e10b68763674f73e03e0648202a7971a8a730a84` |

MinGit is the upstream's own minimal, redistributable Git for Windows build, but
it is not a complete `usr/bin`: it ships only the slice of each MSYS2 package
its own tooling needs. `coreutils` is declared in the MinGit archive's
`etc/package-versions.txt` (8.32-5) while `sleep.exe` and `seq.exe` are simply
absent from the archive, and the binary, encoding and inspection tools listed
under What ships are absent as well, so those files cannot be taken from
MinGit. The full Git for Windows installer archive carries the same release's
complete `usr/bin`, and is the pinned, digest-addressed place they come from.

Extraction is mechanical in both cases: the zip is unpacked with the system
`tar` (bsdtar reads zip) and the `.tar.bz2` is decompressed with `bzip2` and
unpacked with `tar`. No patching, no recompilation and no binary rewriting is
performed on any file below; every byte ships as the upstream release wrote it.

## What ships

`runtime/win32-x64/` holds a CURATED subset of the two upstream trees
described above - the payload must be large enough to be a usable shell and
small enough to belong to a plugin package - plus the license texts the
redistributed components require:

| Path | Contents |
| --- | --- |
| `usr/bin/bash.exe` | The upstream `usr/bin/sh.exe` byte-for-byte (upstream ships bash under both names; `bash.exe` is the name kept so the shell's own `$BASH` resolves to `/usr/bin/bash`) |
| `usr/bin/sh.exe` | The same bytes, kept under the upstream name |
| `usr/bin/*.exe` | The payload's userland: bash plus the shell/scripting/text helpers this tool promises |
| `usr/bin/sleep.exe`, `usr/bin/seq.exe` | Two coreutils files MinGit does not ship at all. Taken from the same release's full `Git-2.56.0.2-64-bit.tar.bz2` at `usr/bin/`, byte-for-byte; `coreutils` 8.32-5 (GPL-3.0-or-later), see Licensing |
| `usr/bin/od.exe`, `xxd.exe`, `iconv.exe`, `file.exe`, `base64.exe`, `md5sum.exe`, `sha256sum.exe`, `stat.exe`, `du.exe`, `df.exe`, `chmod.exe`, `ln.exe`, `tee.exe`, `printenv.exe`, `stty.exe`, `dos2unix.exe`, `gzip.exe` | Binary, checksum, encoding and metadata tools MinGit does not ship, taken from the same release's full `Git-2.56.0.2-64-bit.tar.bz2` at `usr/bin/`, byte-for-byte |
| `usr/bin/msys-magic-1.dll`, `msys-bz2-1.dll`, `msys-lzma-5.dll`, `msys-z.dll`, `msys-zstd-1.dll` | The DLL closure those added tools import that the MinGit payload does not already carry (`file`'s compression backends); every other added executable resolves inside the existing payload closure |
| `usr/share/misc/magic.mgc` | `file`'s compiled magic database; without it `file` exits with a missing-magic-file error |
| `usr/bin/msys-*.dll` | The MSYS2 runtime and exactly the DLL closure those executables import (the added `column.exe` needs `msys-smartcols-1.dll` from util-linux, also shipped) |
| `usr/bin/tar.exe`, `usr/bin/unzip.exe`, `usr/bin/zipinfo.exe`, `usr/bin/patch.exe`, `usr/bin/which.exe`, `usr/bin/cygpath.exe`, `usr/bin/ps.exe`, `usr/bin/kill.exe`, `usr/bin/column.exe`, `usr/bin/getopt.exe`, `usr/bin/getconf.exe`, `usr/bin/locale.exe`, `usr/bin/tzset.exe`, and the extended coreutils / bzip2 / dos2unix / gzip-wrapper set listed under Extended userland | Extended POSIX userland from the full archive, byte-for-byte |
| `etc/` | The MSYS2 runtime configuration that makes the payload self-contained (see below) |
| `licenses/` | License texts for everything redistributed (see Licensing) |
| `checksums.sha256` | SHA256 of every other file in this directory, in `sha256sum -c` format |

### Payload inventory

| Fact | Value |
| --- | --- |
| Registered payload files | 217 |
| Payload bytes | 37160373 (35.44 MiB) |
| `usr/bin` regular files | 174 |
| `usr/bin/sleep.exe` SHA256 | `3dfa2435317339e861121c1bd22e57b7b67c204705f00a88b5ac10a0cba87514` |
| `usr/bin/sleep.exe` bytes | 36003 |
| `usr/bin/seq.exe` SHA256 | `6e5c79fce1d50d888b38f5a0a02a314265e733f151e8b9d2c953b363a60d27d0` |
| `usr/bin/seq.exe` bytes | 68488 |
| `bash.exe` SHA256 | `5490d0da5e7cf9d92068cc48fcc590f2bcf8564add8ff91c3b5fe541eb2d72e3` |
| `bash.exe` bytes | 2449886 |
| `msys-2.0.dll` SHA256 | `2a89b7c31b323c42e2fb37900af087aeb27417694e630a210bc75b0369410bc7` |
| Shell version | GNU bash 5.3.15(2)-release (x86_64-pc-cygwin) |

### Why the payload is curated rather than the whole upstream trees

The full MinGit `usr/bin` carries a second, unrelated tool family (OpenSSH,
with the whole Heimdal/Kerberos/OpenSSL closure - about 9 MiB of `msys-*.dll`).
`ssh` is not what this plugin provides, and shipping it would put a
credential-bearing network client inside a DSH profile for no reason. The
vendored set is the shell plus its userland; anything else is reachable from
the session's own tools.

The excluded executables are exactly: `ssh.exe`, `ssh-add.exe`, `ssh-agent.exe`,
`rebase.exe`, `rebaseall`, `chattr.exe`, `lsattr.exe`, `getfacl.exe`,
`gencat.exe`, `getopt.exe`, `gmondump.exe`, `newgrp.exe`, `profiler.exe`,
`cygwin-console-helper.exe`, plus the DLLs only those import. (`getopt.exe` is
kept out of the MinGit copy but is supplied from the full archive's `usr/bin`
in Extended userland below, so the earlier exclusions stay exact for step 4.):
`msys-crypto-3`, `msys-asn1-8`, `msys-cbor-0.11`, `msys-com_err-1`, `msys-crypt-2`,
`msys-fido2-1`, `msys-gssapi-3`, `msys-hcrypto-4`, `msys-heimbase-1`, `msys-heimntlm-0`,
`msys-hx509-5`, `msys-krb5-26`, `msys-roken-18`, `msys-sqlite3-0`, `msys-wind-0`.

The reduction was verified by PE-import analysis, not by guessing: the import
table of every kept executable was walked transitively, and every non-kept DLL
appears in no kept file's closure. The kept DLLs are exactly `msys-2.0`,
`msys-gcc_s-seh-1`, `msys-gmp-10`, `msys-iconv-2`, `msys-intl-8`, `msys-mpfr-6`,
`msys-ncursesw6`, `msys-pcre-1`, `msys-readline8`, plus the five the added
`file` imports from the full archive: `msys-magic-1`, `msys-bz2-1`,
`msys-lzma-5`, `msys-z` and `msys-zstd-1`, and `msys-smartcols-1` for the
extended `column.exe`.

Additional files are taken from the second source asset rather than MinGit,
because MinGit does not contain them at all: `usr/bin/sleep.exe` and
`usr/bin/seq.exe` (`coreutils` 8.32-5). The same holds for the binary, checksum,
encoding and inspection tools MinGit omits — `od`, `base64`, `md5sum`,
`sha256sum`, `stat`, `du`, `df`, `chmod`, `ln`, `tee`, `printenv` and `stty`
(`coreutils` 8.32-5), `gzip` 1.15-1, `xxd` (`vim` 9.2.1054-1), `iconv`
(`libiconv` 1.19-1), `dos2unix` 7.5.7-1 and `file` 5.48-1 — and for the
Extended userland below (the remaining coreutils, `tar`, `unzip`, `bzip2`,
`patch`, `which`, `ps`, `cygpath`, `column`, their wrappers and aliases). Their
import tables were walked the same way: every added executable resolves inside
the shipped DLL closure. `file` imports `msys-magic-1.dll` and its four
compression DLLs (`msys-bz2-1`, `msys-lzma-5`, `msys-z`, `msys-zstd-1`) and needs
`usr/share/misc/magic.mgc` at runtime; `column.exe` imports
`msys-smartcols-1.dll` (util-linux), which is supplied with it. `hexdump` is not
included because neither upstream asset ships it.

The selection rule for the second asset stays a named-file rule, never a
wildcard: the full installer archive carries far more than the payload needs
(Perl, Tcl/Tk, a full vim install, mintty, OpenSSH, curl and their whole
dependency closure).

### Extended userland

The initial extraction shipped only the shell and the tools named by the package. The
following 96 files are copied from the same `Git-2.56.0.2-64-bit.tar.bz2` at
`usr/bin/` and `usr/share/licenses/unzip/` (named-file rule, never a wildcard),
completing the POSIX userland against a Git for Windows installation:

- **Coreutils completions (56):** `[.exe`, `arch.exe`, `base32.exe`, `chgrp.exe`,
  `chown.exe`, `cksum.exe`, `csplit.exe`, `dd.exe`, `dir.exe`, `dircolors.exe`,
  `expand.exe`, `factor.exe`, `fmt.exe`, `fold.exe`, `groups.exe`, `hostid.exe`,
  `hostname.exe`, `id.exe`, `install.exe`, `join.exe`, `link.exe`, `logname.exe`,
  `mkfifo.exe`, `mknod.exe`, `nice.exe`, `nl.exe`, `nohup.exe`, `nproc.exe`,
  `numfmt.exe`, `paste.exe`, `pinky.exe`, `pr.exe`, `ptx.exe`, `realpath.exe`,
  `sha1sum.exe`, `sha224sum.exe`, `sha384sum.exe`, `sha512sum.exe`, `shred.exe`,
  `shuf.exe`, `split.exe`, `stdbuf.exe`, `sum.exe`, `sync.exe`, `tac.exe`,
  `timeout.exe`, `truncate.exe`, `tsort.exe`, `tty.exe`, `unexpand.exe`,
  `unlink.exe`, `users.exe`, `vdir.exe`, `who.exe`, `whoami.exe`, `yes.exe`.
- **Archivers, compressors and patch (8):** `tar.exe`, `unzip.exe`, `zipinfo.exe`,
  `bzip2.exe`, `bunzip2.exe`, `bzcat.exe`, `bzip2recover.exe`, `patch.exe`, plus
  the 16 shell wrappers `gunzip`, `zcat`, `uncompress`, `gzexe`, `zcmp`, `zdiff`,
  `zegrep`, `zfgrep`, `zgrep`, `bzcmp`, `bzdiff`, `bzegrep`, `bzfgrep`, `bzgrep`,
  `egrep`, `fgrep`.
- **System and text helpers (10):** `which.exe`, `cygpath.exe`, `ps.exe`,
  `kill.exe`, `getconf.exe`, `locale.exe`, `getopt.exe`, `tzset.exe`, `column.exe`,
  `gawk.exe` (byte-identical alias of the shipped `awk.exe`), plus the dos2unix
  aliases `unix2dos.exe`, `u2d.exe`, `d2u.exe`, `mac2unix.exe`, `unix2mac.exe`.
- **Supporting library and license (2):** `msys-smartcols-1.dll` (imported by
  `column.exe`) and `usr/share/licenses/unzip/LICENSE` (shipped as
  `licenses/unzip-LICENSE.txt`).

The PE import closure of every added executable was walked as before: it resolves
inside the shipped DLL set once `msys-smartcols-1.dll` is included; no other new
DLL is required. `less`, `vim`, `nano`, `tig`, `mintty`, `winpty`, `perl`,
`openssl`, `gpg*`, `ssh*`, `scp`, `sftp`, `p11-kit`, `trust`, `strace`, `cygcheck`,
`rebase*`, `ldd`, `locate`/`updatedb`, `mount`/`umount`, `setfacl`/`getfacl`,
`chattr`/`lsattr`, `passwd`, `chroot`, `newgrp`, `regtool` and the other
administration, terminal and credential-bearing tools remain excluded for the
same reasons (size, interactive UI, credential surface, or missing host data).

### Why `etc/` is part of the payload

The MSYS2 runtime resolves its own root from the executable's location. Two
files decide whether the payload is a self-contained userland or a shell that
resolves its tools against the host:

- `etc/fstab` declares the `usertemp` mount for `/tmp`. Without it, `/tmp` does
  not resolve and MSYS prints `bash.exe: warning: could not find /tmp,
  please create!` on every start, losing a working scratch directory.
- Everything else under `etc/` keeps the payload's own configuration
  (`profile`, `bash.bashrc`, `nsswitch.conf`, `msystem`, and the
  `msystem.d/` and `profile.d/` fragments) inside the package instead of
  inheriting whatever a host Git for Windows install left behind.

`etc/ssh` is deliberately NOT vendored: the payload ships no ssh client, so
its configuration would be dead weight.

### Payload integrity

- `runtime/win32-x64/checksums.sha256` registers every file in the directory
  except itself, in `sha256sum -c` format.
- The host half verifies the whole manifest BEFORE the tool is registered
  (`resolveRuntime` in `src/runtime.ts`). A mismatch refuses the mount with the
  first offending path; a tampered or half-installed payload never runs a
  model-authored command.
- The repository `.gitattributes` pins the payload's binaries (`*.exe`,
  `*.dll`) as `binary`, so a Windows checkout cannot rewrite the bytes the
  digests cover.

## Licensing

Git for Windows is a distribution of many upstream projects, and the parts of
it this package redistributes are licensed under GPL-2.0-or-later and
GPL-3.0-or-later among others. The corresponding texts ship with the payload
in `runtime/win32-x64/licenses/`, so the vendored binaries are never distributed
without their notices.

The Git for Windows umbrella license (`git-for-windows-LICENSE.txt`) is
reproduced verbatim from the upstream archive, together with every license
text that archive itself ships for the components below. For components whose
MSYS2 package ships no license text inside either upstream archive (bash,
msys2-runtime, coreutils, sed, grep, gawk, findutils, diffutils, dash, tar,
patch, which, util-linux and libsmartcols), the canonical upstream text of the
license named by the MSYS2 package is vendored instead and listed as such.

`sleep.exe` and `seq.exe`, like the `coreutils` additions taken from the full
tarball (`od`, `base64`, `md5sum`, `sha256sum`, `stat`, `du`, `df`, `chmod`,
`ln`, `tee`, `printenv`, `stty`), belong to `coreutils` (8.32-5, the version
the MinGit archive itself declares in `etc/package-versions.txt`), which is
GPL-3.0-or-later. Neither source archive ships a coreutils license text, so the
already-vendored canonical `GPL-3.0.txt` covers them exactly as it covers the
coreutils members that came from MinGit (`sort`, `head`, `tail`, `wc`, `uniq`,
`tr`, `expr`, `test`, `cp`, `mv`, `rm`, `cat`). `gzip` (1.15-1) is also
GPL-3.0-or-later and covered by the same text; `iconv` (`libiconv` 1.19-1) is
covered by the already-vendored libiconv texts.

The remaining additions carry their own license files, copied verbatim from
the same archive: `file` (BSD-style), `dos2unix` (FreeBSD style), `xxd` (`vim`
9.2.1054-1's license), `unzip`/`zipinfo` (Info-ZIP, from
`usr/share/licenses/unzip/LICENSE`), together with the three compression
libraries behind `file`'s DLL closure — `zstd` (BSD), `bzip2` (BSD-style)
and `xz` (0BSD); `zlib` already had its text vendored. `tar`, `patch`, `which`
and the extended coreutils are GPL-3.0-or-later covered by `GPL-3.0.txt`;
`util-linux` (`column`, `getopt`) is GPL-2.0-or-later covered by `GPL-2.0.txt`,
and `libsmartcols` (`msys-smartcols-1.dll`) is LGPL-2.1-or-later covered by
`LGPL-2.1.txt`.

| Vendored file | Applies to | License |
| --- | --- | --- |
| `git-for-windows-LICENSE.txt` | the Git for Windows distribution as a whole | GPL-2.0 |
| `GPL-3.0.txt` | bash, msys2-runtime (Cygwin, including `cygpath`, `ps`, `kill`, `getconf`, `locale`, `tzset`), coreutils (including `sleep.exe`, `seq.exe`, the initial additions and the 56 extended coreutils tools), gzip (including the gunzip/zcat/gzexe/zdiff wrapper scripts), tar, patch, which, sed, grep (including egrep/fgrep wrappers), gawk, findutils, diffutils | GPL-3.0-or-later |
| `GPL-2.0.txt` | dash, gmp, util-linux (`column.exe`, `getopt.exe`), and the GPLv2 components of the distribution | GPL-2.0 |
| `LGPL-2.1.txt` | libiconv, libintl (gettext-runtime), libxcrypt, libsmartcols (`msys-smartcols-1.dll`) | LGPL-2.1-or-later |
| `LGPL-3.0.txt` | mpfr, gmp (dual) | LGPL-3.0-or-later |
| `gcc-libs-RUNTIME.LIBRARY.EXCEPTION.txt` | libgcc_s (msys-gcc_s-seh-1.dll) | GCC Runtime Library Exception |
| `ncurses-LICENSE` | ncurses (msys-ncursesw6.dll) | MIT-style |
| `libpcre-LICENCE.txt` | PCRE1 (msys-pcre-1.dll) | BSD-3-Clause |
| `libiconv-COPYING.txt`, `libiconv-COPYING.LIB.txt` | libiconv (msys-iconv-2.dll) | LGPL-2.1-or-later |
| `gettext-runtime-COPYING.txt`, `gettext-runtime-COPYING.LIB.txt` | GNU gettext runtime (msys-intl-8.dll) | LGPL-2.1-or-later |
| `libffi-LICENSE.txt` | libffi | MIT |
| `expat-COPYING.txt` | Expat | MIT |
| `zlib-LICENSE` | zlib (msys-z.dll) | Zlib |
| `file-COPYING.txt` | file / libmagic (`file.exe`, `msys-magic-1.dll`) | BSD-style |
| `dos2unix-LICENSE.txt` | dos2unix (including the unix2dos/u2d/d2u/mac2unix/unix2mac aliases) | FreeBSD style |
| `vim-license.txt` | xxd (`vim` 9.2.1054-1) | Vim license |
| `unzip-LICENSE.txt` | unzip, zipinfo (Info-ZIP) | Info-ZIP |
| `zstd-LICENSE` | Zstandard (`msys-zstd-1.dll`) | BSD |
| `bzip2-LICENSE` | bzip2 (`msys-bz2-1.dll`, `bzip2`/`bunzip2`/`bzcat`/`bzip2recover` and the bz* wrapper scripts) | BSD-style |
| `xz-COPYING.0BSD.txt` | XZ Utils / liblzma (`msys-lzma-5.dll`) | 0BSD |
| `libcbor-LICENSE.md` | libcbor | MIT |
| `libfido2-LICENSE.txt` | libfido2 | BSD-2-Clause |
| `heimdal-LICENSE.txt` | Heimdal | BSD-3-Clause |
| `libopenssl-LICENSE.txt` | OpenSSL | Apache-2.0 |
| `libsqlite-LICENSE` | SQLite | Public domain |
| `openssh-LICENCE.txt` | OpenSSH (carried because the MinGit archive ships it for the runtime family; no ssh client is vendored here) | BSD-style |

The package's own source code is Apache-2.0, matching the rest of this
repository. The vendored payload keeps its own licenses; the two do not mix,
which is why the payload sits in its own directory with its own `licenses/`
tree rather than being folded into the package's source.

## Reproducing this payload

Both assets are required; the payload cannot be rebuilt from either one alone.

1. Download `MinGit-2.56.0.2-64-bit.zip` from
   `https://github.com/git-for-windows/git/releases/download/v2.56.0.windows.2/MinGit-2.56.0.2-64-bit.zip`
   and verify its SHA256 is
   `da35e72aa21c005a5a0d298cfbae110bc1609a815730ea0dde84b01a1b3cd3be`.
2. Download `Git-2.56.0.2-64-bit.tar.bz2` from
   `https://github.com/git-for-windows/git/releases/download/v2.56.0.windows.2/Git-2.56.0.2-64-bit.tar.bz2`
   and verify its SHA256 is
   `16ca394bdb94b372267d79e1e10b68763674f73e03e0648202a7971a8a730a84`.
   A snapshot whose digest does not match is unusable: stop rather than
   reselecting bytes.
3. Extract the zip with `tar -xf <zip> -C <dir>` (bsdtar handles zip).
4. Copy `usr/bin/*` EXCEPT the excluded names listed above, copy
   `usr/bin/sh.exe` to `usr/bin/bash.exe`, and copy `etc/` minus `etc/ssh`.
5. Extract the named additions from the tarball by path (no wildcard):
   `usr/bin/sleep.exe`, `usr/bin/seq.exe`, the 17 tools
   `usr/bin/{od,xxd,iconv,file,base64,md5sum,sha256sum,stat,du,df,chmod,ln,tee,printenv,stty,dos2unix,gzip}.exe`,
   the DLLs `usr/bin/{msys-magic-1,msys-bz2-1,msys-lzma-5,msys-z,msys-zstd-1}.dll`,
   and `usr/share/misc/magic.mgc`, plus the Extended userland files named in that
   section (the 56 coreutils files, 8 archiver/compressor/patch tools, 16 shell
   wrappers, 10 helpers, 5 dos2unix aliases and `usr/bin/msys-smartcols-1.dll`);
   copy each to the same path under `runtime/win32-x64/`. Confirm `sleep.exe` is 36003 bytes /
   `3dfa2435317339e861121c1bd22e57b7b67c204705f00a88b5ac10a0cba87514` and
   `seq.exe` is 68488 bytes /
   `6e5c79fce1d50d888b38f5a0a02a314265e733f151e8b9d2c953b363a60d27d0`.
6. Copy the license texts into `licenses/`. `GPL-3.0.txt` already covers the
   `coreutils` files, `gzip`, `tar`, `patch`, `which` and the extended coreutils;
   `GPL-2.0.txt` covers util-linux (`column`, `getopt`), `LGPL-2.1.txt` covers
   libsmartcols (`msys-smartcols-1.dll`), and `unzip-LICENSE.txt` is copied from
   `usr/share/licenses/unzip/LICENSE`; `file`, `dos2unix`, `vim` (for `xxd`),
   `zstd`, `bzip2` and `xz` each have their own text in the archive, copied from
   `usr/share/licenses/<pkg>/` (`ucrt64/share/licenses/<pkg>/` for the three
   compression libraries).
7. Regenerate `checksums.sha256` over the result, in LF, so it registers 217
   files and 37160373 bytes.

A packaging-time verification script that performs steps 1-7 and checks the
result against a committed manifest is listed as follow-up work in the package
README; this file records what the committed payload IS.
