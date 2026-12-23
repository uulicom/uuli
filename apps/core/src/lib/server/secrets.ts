// The core's one way to the system keychain: the MCP token and the user's ElevenLabs key. In a
// sandbox (`isSandboxed`: a test, the eval, a hand-check server) the platform keeps secrets in
// memory, so none reaches the login Keychain or Credential Manager.
export class CredentialStoreUnavailable extends Error {}

export { deleteSecret, readSecret, saveSecret } from '@uuli/platform';
