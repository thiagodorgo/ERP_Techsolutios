import type {
  ProviderAssignmentActor,
  ProviderAssignmentsRepository,
  ResolveProviderAssignmentScope,
} from "./provider-assignments.repository.js";
import {
  parseAssignmentContext,
  parseAssignYards,
  parseEndAssignments,
} from "./provider-connections.validators.js";

export class ProviderAssignmentsService {
  constructor(
    private readonly repository: ProviderAssignmentsRepository,
    private readonly actor: ProviderAssignmentActor,
    private readonly resolveScope: ResolveProviderAssignmentScope,
  ) {}

  listAssignments(query: Record<string, unknown>) {
    return this.repository.listAssignments(this.actor, parseAssignmentContext(query), this.resolveScope);
  }

  assignYards(input: unknown) {
    return this.repository.assignYards(this.actor, parseAssignYards(input), this.resolveScope);
  }

  endAssignments(input: unknown) {
    return this.repository.endAssignments(this.actor, parseEndAssignments(input), this.resolveScope);
  }
}
