// A parked Claude executable may access its own login file, never other profile
// settings or history. Use the kernel before exec, with no unsandboxed retry.
import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ownProfileDir } from '../agent-env.ts';

const kernel = String.raw`
import ctypes as c, errno, os, stat, struct, sys
from os.path import realpath
lib = c.CDLL(None, use_errno=True)
def check(code):
    if code < 0: raise OSError(c.get_errno())
    return code

if os.uname().machine not in ('aarch64', 'x86_64') or lib.syscall(444, 0, 0, 1) < 3:
    sys.exit(1)
check(lib.prctl(38, 1, 0, 0, 0))
sec = c.CDLL('libseccomp.so.2')
sec.seccomp_init.restype = c.c_void_p
ctx = c.c_void_p(sec.seccomp_init(0x7fff0000))
if not ctx: sys.exit(1)
for name in ('ptrace', 'process_vm_readv', 'process_vm_writev', 'io_uring_setup',
             'fchmod', 'fchmodat', 'fchown', 'fchownat', 'setxattr', 'lsetxattr', 'fsetxattr',
             'removexattr', 'lremovexattr', 'fremovexattr', 'pidfd_getfd'):
    nr = check(sec.seccomp_syscall_resolve_name(name.encode('ascii')))
    check(sec.seccomp_rule_add(ctx, 0x50000 | errno.EACCES, nr, 0))
for nr in ([452, 90, 92, 94] if os.uname().machine == 'x86_64' else [452]):
    # fchmodat2, and legacy chmod, chown and lchown on x86.
    check(sec.seccomp_rule_add(ctx, 0x50000 | errno.EACCES, nr, 0))
check(sec.seccomp_load(ctx))
sec.seccomp_release(ctx)
execute, write, read, listing, rmdir, unlink, _, mkdir, create, _, _, _, link, refer, truncate = [1<<i for i in range(15)]
mask = c.c_uint64((1<<15)-1)
rules = check(lib.syscall(444, c.byref(mask), 8, 0))
def grant(path, rights, expected=None):
    if not path.startswith('/') or path == '/' or realpath(path) != path: sys.exit(1)
    handle = os.open('/', os.O_PATH)
    for part in path[1:].split('/'):
        child = os.open(part, os.O_PATH | os.O_NOFOLLOW, dir_fd=handle)
        os.close(handle)
        handle = child
    actual = os.fstat(handle)
    if stat.S_ISLNK(actual.st_mode) or (expected and not os.path.samestat(expected, actual)):
        sys.exit(1)
    check(lib.syscall(445, rules, 1, struct.pack('=Qi', rights, handle), 0))
    os.close(handle)

`;
export const linuxClaudeLauncher =
  kernel +
  String.raw`
exe, login = sys.argv[1:3]
st = os.lstat(login)
if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_uid != os.getuid() or st.st_mode & 0o077: sys.exit(1)
grant(exe, execute | read)
grant(login, read, st)
` +
  runtime();
export const linuxAcpLauncher =
  kernel +
  String.raw`
import json
exe = sys.argv[1]
grant(exe, execute | read)
payload = json.loads(sys.argv[2])
reads = payload if isinstance(payload, list) else payload.get('reads', [])
write_files = [] if isinstance(payload, list) else payload.get('writeFiles', [])
for path in reads:
    if os.path.isdir(path): grant(path, read | listing)
    elif os.path.isfile(path): grant(path, read)
for path in write_files:
    if os.path.isfile(path): grant(path, read | write | truncate)
` +
  runtime();
export const linuxAcpBridgeLauncher =
  kernel +
  String.raw`
import json
exe = sys.argv[1]
grant(exe, execute | read)
payload = json.loads(sys.argv[2])
for path in payload['reads']:
    if os.path.isdir(path): grant(path, read | listing)
    elif os.path.isfile(path): grant(path, read)
for path in payload['execs']:
    if os.path.isfile(path): grant(path, execute | read)
for path in payload.get('writes', []):
    if os.path.isdir(path): grant(path, read | listing | write | mkdir | create | rmdir | unlink | link | refer | truncate)
for path in payload.get('writeFiles', []):
    if os.path.isfile(path): grant(path, read | write | truncate)
` +
  runtime();
function runtime() {
  return String.raw`
grant(os.getcwd(), read | listing | write | mkdir | create | rmdir | unlink | link | refer | truncate)
for path in ('/usr/lib', '/usr/lib64', '/usr/share/zoneinfo', '/etc/ssl/certs', '/etc/pki/tls/certs'):
    if os.path.isdir(path): grant(realpath(path), read | listing)
for path in ('/lib/ld-linux-aarch64.so.1', '/lib64/ld-linux-x86-64.so.2'):
    if os.path.exists(path): grant(realpath(path), read | execute)
for path in ('/etc/ld.so.cache', '/etc/passwd', '/etc/group', '/etc/localtime', '/etc/hosts',
             '/etc/nsswitch.conf', '/etc/resolv.conf', '/etc/gai.conf', '/etc/pki/tls/cert.pem',
             '/dev/urandom', '/dev/random', '/proc/meminfo', '/proc/cpuinfo', '/proc/self/maps',
             '/proc/self/status', '/proc/self/stat', '/proc/self/cgroup'):
    if os.path.isfile(path): grant(realpath(path), read)
grant('/dev/null', read | write)
check(lib.syscall(446, rules, 0))
os.close(rules)
os.execv(exe, [exe, *sys.argv[3:]])
`;
}

export function linuxClaude(executable: string, cwd: string, env: NodeJS.ProcessEnv) {
  const profile = join(homedir(), '.claude');
  const login = join(profile, '.credentials.json');
  const file = lstatSync(login);
  if (
    !ownProfileDir(profile) ||
    !file.isFile() ||
    file.nlink !== 1 ||
    file.uid !== process.getuid?.() ||
    (file.mode & 0o077) !== 0 ||
    realpathSync(login) !== login ||
    !lstatSync(executable).isFile() ||
    !lstatSync(cwd).isDirectory()
  )
    throw Error('Claude startup needs a private login.');
  Object.assign(env, {
    HOME: cwd,
    TMPDIR: cwd,
    CLAUDE_CODE_TMPDIR: cwd,
    XDG_CACHE_HOME: cwd,
    CLAUDE_CONFIG_DIR: profile
  });
  return {
    file: '/usr/bin/python3',
    prefix: ['-I', '-S', '-c', linuxClaudeLauncher, executable, login]
  };
}
