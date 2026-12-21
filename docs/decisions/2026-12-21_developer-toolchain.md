# Developer tools use the Mac login environment

Use the existing login shell probe for a bounded set of toolchain paths, signing identity names, proxy settings and the SSH agent socket. The Mac launcher carries them as data so they do not configure the embedded Node runtime. Core consumes the data at startup and supplies these settings only to native developer processes. Do not import loader flags or signing credentials. Keep managed calls on their existing environment.
