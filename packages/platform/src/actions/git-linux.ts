// Fixed, local Git operations only. The project, registration, requested
// revision and permission to change files are checked in live/worktree.ts.
// No shell, global configuration, hooks, developer tools or network access.
// https://docs.kernel.org/userspace-api/landlock.html
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { checkoutSlug, registrationName } from './worktree-indexing.ts';
import { os } from '../os.ts';
import { available } from '../capabilities.ts';

const python = '/usr/bin/python3';

export function linuxWorktreeAvailable() {
  return (
    os === 'linux' && available('git-worktrees') && existsSync(python) && existsSync('/usr/bin/git')
  );
}

// This launcher runs with only the environment supplied by the worktree
// runner. Unsupported architectures, kernels, policies and libraries fail
// closed. Git and the subprocesses it spawns inherit both restrictions.
const launcher = String.raw`
import ctypes as c, errno, os, struct, sys
from os.path import basename, dirname, join, realpath

# Linux uapi/linux/landlock.h, filesystem ABI 3 (including truncate).
# Syscall numbers are shared by x86_64 and aarch64.
def check(result):
    if result < 0: raise OSError(c.get_errno())
    return result
lib = c.CDLL(None, use_errno=True)
sec = c.CDLL("libseccomp.so.2")
if os.uname().machine not in ("aarch64", "x86_64") or lib.syscall(444, 0, 0, 1) < 3:
    sys.exit(1)
check(lib.prctl(38, 1, 0, 0, 0))  # PR_SET_NO_NEW_PRIVS
sec.seccomp_init.restype = c.c_void_p
ctx = c.c_void_p(sec.seccomp_init(0x7fff0000))
if not ctx: sys.exit(1)
for name in ("socket", "connect", "ptrace", "process_vm_writev", "io_uring_setup"):
    nr = check(sec.seccomp_syscall_resolve_name(name.encode("ascii")))
    check(sec.seccomp_rule_add(ctx, 0x50000 | errno.EACCES, nr, 0))
check(sec.seccomp_load(ctx))
sec.seccomp_release(ctx)

execute, write, read, listing, rmdir, unlink, _, mkdir, create, _, _, _, link, refer, truncate = [1<<i for i in range(15)]
ro = read | listing
files = write | create | unlink | truncate
rw = files | mkdir | rmdir
mask = c.c_uint64((1<<15)-1)
rules = check(lib.syscall(444, c.byref(mask), 8, 0))

def grant(path, access, make=False, fresh=False):
    # Walk one component at a time. Never grant a redirected folder or
    # create a parent through a link in the repository.
    if not path.startswith("/") or path == "/": sys.exit(1)
    parts = path[1:].split("/")
    fd = os.open("/", os.O_PATH)
    for index, part in enumerate(parts):
        if part in ("", ".", ".."): sys.exit(1)
        last = index == len(parts) - 1
        if make or (fresh and last):
            try: os.mkdir(part, 0o700, dir_fd=fd)
            except FileExistsError:
                if fresh and last: raise
        flags = os.O_NOFOLLOW | os.O_PATH
        if not last or access & listing: flags |= os.O_DIRECTORY
        child = os.open(part, flags, dir_fd=fd)
        os.close(fd)
        fd = child
    check(lib.syscall(445, rules, 1, struct.pack("=Qi", access, fd), 0))
    os.close(fd)

mode, src, common, dest, scratch, namespace, registration = sys.argv[1:8]
import re
if namespace not in ("uuli","feat") and not re.fullmatch("uuli/[a-z0-9_-]{1,32}", namespace): sys.exit(1)
git = "/usr/bin/git"
grant(git, execute | read)
for folder in ("/usr/lib", "/usr/lib64", "/usr/share/git-core"):
    if os.path.isdir(folder): grant(realpath(folder), ro)
for loader in ("/lib/ld-linux-aarch64.so.1", "/lib64/ld-linux-x86-64.so.2"):
    if os.path.exists(loader): grant(realpath(loader), execute | read)
for path in ("/etc/ld.so.cache", "/etc/passwd", "/etc/group", "/dev/urandom"):
    if os.path.exists(path): grant(path, read)
grant("/dev/null", read | write)
grant(src, ro)
grant(common, ro)
if mode == "create":
    grant(join(common, "worktrees"), ro | rw, make=True)
    for parent in (common, join(common, "logs")):
        grant(join(parent, "refs", "heads", namespace), ro | files, make=True)
    if os.path.lexists(join(common, "worktrees", registration)): sys.exit(1)
    grant(dest, ro | rw | link | refer, fresh=True)
elif mode == "worker":
    if not namespace.startswith("uuli/"): sys.exit(1)
    grant(join(common,"worktrees",registration),ro|rw)
    grant(join(common,"objects"),ro|rw|refer)
    for parent in (common,join(common,"logs")):
        grant(join(parent,"refs","heads",namespace),ro|files)
    grant(dest,ro|rw|refer)
elif mode in ("remove", "unregister"):
    parent = join(common, "worktrees")
    grant(join(parent, registration), ro | rw)
    grant(parent, ro | rmdir)
    if mode == "remove":
        grant(dest, ro | unlink | rmdir)
        grant(dirname(dest), listing | rmdir)
else:
    if os.getcwd() == dest and dest != src: grant(dest, ro)
    if mode == "snapshot":
        grant(scratch, ro | rw)
        grant(join(common, "objects"), ro | rw | refer)
    elif mode != "inspect": sys.exit(1)
check(lib.syscall(446, rules, 0))
os.close(rules)
os.environ.update(GIT_EXEC_PATH="/usr/bin")
os.environ.setdefault("GIT_COMMITTER_NAME","Uuli")
os.environ.setdefault("GIT_COMMITTER_EMAIL","uuli@localhost")
os.execv(git, [git, "-c", "gc.auto=0", "-c", "maintenance.auto=false", *sys.argv[8:]])
`;

