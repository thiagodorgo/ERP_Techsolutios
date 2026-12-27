/** Uma primeira identificação não é troca; limpar uma identificação existente já é troca. */
export function recipientWasChanged(
  current: { recipientPartyId?: string | null; recipientName?: string | null; recipientDocument?: string | null },
  input: { recipientPartyId?: string | null; recipientName?: string | null; recipientDocument?: string | null },
): boolean {
  const informsPerson = input.recipientPartyId !== undefined || input.recipientName !== undefined || input.recipientDocument !== undefined;
  if (!informsPerson || !(current.recipientPartyId || current.recipientName || current.recipientDocument)) return false;
  return (input.recipientPartyId ?? null) !== (current.recipientPartyId ?? null) ||
    (input.recipientName !== undefined && input.recipientName !== current.recipientName) ||
    (input.recipientDocument !== undefined && input.recipientDocument !== current.recipientDocument);
}
