import { rejectWrite } from "./credential-write.js";
import type {
  ConfirmerAuthority, ConfirmerRecord, ConfirmerStatus, ProviderChangeConfirmersRepository,
} from "./provider-change-confirmers.repository.js";
import { parseChangeReason } from "./provider-connections.validators.js";

function view(row: ConfirmerRecord) {
  return {
    id: row.id, userId: row.user_id, designatedBasis: row.designated_basis,
    designatedBy: row.designated_by, designatedAt: row.designated_at, reason: row.reason,
    revokedAt: row.revoked_at, revokedBasis: row.revoked_basis,
    revokedBy: row.revoked_by, revokeReason: row.revoke_reason,
  };
}

function parseStatus(value: unknown): ConfirmerStatus {
  if (value === undefined) return "live";
  if (value === "live" || value === "revoked" || value === "all") return value;
  return rejectWrite("invalid_status");
}

export function confirmerId(value: unknown, notFound: string): string {
  if (typeof value !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    return rejectWrite(notFound, 404);
  }
  return value.toLowerCase();
}

export class ProviderChangeConfirmersService {
  constructor(private readonly repository: ProviderChangeConfirmersRepository) {}

  async list(status: unknown) {
    return (await this.repository.list(parseStatus(status))).map(view);
  }

  async designate(authority: ConfirmerAuthority, body: Record<string, unknown>) {
    const userId = confirmerId(body.userId, "user_not_found");
    const reason = parseChangeReason(body.reason);
    if (userId === authority.userId.toLowerCase()) {
      return rejectWrite("self_designation", 409);
    }
    const user = await this.repository.readUser(userId);
    if (!user) return rejectWrite("user_not_found", 404);
    if (user.status !== "active") return rejectWrite("user_inactive");
    const saved = await this.repository.designate(userId, reason, authority);
    if (!saved) return rejectWrite("already_designated", 409);
    await this.repository.audit("designated", saved, authority);
    return view(saved);
  }

  async revoke(authority: ConfirmerAuthority, value: unknown, body: Record<string, unknown>) {
    const id = confirmerId(value, "confirmer_not_found");
    const reason = parseChangeReason(body.reason);
    const saved = await this.repository.revoke(id, reason, authority);
    if (!saved) {
      if (!await this.repository.find(id)) return rejectWrite("confirmer_not_found", 404);
      return rejectWrite("confirmer_not_live", 409);
    }
    await this.repository.audit("revoked", saved, authority);
    return view(saved);
  }
}
