export function containsLikelyProviderKey(text: string): boolean {
  if (/(?:^|[^A-Za-z0-9_])(?:sk_|rk_|pk_|whsec_|\$aact_|APP_USR-)/.test(text)) return true;

  for (const [token] of text.matchAll(/[A-Za-z0-9_.\-+/=$]{20,}/g)) {
    if (/[A-Za-z]/.test(token) && /[0-9]/.test(token)) return true;
  }
  return false;
}