type Target = { source: string; folder: string; common: string; branch: string };

export function linuxWorktreeCommand(
  tree: Target,
  args: string[],
  mode: 'worker' | 'inspect' | 'snapshot' | 'create' | 'remove' | 'unregister',
  scratch?: string
) {
  if (!linuxWorktreeAvailable() || basename(tree.common) !== '.git') return null;
  const { source, common, folder, branch } = tree;
  // Legacy callers use 'create' for readback too. Never give that write access.
  if (mode === 'create' && (args[0] === 'rev-parse' || args[0] === 'status')) mode = 'inspect';
  const same = (...expected: string[]) =>
    args.length === expected.length && expected.every((word, i) => word === args[i]);
  const worker = /^uuli\/[a-z0-9_-]{1,32}\/[a-z0-9_-]{1,32}$/.test(branch);
  if (mode === 'create' || mode === 'remove' || mode === 'unregister' || mode === 'worker') {
    const name = checkoutSlug(basename(folder), 'linux');
    if (
      basename(dirname(folder)) !== 'Uuli Worktrees' ||
      !name ||
      (!worker && branch !== 'uuli/' + name && !/^feat\/[a-z0-9][a-z0-9-]{0,62}$/.test(branch)) ||
      folder === source
    )
      return null;
    if (mode === 'worker') {
      const prefix = [
        '--git-dir=.git',
        '--work-tree=.',
        '--literal-pathspecs',
        '--no-replace-objects',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'gc.auto=0',
        '-c',
        'maintenance.auto=false',
        '-c',
        'merge.autoStash=false',
        '-c',
        'rerere.enabled=false',
        '-c',
        'merge.verifySignatures=false'
      ];
      if (!worker || !prefix.every((word, i) => args[i] === word)) return null;
      const files = args.slice(prefix.length + 3);
      const sha = args.at(-1) ?? '';
      const stage =
        files.length &&
        same(...prefix, 'add', '-A', '--', ...files) &&
        files.every((path) =>
          path.split('/').every((p) => !!p && p !== '.' && p !== '..' && p.toLowerCase() !== '.git')
        );
      const commit = same(
        ...prefix,
        'commit',
        '--quiet',
        '--no-verify',
        '--no-gpg-sign',
        '-m',
        'Save isolated worker changes'
      );
      const merge =
        branch.endsWith('/integrated') &&
        /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha) &&
        same(
          ...prefix,
          'merge',
          '--no-ff',
          '--no-edit',
          '--no-gpg-sign',
          '--no-verify',
          '--no-overwrite-ignore',
          '-m',
          'Combine worker changes',
          '--',
          sha
        );
      if (!stage && !commit && !merge) return null;
    } else if (mode === 'create') {
      const sha = args[8] ?? '';
      if (
        !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha) ||
        !same('worktree', 'add', '--quiet', '--no-track', '-b', branch, '--', folder, sha)
      )
        return null;
    } else if (
      !same('worktree', 'remove', '--', folder) &&
      !(mode === 'remove' && same('worktree', 'remove', '--force', '--', folder))
    )
      return null;
  } else if (mode === 'snapshot') {
    if (!scratch || !/^uuli-tree-[a-zA-Z0-9]{6}$/.test(basename(scratch))) return null;
    const index = args.findIndex((arg) => !arg.startsWith('-') && !arg.includes('='));
    if (index < 0 || !['config', 'ls-files', 'add', 'write-tree'].includes(args[index]))
      return null;
    if (args[index] === 'add' && !args.includes('--pathspec-from-file=' + join(scratch, 'paths')))
      return null;
  } else {
    const verb = args.find((arg) => !arg.startsWith('-'));
    if (
      !verb ||
      ![
        'rev-parse',
        'status',
        'merge-base',
        'for-each-ref',
        'check-ignore',
        'diff',
        'ls-tree',
        'ls-files',
        'log',
        'worktree'
      ].includes(verb)
    )
      return null;
    if (verb === 'worktree' && args[args.indexOf(verb) + 1] !== 'list') return null;
  }
  return [
    python,
    '-I',
    '-S',
    '-c',
    launcher,
    mode,
    source,
    common,
    folder,
    scratch ?? '',
    worker ? branch.split('/').slice(0, 2).join('/') : branch.startsWith('feat/') ? 'feat' : 'uuli',
    registrationName(basename(folder), 'linux')
  ];
}
