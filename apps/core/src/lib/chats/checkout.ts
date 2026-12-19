// A hint can narrow the checkout choices. It never grants access or starts work.
export type PreviewPurpose = 'checkout-pr' | 'dev-server';

export function compatibleCheckout(purpose: PreviewPurpose | undefined, checkout: string) {
  if (!purpose) return true;
  if (checkout === 'current') return false;
  return checkout !== 'resume' || purpose !== 'checkout-pr';
}
