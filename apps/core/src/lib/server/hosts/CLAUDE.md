# Project hosts

- `types.ts` holds host targets. `ssh-discovery.ts` parses a small set of data fields only on opt-in.
- `ssh-transport.ts` binds a verified host key and folder to one chat. Commands use the SSH ledger and the system OpenSSH client. Test with synthetic hosts and mock transports.
- `selection.ts` binds each native terminal to the current host. Host changes wait for active work and terminal closures.
- `remote-diff.ts` reads remote changes. `remote-agent.ts` requests approval for one question and uses the shared sleep-aware timeout.
