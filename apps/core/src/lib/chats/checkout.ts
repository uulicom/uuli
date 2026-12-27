// A hint can narrow the checkout choices. It never grants access or starts work.
export type PreviewPurpose = 'checkout-pr' | 'dev-server';

export function compatibleCheckout(purpose: PreviewPurpose | undefined, checkout: string) {
  if (!purpose) return true;
  if (checkout === 'current') return false;
  return checkout !== 'resume' || purpose !== 'checkout-pr';
}

// Desktop-only review. Never send file contents or a transferable grant to a chat.
export type CheckoutReview = {
  branch: string;
  sha: string;
  token: string;
  files: { name: string; added: boolean; bytes: number }[];
  skipped: number;
  unavailable: boolean;
};

export type CheckoutSelection = { token: string; files: string[] };
