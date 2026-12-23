// These suites supply invented Apple databases and Mac process answers. Keep exercising those
// readers on every host. Platform I/O itself (including the secret store) stays on the test host.
import { mock } from 'node:test';
import * as platform from '../src/index.ts';

if (platform.os !== 'darwin') {
  mock.module('../src/index.ts', {
    exports: {
      ...platform,
      os: 'darwin',
      machine: platform.machineOf('darwin'),
      available: (id: platform.FeatureId, os: platform.Os = 'darwin') => platform.available(id, os),
      unavailable: (id: platform.FeatureId, os: platform.Os = 'darwin') =>
        platform.unavailable(id, os),
      // The notification fixtures already contain XML. On Linux pass it through as plutil would.
      run: (file: string, args: string[], opts?: platform.RunOptions) =>
        // The Git fixture uses the host's real /usr/bin/git. Linux has no Xcode lookup.
        platform.os === 'linux' && file === '/usr/bin/xcode-select' && args[0] === '-p'
          ? platform.run('/usr/bin/git', ['--exec-path'], opts)
          : platform.os === 'linux' &&
              file === '/usr/bin/plutil' &&
              args.length === 6 &&
              args.slice(0, 5).join(' ') === '-convert xml1 -o - --'
            ? platform.run('/usr/bin/cat', ['--', args[5]], opts)
            : platform.run(file, args, opts),
      capabilities: (os: platform.Os = 'darwin') => platform.capabilities(os),
      userFolder: (kind: platform.UserFolderKind, w?: platform.Where) =>
        platform.userFolder(kind, { os: 'darwin', ...w })
    }
  });
}
