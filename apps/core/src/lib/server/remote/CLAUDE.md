# Paired devices

- `storage.ts` keeps the device identity, credentials, trusted keys and direct certificate in Keychain. Tests use the platform's memory store.
- `network.ts` provides the desktop transports.
- `relay-tail.ts` sends fixed event labels, sizes and durations to the local Terminal only while the staging relay tail is open.
- `uploads.ts` keeps encrypted parts by paired device in memory. A fresh connection can resume with a fresh grant. Receipt offsets count contiguous bytes. JPEGs are decoded into bounded PNGs before desktop attachment checks.
