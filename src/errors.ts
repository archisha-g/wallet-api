import type { WalletError } from './wallet.js';

export function walletErrorResponse({ code, message }: WalletError) {
  const status = {
    VALIDATION_ERROR: 400,
    SAME_ACCOUNT: 400,
    ACCOUNT_NOT_FOUND: 404,
    INSUFFICIENT_FUNDS: 422,
  }[code];
  return { status, body: { error: { code, message } } };
}
