export type ConfirmerStatus = "live" | "revoked" | "all";
export type ConfirmerAuthority =
  | { readonly basis: "group_manager"; readonly userId: string; readonly groupId: string }
  | { readonly basis: "platform"; readonly userId: string };

export type ConfirmerRecord = {
  readonly id: string;
  readonly user_id: string;
  readonly designated_basis: string;
  readonly designated_by: string | null;
  readonly designated_at: Date;
  readonly reason: string;
  readonly revoked_at: Date | null;
  readonly revoked_basis: string | null;
  readonly revoked_by: string | null;
  readonly revoke_reason: string | null;
};

export interface ProviderChangeConfirmersRepository {
  list(status: ConfirmerStatus): Promise<readonly ConfirmerRecord[]>;
  find(id: string): Promise<ConfirmerRecord | null>;
  readUser(userId: string): Promise<{ status: string } | null>;
  designate(userId: string, reason: string, authority: ConfirmerAuthority): Promise<ConfirmerRecord | undefined>;
  revoke(id: string, reason: string, authority: ConfirmerAuthority): Promise<ConfirmerRecord | undefined>;
  audit(action: "designated" | "revoked", row: ConfirmerRecord, authority: ConfirmerAuthority): Promise<void>;
}
