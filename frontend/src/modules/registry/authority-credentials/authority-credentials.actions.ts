import type { AuthorityCredentialStatus } from "./authority-credentials.types";

export type AuthorityCredentialAction = "rotatePassword" | "suspend" | "reactivate" | "revoke" | "photoUpload";

export function availableCredentialActions(status: AuthorityCredentialStatus): readonly AuthorityCredentialAction[] {
  if (status === "ACTIVE") return ["rotatePassword", "suspend", "revoke", "photoUpload"];
  if (status === "SUSPENDED") return ["rotatePassword", "reactivate", "revoke", "photoUpload"];
  return [];
}
