// Ω5P PR-18a — módulo AUTHORITY (2ª superfície pública ISOLADA do módulo Pátios). Duas faces: (1) PROVISIONAMENTO
// no console /api/v1 sob RBAC authority_credentials:manage (credencial PRÓPRIA ≠ User do ERP); (2) BFF do
// authority-portal (login anti-brute-force, sessão JWE própria). Zero dependência nova (scrypt do node:crypto).
export {
  AuthorityCredentialService,
  createDefaultAuthorityCredentialService,
  createMemoryAuthorityCredentialService,
  resetAuthorityCredentialRuntimeForTests,
  type ProvisionResult,
} from "./authority-credential.service.js";
export {
  createAuthorityCredentialRouter,
  AUTHORITY_CREDENTIAL_PERMISSIONS,
} from "./authority-credential.routes.js";
export { AuthorityCredentialController, type AuthorityCredentialServiceResolver } from "./authority-credential.controller.js";
export {
  InMemoryAuthorityCredentialRepository,
  PrismaAuthorityCredentialRepository,
  createPrismaAuthorityCredentialRepository,
  getMemoryAuthorityCredentialRepository,
  type AuthorityCredentialRepository,
  type AuthorityCredentialLoginPort,
  type CreateAuthorityCredentialInput,
} from "./authority-credential.repository.js";
export {
  AUTHORITY_CREDENTIAL_STATUSES,
  AuthorityCredentialError,
  type AuthorityCredential,
  type AuthorityCredentialStatus,
  type AuthorityActorContext,
} from "./authority-credential.types.js";
export {
  hashPassword,
  verifyPassword,
  verifyPasswordDummy,
  generateInitialPassword,
  AUTHORITY_SCRYPT_PARAMS,
  type ScryptParams,
} from "./authority-password.js";
export { toAuthorityCredentialDto, toAuthorityCredentialListDto, type AuthorityCredentialDto } from "./authority-credential.dto.js";
export {
  AuthorityPortalService,
  type AuthorityPortalDeps,
  type AuthorityLoginResult,
  type AuthorityChallengeResult,
} from "./authority-portal.service.js";
export {
  AuthorityPortalController,
  type AuthorityPortalServiceResolver,
  type AuthorityRemovalServiceResolver,
} from "./authority-portal.controller.js";
export { createAuthorityPortalRouter } from "./authority-portal.routes.js";
export { createDefaultAuthorityPortalService, resetAuthorityPortalRuntimeForTests } from "./authority-portal.runtime.js";
export { resolveAuthoritySession, readBearerToken } from "./authority-portal.session.js";
export { parseLoginRequest, AuthorityPortalBadRequestError, type LoginRequest } from "./authority-portal.validators.js";
export { toAuthorityLoginResponse, type AuthorityLoginResponse } from "./authority-portal.dto.js";
// B-CRED-AUTORIDADE-LINK — link de criar senha: envio pelo console e resgate pelo portal.
export { AuthorityAccessLinkService, AUTHORITY_ACCESS_LINK_TTL_MS } from "./authority-access-link.service.js";
export {
  AuthorityAccessLinkRedeemService,
  createDefaultAuthorityAccessLinkRedeemService,
  resetAuthorityAccessLinkRedeemRuntimeForTests,
} from "./authority-access-link-redeem.service.js";
// Ω5P PR-18b — solicitar remoção → origina WorkOrder(open) → custódia (na conclusão).
export {
  AuthorityRemovalService,
  type AuthorityRemovalDeps,
  type AuthorityRemovalResult,
} from "./authority-removal.service.js";
export {
  createDefaultAuthorityRemovalService,
  resetAuthorityRemovalRuntimeForTests,
} from "./authority-removal.runtime.js";
export {
  AuthorityRemovalConsumptionAdapter,
  InMemoryAuthorityRemovalRepository,
  PrismaAuthorityRemovalRepository,
  createPrismaAuthorityRemovalRepository,
  createPrismaRemovalCatalogResolver,
  type AuthorityCredentialConsumptionReader,
  type RemovalCatalogResolver,
} from "./authority-removal.repository.js";
export {
  AUTHORITY_REMOVAL_STATUSES,
  type AuthorityRemovalStatus,
  type AuthorityConsumptionContext,
  type AuthorityRemovalConsumptionPort,
  type AuthorityRemovalRepository,
  type CreateAuthorityRemovalInput,
  type CreateAuthorityRemovalResult,
} from "./authority-removal.types.js";
export { parseRemovalRequest, type RemovalRequestBody } from "./authority-removal.validators.js";
// Ω5P PR-19 — a autoridade APROVA/REJEITA a liberação in-system (D-08 vinculação por proveniência; D-09 soma-se ao
// stand-in release:approve; D-10 REJECT não muda ImpoundRelease).
export {
  AuthorityReleaseApprovalService,
  type AuthorityReleaseApprovalDeps,
  type ListApprovalsResult,
  type DecideResult,
} from "./authority-release-approval.service.js";
export {
  createDefaultAuthorityReleaseApprovalService,
  resetAuthorityReleaseApprovalRuntimeForTests,
} from "./authority-release-approval.runtime.js";
export {
  InMemoryAuthorityReleaseApprovalRepository,
  PrismaAuthorityReleaseApprovalRepository,
  createPrismaAuthorityReleaseApprovalRepository,
} from "./authority-release-approval.repository.js";
export {
  RELEASE_DECISION_KINDS,
  RELEASE_DECISIONS,
  AuthorityReleaseApprovalError,
  type ReleaseDecisionRequestKind,
  type ReleaseDecisionOutcome,
  type PendingApproval,
  type LinkedRelease,
  type AuthorityReleaseApprovalRepository,
} from "./authority-release-approval.types.js";
export {
  AuthorityReleaseApprovalController,
  type AuthorityReleaseApprovalServiceResolver,
} from "./authority-release-approval.controller.js";
export { parseDecideRequest, parseProcessIdParam, type DecideRequestBody } from "./authority-release-approval.validators.js";
// B-LEG-M02-07A — documentos de custódia no portal, sem papéis ERP fabricados; escopo por proveniência.
export {
  AuthorityCustodyDocumentService,
  type AuthorityCustodyDocumentDeps,
  type AuthorityDocumentResult,
} from "./authority-custody-document.service.js";
export {
  InMemoryAuthorityCustodyDocumentScopeRepository,
  PrismaAuthorityCustodyDocumentScopeRepository,
} from "./authority-custody-document.repository.js";
export type { AuthorityCustodyDocumentScopeRepository } from "./authority-custody-document.types.js";
export {
  AuthorityCustodyDocumentController,
  type AuthorityCustodyDocumentServiceResolver,
} from "./authority-custody-document.controller.js";
export {
  createDefaultAuthorityCustodyDocumentService,
  resetAuthorityCustodyDocumentRuntimeForTests,
} from "./authority-custody-document.runtime.js";
export {
  getMemoryAuthorityRemovalRepository,
  resetMemoryAuthorityRemovalRepositoryForTests,
} from "./authority-removal.repository.js";
export { getMemoryAuthorityRemovalRepositoryForTests } from "./authority-removal.runtime.js";
export { AuthorityRepairPhotoService, type AuthorityRepairPhotoDeps, type AuthorityRepairPhotoResult } from "./authority-repair-photo.service.js";
export { createDefaultAuthorityRepairPhotoService, resetAuthorityRepairPhotoRuntimeForTests } from "./authority-repair-photo.runtime.js";
export { AuthorityRepairPhotoController, type AuthorityRepairPhotoServiceResolver } from "./authority-repair-photo.controller.js";
// B-LEG-M09-02 — unidades da autoridade (CRUD + desativação lógica + resolução recursiva do escopo) e as
// filas só-leitura do portal (5 filas + dashboard + metadados /queues), escopadas pela unidade da credencial.
export {
  AuthorityUnitService,
  createDefaultAuthorityUnitService,
  createMemoryAuthorityUnitService,
  resetAuthorityUnitRuntimeForTests,
} from "./authority-unit.service.js";
export { createAuthorityUnitRouter, AUTHORITY_UNIT_PERMISSIONS } from "./authority-unit.routes.js";
export { createAuthorityRemovalQueueRouter, AUTHORITY_REMOVAL_PERMISSIONS } from "./authority-removal-queue.routes.js";
export { AuthorityUnitController, type AuthorityUnitServiceResolver } from "./authority-unit.controller.js";
export {
  InMemoryAuthorityUnitRepository,
  PrismaAuthorityUnitRepository,
  createPrismaAuthorityUnitRepository,
  getMemoryAuthorityUnitRepository,
  type AuthorityUnitListFilter,
  type AuthorityUnitRepository,
  type CreateAuthorityUnitInput,
  type UpdateAuthorityUnitPatch,
} from "./authority-unit.repository.js";
export {
  AUTHORITY_UNIT_KINDS,
  AUTHORITY_UNIT_MAX_DEPTH,
  AuthorityUnitError,
  type AuthorityUnit,
  type AuthorityUnitActorContext,
  type AuthorityUnitKind,
} from "./authority-unit.types.js";
export { toAuthorityUnitDto, toAuthorityUnitListDto, type AuthorityUnitDto } from "./authority-unit.dto.js";
export {
  AuthorityPortalQueueService,
  PORTAL_QUEUE_IDS,
  PORTAL_QUEUE_METADATA,
  PORTAL_QUEUE_STATUSES,
  createDefaultAuthorityPortalQueueService,
  getMemoryAuthorityPortalQueueRepositoryForTests,
  isPortalQueueId,
  resetAuthorityPortalQueueRuntimeForTests,
  type AuthorityPortalQueueDeps,
  type PortalDashboardEntry,
  type PortalQueueId,
  type PortalQueuePagination,
  type PortalQueueRequestContext,
  type PortalQueueResult,
} from "./authority-portal-queue.service.js";
export {
  InMemoryAuthorityPortalQueueRepository,
  PrismaAuthorityPortalQueueRepository,
  createPrismaAuthorityPortalQueueRepository,
  type AuthorityPortalQueueCredentialReader,
  type AuthorityPortalQueueRepository,
  type PortalQueueListInput,
  type PortalQueuePage,
  type PortalQueuePresentationRow,
  type PortalQueueProcessRow,
} from "./authority-portal-queue.repository.js";
export { AuthorityPortalQueueController, type AuthorityPortalQueueServiceResolver } from "./authority-portal.controller.js";
// B-APP-AUTORIDADE-a — BFF MÓVEL da AUTORIDADE (PWA): login ÚNICO com PoW manual, sessão JWE PERSISTENTE
// (x-authority-session, jti revogável), capacidades EXATAS e negação estrutural de approve/reject/release.
export {
  AuthorityMobileAuthService,
  type AuthorityMobileAuthDeps,
  type AuthorityMobileBootstrapResult,
  type AuthorityMobileBootstrapValue,
  type AuthorityMobileChallengeResult,
  type AuthorityMobileLoginResponse,
  type AuthorityMobileLoginResult,
  type AuthorityMobileLogoutResult,
} from "./authority-mobile-auth.js";
export {
  createAuthorityMobileRouter,
  AUTHORITY_MOBILE_CAPABILITIES,
  AUTHORITY_MOBILE_FORBIDDEN_ACTIONS,
} from "./authority-mobile.routes.js";
export {
  AUTHORITY_MOBILE_AUDIENCE,
  AUTHORITY_MOBILE_SESSION_TTL_SECONDS,
  signAuthorityMobileSession,
  verifyAuthorityMobileSession,
  isSessionLive,
  type AuthorityMobileSessionClaims,
  type VerifiedAuthorityMobileSession,
} from "./authority-mobile.session.js";
export {
  InMemoryAuthorityMobileSessionRepository,
  PrismaAuthorityMobileSessionRepository,
  type AuthorityMobileSession,
  type AuthorityMobileSessionRepository,
} from "./authority-mobile-session.repository.js";
