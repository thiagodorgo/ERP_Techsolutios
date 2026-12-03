import { roleLabel } from "./users.adapter";
import type { User } from "./users.types";

const DAY_MS = 86_400_000;

export type UserProfileCount = {
  readonly key: string;
  readonly label: string;
  readonly count: number;
};

export type UsersAppearanceModel = {
  readonly statuses: Readonly<{ active: number; inactive: number; invited: number }>;
  readonly profiles: readonly UserProfileCount[];
  readonly multipleProfiles: number;
  readonly withoutTeam: number;
  readonly createdLast30Days: number;
  readonly needsReview: number;
};

/**
 * B-LEG-M11-06 — números das três aparências de Usuários.
 *
 * A função só conta o DTO já devolvido por `/users`: nenhum número de demonstração,
 * peso de “saúde” ou permissão é inventado no cliente. `needsReview` é uma fila
 * objetiva (cadastro inativo ou sem perfil), não uma pontuação arbitrária.
 */
export function buildUsersAppearanceModel(users: readonly User[], now: Date): UsersAppearanceModel {
  const profileCounts = new Map<string, number>();
  let active = 0;
  let inactive = 0;
  let invited = 0;
  let multipleProfiles = 0;
  let withoutTeam = 0;
  let createdLast30Days = 0;
  let needsReview = 0;
  const cutoff = now.getTime() - 30 * DAY_MS;

  for (const user of users) {
    if (user.status === "active") active += 1;
    else if (user.status === "invited") invited += 1;
    else inactive += 1;

    const roles = [...new Set(user.roles.map((role) => role.trim()).filter(Boolean))];
    if (roles.length > 1) multipleProfiles += 1;
    for (const role of roles) profileCounts.set(role, (profileCounts.get(role) ?? 0) + 1);

    if (!user.teams || user.teams.length === 0) withoutTeam += 1;
    const createdAt = new Date(user.createdAt).getTime();
    if (Number.isFinite(createdAt) && createdAt >= cutoff && createdAt <= now.getTime()) createdLast30Days += 1;
    if (user.status === "inactive" || roles.length === 0) needsReview += 1;
  }

  const profiles = [...profileCounts.entries()]
    .map(([key, count]) => ({ key, label: roleLabel(key), count }))
    .sort((left, right) => left.label.localeCompare(right.label, "pt-BR"));

  return {
    statuses: { active, inactive, invited },
    profiles,
    multipleProfiles,
    withoutTeam,
    createdLast30Days,
    needsReview,
  };
}
