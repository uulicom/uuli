// Only these messages can cross from a failed download into chat. Redirect URLs can be signed.
const reasons = {
  access: 'Package download access changed during this work session.',
  credential:
    'Uuli could not read the approved token. Check Keychain and the folder permission in Credentials.',
  denied: 'The registry refused the token. Check its package access in Credentials.',
  missing: 'The locked package was not found. Check the registry and package version.',
  redirect: 'The package download link was unsafe or redirected too many times.',
  link: 'The download host refused the package link. The registry token stays with the registry.',
  size: 'The locked packages exceed the download size limit.',
  integrity: 'The downloaded package did not match the lockfile.',
  network: 'The connection failed.',
  reset: 'The connection closed before the download finished.',
  timeout: 'The package download timed out.',
  dns: 'The host name could not be resolved.',
  tls: 'The secure connection could not be verified.',
  private: 'The host resolved to a private network address.',
  cancelled: 'The download was cancelled.',
  http: 'The host did not return a package.',
  cache: 'Uuli could not prepare the private package cache.'
};
export class PackageFailure extends Error {
  readonly reason: keyof typeof reasons;
  readonly retryable: boolean;
  constructor(reason: keyof typeof reasons, redirected?: boolean, status?: number) {
    const host =
      redirected === undefined
        ? ''
        : redirected
          ? 'Registry redirected the download. Package host'
          : 'Package registry';
    const code =
      Number.isInteger(status) && status! >= 100 && status! <= 599 ? ' (HTTP ' + status + ')' : '';
    super((host ? host + code + '. ' : '') + reasons[reason]);
    this.reason = reason;
    this.retryable =
      redirected !== undefined &&
      (reason === 'reset' ||
        reason === 'timeout' ||
        (reason === 'http' && [408, 500, 502, 503, 504].includes(status ?? 0)));
  }
}
export function packageProblem(error: unknown) {
  return (
    (error instanceof PackageFailure ? error.message : reasons.cache) +
    ' npm did not start. Do not retry outside the sandbox.'
  );
}
