import type { Prisma } from "@prisma/client";
import { env } from "../../config/env.js";
import {
  canAccessScopedResource,
  canManageUserTarget,
  canReadUserTarget,
  isSamePerson,
  resolveActorAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { resolveUsersReach, type UsersReach } from "../core-saas/access-scope/user-target-reach.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import {
  InMemoryTeamRepository,
  type PrepareLeaderUpdate,
  type TeamRepository,
} from "./team.repository.js";
import type {
  ListTeamsInput,
  ListTeamsResult,
  Team,
  TeamActorContext,
  TeamMember,
  UpdateTeamInput,
} from "./team.types.js";
import { TeamError } from "./team.types.js";
import {
  parseLimit,
  parseMemberUserId,
  parseName,
  parseOffset,
  parseOptionalBranchId,
  parseRequiredBranchId,
  parseRequiredLeaderUserId,
  parseRequiredRoleInTeam,
  parseOptionalLeaderUserId,
  parseOptionalNotes,
  parseOptionalSearch,
  parseOptionalTeamType,
  parseOptionalStatus,
  parseRequiredUuid,
  readOptionalBoolean,
} from "./team.validators.js";

type RawRecord = Record<string, unknown>;

export class TeamService {
  constructor(
    private readonly repository: TeamRepository,
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly resolveReach: typeof resolveUsersReach = resolveUsersReach,
  ) {}

  async list(actor: TeamActorContext, query: RawRecord): Promise<ListTeamsResult> {
    const scope = await this.resolveScope(actor);
    const input: ListTeamsInput = {
      tenantId: actor.tenantId,
      allowedTeamIds: scope.organizationWide ? undefined : [...scope.teamIds],
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };

    const page = await this.repository.list(input);
    const reach = await this.reachForTeams(actor, page.items);
    const items = page.items.map((team) => projectTeam(team, actor, reach)); // usuario-alvo=equipes-lista
    return { ...page, items };
  }

  async create(actor: TeamActorContext, body: RawRecord): Promise<Team> {
    const scope = await this.resolveScope(actor);
    if (!scope.organizationWide) {
      throw new TeamError(403, "TEAM_SCOPE_FORBIDDEN", "forbidden", "Team scope does not allow this operation.");
    }

    const input = {
      tenantId: actor.tenantId,
      name: parseName(body.name),
      type: parseOptionalTeamType(body.type) ?? "operational",
      leaderUserId: parseRequiredLeaderUserId(body.leader_user_id ?? body.leaderUserId),
      branchId: parseRequiredBranchId(body.branch_id ?? body.branchId),
      status: parseOptionalStatus(body.status) ?? "active",
      notes: parseOptionalNotes(body.notes),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
    const reach = await this.reachForTeams(actor, [], input.leaderUserId);
    this.assertManageable(actor, input.leaderUserId, reach); // usuario-alvo=equipes-criar-lider
    const created = await this.repository.create(input);
    return projectTeam(created, actor, reach);
  }

  async get(actor: TeamActorContext, teamId: string): Promise<Team> {
    const team = await this.requireTeam(actor, teamId);
    const reach = await this.reachForTeams(actor, [team]);
    return projectTeam(team, actor, reach); // usuario-alvo=equipes-detalhe
  }

  private async requireTeam(actor: TeamActorContext, teamId: string): Promise<Team> {
    const team = await this.repository.findById(actor.tenantId, parseRequiredUuid(teamId, "teamId"));

    if (!team) {
      throw new TeamError(404, "TEAM_NOT_FOUND", "not_found", "Team was not found.");
    }

    const scope = await this.resolveScope(actor);
    if (!canAccessScopedResource(scope, { teamId: team.id })) {
      throw new TeamError(404, "TEAM_NOT_FOUND", "not_found", "Team was not found.");
    }

    return team;
  }

  async update(actor: TeamActorContext, teamId: string, body: RawRecord): Promise<Team> {
    const current = await this.requireTeam(actor, teamId);
    const rawLeader = body.leader_user_id !== undefined ? body.leader_user_id : body.leaderUserId;
    const changesLeader = rawLeader === null || typeof rawLeader === "string";
    const input: UpdateTeamInput = {
      tenantId: actor.tenantId,
      teamId: parseRequiredUuid(teamId, "teamId"),
      name: body.name === undefined ? undefined : parseName(body.name),
      type: body.type === undefined ? undefined : parseOptionalTeamType(body.type),
      leaderUserId: parseOptionalLeaderUserId(rawLeader),
      branchId: parseOptionalBranchId(body.branch_id ?? body.branchId),
      status: parseOptionalStatus(body.status),
      notes: parseOptionalNotes(body.notes),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
    };
    let reach: UsersReach | undefined;
    const prepare: PrepareLeaderUpdate = async (team, tx) => {
      const teamReach = await this.reachForTeams(actor, [team], input.leaderUserId, tx);
      if (changesLeader && team.leaderUserId && !readable(actor, teamReach, team.leaderUserId)) {
        throw new TeamError(409, "TEAM_CONFLICT", "team_leader_outside_scope", "O líder atual está fora do seu alcance.");
      }
      if (input.leaderUserId) this.assertManageable(actor, input.leaderUserId, teamReach); // usuario-alvo=equipes-lider
      reach = teamReach;
      return team.members?.filter(({ userId }) => readable(actor, teamReach, userId)).map(({ userId }) => userId);
    };
    const updated = changesLeader
      ? await this.repository.update(input, prepare)
      : await this.repository.update({ ...input, visibleMemberIds: await prepare(current) });

    if (!updated) {
      throw new TeamError(404, "TEAM_NOT_FOUND", "not_found", "Team was not found.");
    }

    return projectTeam(updated, actor, reach ?? await this.reachForTeams(actor, [updated]));
  }

  async addMember(actor: TeamActorContext, teamId: string, body: RawRecord): Promise<TeamMember> {
    await this.requireTeam(actor, teamId);
    const memberId = parseMemberUserId(body.user_id ?? body.userId);
    const reach = await this.reachForTeams(actor, [], memberId);
    this.assertManageable(actor, memberId, reach); // usuario-alvo=equipes-membro-incluir
    return this.repository.addMember({
      tenantId: actor.tenantId,
      teamId: parseRequiredUuid(teamId, "teamId"),
      userId: memberId,
      roleInTeam: parseRequiredRoleInTeam(body.role_in_team ?? body.roleInTeam),
      createdBy: actor.userId,
    });
  }

  async removeMember(actor: TeamActorContext, teamId: string, userId: string): Promise<void> {
    await this.requireTeam(actor, teamId);
    const memberId = parseMemberUserId(userId);
    const reach = await this.reachForTeams(actor, [], memberId);
    this.assertManageable(actor, memberId, reach); // usuario-alvo=equipes-membro-tirar
    const removed = await this.repository.removeMember(
      actor.tenantId,
      parseRequiredUuid(teamId, "teamId"),
      memberId,
    );

    if (!removed) {
      throw new TeamError(404, "TEAM_MEMBER_NOT_FOUND", "member_not_found", "Team member was not found.");
    }
  }

  private reachForTeams(
    actor: TeamActorContext,
    teams: readonly Team[],
    target?: string,
    tx?: Prisma.TransactionClient,
  ): Promise<UsersReach> {
    const ids = new Set<string>();
    if (target) ids.add(target);
    for (const team of teams) {
      if (team.leaderUserId) ids.add(team.leaderUserId);
      if (team.createdBy) ids.add(team.createdBy);
      if (team.updatedBy) ids.add(team.updatedBy);
      for (const member of team.members ?? []) {
        ids.add(member.userId);
        if (member.createdBy) ids.add(member.createdBy);
      }
    }
    return this.resolveReach({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds: [...ids] }, tx);
  }

  private assertManageable(actor: TeamActorContext, userId: string, reach: UsersReach): void {
    const target = reach.scopeOf(userId);
    const same = isSamePerson(actor.userId, userId);
    if (!canReadUserTarget(reach.actorScope, target, same)) {
      throw new TeamError(404, "NOT_FOUND", "user_not_found", "User was not found for this organization.");
    }
    if (!canManageUserTarget(reach.actorScope, target, same)) {
      throw new TeamError(403, "FORBIDDEN", "target_not_manageable", "Esta pessoa está fora do seu alcance.");
    }
  }

  private resolveScope(actor: TeamActorContext) {
    if (!this.accessScopes) {
      return Promise.resolve(resolveUserLegacyOrganizationScope());
    }
    return resolveActorAccessScope(this.accessScopes, actor);
  }
}

function readable(actor: TeamActorContext, reach: UsersReach, userId: string): boolean {
  return canReadUserTarget(reach.actorScope, reach.scopeOf(userId), isSamePerson(actor.userId, userId));
}

function projectTeam(team: Team, actor: TeamActorContext, reach: UsersReach): Team {
  const visible = (id?: string) => id && readable(actor, reach, id) ? id : undefined;
  const members = team.members
    ?.filter((member) => readable(actor, reach, member.userId))
    .map((member) => ({ ...member, createdBy: visible(member.createdBy) }));
  const leaderUserId = visible(team.leaderUserId);
  return {
    ...team,
    leaderUserId,
    leaderOutsideScope: Boolean(team.leaderUserId && !leaderUserId),
    createdBy: visible(team.createdBy),
    updatedBy: visible(team.updatedBy),
    members,
    memberCount: members?.length ?? team.memberCount,
  };
}

function resolveUserLegacyOrganizationScope() {
  return {
    organizationWide: true,
    branchIds: new Set<string>(),
    yardIds: new Set<string>(),
    teamIds: new Set<string>(),
    authorityIds: new Set<string>(),
  };
}

const memoryRepository = new InMemoryTeamRepository();
let defaultServicePromise: Promise<TeamService> | undefined;

export function createMemoryTeamService(): TeamService {
  return new TeamService(memoryRepository);
}

export function getMemoryTeamRepositoryForTests(): InMemoryTeamRepository {
  return memoryRepository;
}

export async function createDefaultTeamService(): Promise<TeamService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryTeamService();
  }

  defaultServicePromise ??= createPrismaTeamService();

  return defaultServicePromise;
}

export function resetTeamRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaTeamService(): Promise<TeamService> {
  const { createPrismaTeamRepository } = await import("./team-prisma.repository.js");
  const { prisma } = await import("../../database/prisma.js");
  const repository = await createPrismaTeamRepository();

  return new TeamService(repository, new RlsUserAccessScopeRepository(prisma));
}
