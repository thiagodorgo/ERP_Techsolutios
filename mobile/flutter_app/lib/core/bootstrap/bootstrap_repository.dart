import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../features/auth/auth_models.dart';
import '../auth/auth_notifier.dart';
import '../auth/auth_token_storage.dart';
import '../auth/session_http_client.dart';
import '../auth/session_renewal.dart';
import '../config/app_config.dart';
import '../network/api_contracts.dart';
import '../network/api_error.dart';
import '../network/connectivity_repository.dart';
import '../network/http_client.dart';
import '../permissions/permission_resolver.dart';
import '../../features/navigation/domain/nav_settings.dart';
import 'bootstrap_codec.dart';
import 'bootstrap_expanded_session.dart';
import 'bootstrap_session.dart';

// ── Repository interface ──────────────────────────────────────────────────────

abstract class MobileBootstrapRepository {
  // Fetches bootstrap for the given auth session (null → dev/mock session).
  Future<BootstrapSession> fetch(AuthSession? session);

  // Returns cached bootstrap from secure storage, or null if absent.
  Future<BootstrapSession?> restoreCached();

  // Persists bootstrap to secure storage for offline/resume use.
  Future<void> cache(BootstrapSession session);

  // Removes cached bootstrap (called on logout).
  Future<void> clearCache();
}

// ── Local/dev implementation ──────────────────────────────────────────────────

class LocalDevBootstrapRepository implements MobileBootstrapRepository {
  const LocalDevBootstrapRepository(this._storage);

  final AuthTokenStorage _storage;

  @override
  Future<BootstrapSession> fetch(AuthSession? session) async {
    if (session == null) return devBootstrapSession;

    final u = session.user;
    final result = BootstrapSession(
      activeTenant: TenantContext(
        tenantId: u.tenantId,
        displayName: _tenantDisplayName(u.tenantId),
      ),
      availableTenants: [
        TenantContext(
          tenantId: u.tenantId,
          displayName: _tenantDisplayName(u.tenantId),
        ),
      ],
      user: AuthenticatedUser(
        userId: u.sub,
        email: u.email,
        tenantRole: u.tenantRole,
        tenantRoles: u.tenantRoles,
        scope: u.scope,
      ),
      enabledModules: devBootstrapSession.enabledModules,
      permissions: PermissionSet(u.permissions.toSet()),
      mobilePolicy: devBootstrapSession.mobilePolicy,
      expenseCategories: devBootstrapSession.expenseCategories,
      expensePolicy: devBootstrapSession.expensePolicy,
      // A demonstração não tem servidor: libera ao técnico de campo o app e as
      // três telas do guincho, como o servidor de verdade libera ao papel.
      mobileAppAllowed: true,
      screenAccess: MobileScreenAccess.fromFields(
        towAllowed: true,
        home: MobileScreen.workOrders.id,
        screens: [for (final screen in MobileScreen.values) screen.id],
      ),
    );
    // dart format off
    return result.withOwnerKey(sessionKeyOf(session)); // dono: fetch local
    // dart format on
  }

  @override
  Future<BootstrapSession?> restoreCached() async {
    final json = await _storage.loadBootstrapJson();
    if (json == null) return null;
    try {
      return BootstrapSessionCodec.decode(json);
    } catch (_) {
      await _storage.clearBootstrap();
      return null;
    }
  }

  @override
  Future<void> cache(BootstrapSession session) =>
      _storage.saveBootstrapJson(BootstrapSessionCodec.encode(session));

  @override
  Future<void> clearCache() => _storage.clearBootstrap();

  // Nome de exibição da organização no app local (B-SAN3-19b, item 47): o da sessão de
  // demonstração quando o id está lá; senão, o id formatado sem a palavra técnica "tenant".
  // Só muda o texto exibido: o id e as permissões da sessão não passam por aqui.
  String _tenantDisplayName(String tenantId) {
    bool mesmoId(TenantContext t) => t.tenantId == tenantId;
    final demo = <TenantContext>[];
    demo.addAll(devBootstrapSession.availableTenants.where(mesmoId));
    if (demo.isNotEmpty) return demo.first.displayName;
    final palavras = tenantId
        .replaceAll('-', ' ')
        .split(' ')
        .where((w) => w.isNotEmpty && w.toLowerCase() != 'tenant')
        .map((w) => '${w[0].toUpperCase()}${w.substring(1)}')
        .toList();
    return palavras.isEmpty ? 'Organização' : palavras.join(' ');
  }
}

// ── Module key → navigation defaults (B-098A expanded contract) ───────────────
//
// The expanded bootstrap sends modules as [{key, enabled}] without titles or
// routes. This local map fills in UI metadata so the app can render navigation
// items without needing extra API calls.

typedef _ModuleDef = ({String title, String route, List<String> perms});

final _kNavigationModules = <String, _ModuleDef>{
  'expense_management': (
    title: 'Gestão de Despesas',
    route: '/expenses',
    perms: ['expense_report:read', 'expense_report:create'],
  ),
  'field_operations': (
    title: 'Operações de Campo',
    route: '/work-orders',
    perms: ['field_location:send'],
  ),
  'work_orders': (
    title: 'Ordens de Serviço',
    route: '/work-orders',
    perms: ['work_orders:read'],
  ),
  'tenant_checklist': (
    title: 'Checklists',
    route: '/checklists',
    perms: ['checklist_runs:read'],
  ),
  'inventory': (
    title: 'Estoque do Técnico',
    route: '/inventory',
    perms: ['inventory.read'],
  ),
  'notifications': (
    title: 'Notificações',
    route: '/notifications',
    perms: ['notifications:read'],
  ),
  'patios': (
    title: 'Pátios',
    route: '/yard-processes',
    perms: ['impound:read'],
  ),
};

// ── Top-level parser — handles both B-098 (minimal) and B-098A (expanded) ─────
//
// Exposed at library scope so tests can call it directly without HTTP.
// The B-098A response body is wrapped in {"data": {...}}.
// B-098 sends the session object at the top level.

BootstrapSession bootstrapSessionFromJson(Map<String, dynamic> body) {
  // B-098A wraps everything under "data"; unwrap if present.
  final j = body.containsKey('data')
      ? body['data'] as Map<String, dynamic>
      : body;

  // Presence of "feature_flags" is the reliable indicator of expanded contract.
  if (j.containsKey('feature_flags')) {
    return _parseExpanded(j);
  }
  return _parseMinimal(j);
}

BootstrapSession _parseMinimal(Map<String, dynamic> j) {
  final userJson = j['user'] as Map<String, dynamic>;
  final activeTenantJson =
      j['activeTenant'] as Map<String, dynamic>? ??
      {'tenantId': userJson['tenantId'], 'displayName': userJson['tenantId']};

  return BootstrapSession(
    activeTenant: TenantContext(
      tenantId: activeTenantJson['tenantId'] as String,
      displayName: activeTenantJson['displayName'] as String,
    ),
    availableTenants: (j['availableTenants'] as List<dynamic>? ?? [])
        .map(
          (t) => TenantContext(
            tenantId: (t as Map<String, dynamic>)['tenantId'] as String,
            displayName: t['displayName'] as String,
          ),
        )
        .toList(),
    user: AuthenticatedUser(
      userId: userJson['sub'] as String,
      email: userJson['email'] as String,
      name: userJson['name'] as String?,
      tenantRole: userJson['tenantRole'] as String,
      tenantRoles: (userJson['tenantRoles'] as List<dynamic>).cast<String>(),
      scope: userJson['scope'] as String? ?? 'tenant',
    ),
    enabledModules: (j['enabledModules'] as List<dynamic>? ?? [])
        .map(
          (m) => EnabledModule(
            id: (m as Map<String, dynamic>)['id'] as String,
            title: m['title'] as String,
            route: m['route'] as String,
            requiredPermissions:
                (m['requiredPermissions'] as List<dynamic>? ?? [])
                    .cast<String>(),
          ),
        )
        .toList(),
    permissions: PermissionSet(
      Set<String>.from(
        (userJson['permissions'] as List<dynamic>? ?? []).cast<String>(),
      ),
    ),
    mobilePolicy: _mobilePolicyFromLegacyJson(
      j['mobilePolicy'] as Map<String, dynamic>? ?? const {},
    ),
    expenseCategories: (j['expenseCategories'] as List<dynamic>? ?? [])
        .map(
          (c) => ExpenseCategorySnapshot(
            id: (c as Map<String, dynamic>)['id'] as String,
            label: c['label'] as String,
            requiresReceipt: c['requiresReceipt'] as bool? ?? false,
            limit: (c['limit'] as num?)?.toDouble(),
          ),
        )
        .toList(),
    expensePolicy: _expensePolicyFromJson(
      j['expensePolicy'] as Map<String, dynamic>? ?? const {},
    ),
    mobileAppAllowed: _mobileAppAllowedFrom(j),
    screenAccess: _screenAccessFrom(j),
    navigation: NavSettings.fromJson(j['navigation']),
  );
}

BootstrapSession _parseExpanded(Map<String, dynamic> j) {
  final tenantJson = j['tenant'] as Map<String, dynamic>;
  final userJson = j['user'] as Map<String, dynamic>;
  final roles = (j['roles'] as List<dynamic>? ?? []).cast<String>();
  final permissions = (j['permissions'] as List<dynamic>? ?? []).cast<String>();

  final activeTenant = TenantContext(
    tenantId: tenantJson['id'] as String,
    displayName: tenantJson['name'] as String,
  );

  // Map platform module keys to navigation modules via the local lookup table.
  final rawModules = (j['modules'] as List<dynamic>? ?? [])
      .cast<Map<String, dynamic>>();
  final enabledModules = rawModules.where((m) => m['enabled'] == true).expand((
    m,
  ) {
    final key = m['key'] as String;
    final def = _kNavigationModules[key];
    if (def == null) return const <EnabledModule>[];
    return [
      EnabledModule(
        id: key,
        title: def.title,
        route: def.route,
        requiredPermissions: def.perms,
      ),
    ];
  }).toList();

  // Expense categories — B-098A uses legacy `expenseCategories` field with
  // `name` (not `label`) and a nested `policy` object.
  final legacyCats = (j['expenseCategories'] as List<dynamic>? ?? [])
      .cast<Map<String, dynamic>>();
  final expenseCategories = legacyCats.map((c) {
    final policy = c['policy'] as Map<String, dynamic>?;
    return ExpenseCategorySnapshot(
      id: c['id'] as String,
      label: c['name'] as String,
      requiresReceipt: policy?['receiptRequired'] as bool? ?? false,
      limit: (policy?['defaultLimit'] as num?)?.toDouble(),
    );
  }).toList();

  // Derive ExpensePolicySnapshot from the catalog items.
  final expensePolicy = ExpensePolicySnapshot(
    version: 'b098a',
    categoryLimits: {
      for (final c in expenseCategories)
        if (c.limit != null) c.id: c.limit!,
    },
    receiptRequiredCategories: {
      for (final c in expenseCategories)
        if (c.requiresReceipt) c.id,
    },
  );

  // Feature flags
  final flagsJson = j['feature_flags'] as Map<String, dynamic>? ?? {};
  final featureFlags = flagsJson.map((key, value) {
    final f = value as Map<String, dynamic>;
    return MapEntry(
      key,
      FeatureFlag(
        enabled: f['enabled'] as bool? ?? false,
        status: CapabilityStatus.fromString(f['status'] as String? ?? ''),
        reason: f['reason'] as String?,
      ),
    );
  });

  // Expanded mobile policy
  final policyJson = j['mobile_policy'] as Map<String, dynamic>? ?? {};
  final syncJ = policyJson['sync'] as Map<String, dynamic>? ?? {};
  final evidJ = policyJson['evidence'] as Map<String, dynamic>? ?? {};

  final expandedPolicy = ExpandedMobilePolicy(
    sync: SyncPolicy(
      actionsEnabled: syncJ['actions_enabled'] as bool? ?? false,
      maxBatchSize: syncJ['max_batch_size'] as int? ?? 50,
      implementedDomains: (syncJ['implemented_domains'] as List<dynamic>? ?? [])
          .cast<String>(),
      plannedDomains: (syncJ['planned_domains'] as List<dynamic>? ?? [])
          .cast<String>(),
    ),
    evidence: EvidencePolicy(
      checklistAttachments: CapabilityStatus.fromString(
        evidJ['checklist_attachments'] as String? ?? 'planned',
      ),
      workOrderEvidence: CapabilityStatus.fromString(
        evidJ['work_order_evidence'] as String? ?? 'planned',
      ),
      genericUpload: CapabilityStatus.fromString(
        evidJ['generic_upload'] as String? ?? 'planned',
      ),
      maxUploadMb: evidJ['max_upload_mb'] as int? ?? 10,
    ),
  );

  // Legacy MobilePolicy derived from expanded fields.
  final mobilePolicy = MobilePolicy(
    offlineEnabled: true,
    syncBatchSize: expandedPolicy.sync.maxBatchSize,
    receiptMaxSizeMb: expandedPolicy.evidence.maxUploadMb,
  );

  // Contract metadata
  final contractJ = j['contract'] as Map<String, dynamic>?;
  final contractMeta = contractJ == null
      ? null
      : BootstrapContractMeta(
          version: contractJ['version'] as String,
          schemaVersion: contractJ['schemaVersion'] as int,
          status: contractJ['status'] as String,
        );

  // Sync cursors
  final syncCursJ = j['sync'] as Map<String, dynamic>? ?? {};
  final syncCursors = SyncCursors(
    workOrdersCursor: syncCursJ['workOrdersCursor'] as String?,
    checklistsCursor: syncCursJ['checklistsCursor'] as String?,
    expensesCursor: syncCursJ['expensesCursor'] as String?,
    inventoryCursor: syncCursJ['inventoryCursor'] as String?,
  );

  final rawAvailable = j['available_tenants'] as List<dynamic>? ?? [];
  final availableTenants = rawAvailable.isNotEmpty
      ? rawAvailable.map((t) {
          final m = t as Map<String, dynamic>;
          return TenantContext(
            tenantId: m['tenantId'] as String,
            displayName: m['displayName'] as String,
            userRole: m['userRole'] as String?,
          );
        }).toList()
      : [activeTenant];

  return BootstrapSession(
    activeTenant: activeTenant,
    availableTenants: availableTenants,
    user: AuthenticatedUser(
      userId: userJson['id'] as String,
      email: userJson['email'] as String,
      name: userJson['name'] as String?,
      tenantRole: roles.isNotEmpty ? roles.first : 'tenant_member',
      tenantRoles: roles,
      scope: 'tenant',
    ),
    enabledModules: enabledModules,
    permissions: PermissionSet(Set.from(permissions)),
    mobilePolicy: mobilePolicy,
    expenseCategories: expenseCategories,
    expensePolicy: expensePolicy,
    featureFlags: featureFlags,
    expandedPolicy: expandedPolicy,
    contractMeta: contractMeta,
    syncCursors: syncCursors,
    mobileAppAllowed: _mobileAppAllowedFrom(j),
    screenAccess: _screenAccessFrom(j),
    navigation: NavSettings.fromJson(j['navigation']),
  );
}

MobileScreenAccess _screenAccessFrom(Map<String, dynamic> j) {
  final access = j['access'];
  return switch (access) {
    final Map<String, dynamic> fields &&
        {
          'channel': {'tow_app': {'allowed': final bool allowed}},
          'screens': final screens,
        } =>
      MobileScreenAccess.fromFields(
        towAllowed: allowed,
        home: fields['home'],
        screens: screens,
        yard: fields['yard'],
      ),
    _ => const MobileScreenAccess.closed(),
  };
}

/// `access.channel.mobile_app.allowed`; ausente ou de outra forma = `null`.
bool? _mobileAppAllowedFrom(Map<String, dynamic> j) {
  if (j['access'] case {'channel': {'mobile_app': {'allowed': final bool v}}}) {
    return v;
  }
  return null;
}

MobilePolicy _mobilePolicyFromLegacyJson(Map<String, dynamic> j) =>
    MobilePolicy(
      offlineEnabled: j['offlineEnabled'] as bool? ?? true,
      syncBatchSize: j['syncBatchSize'] as int? ?? 25,
      receiptMaxSizeMb: j['receiptMaxSizeMb'] as int? ?? 10,
    );

ExpensePolicySnapshot _expensePolicyFromJson(Map<String, dynamic> j) =>
    ExpensePolicySnapshot(
      version: j['version'] as String? ?? '1.0',
      categoryLimits: (j['categoryLimits'] as Map<String, dynamic>? ?? {}).map(
        (k, v) => MapEntry(k, (v as num).toDouble()),
      ),
      receiptRequiredCategories: Set<String>.from(
        (j['receiptRequiredCategories'] as List<dynamic>? ?? []),
      ),
    );

// ── O dono do cache (B-APP-SESSAO-RENOVA, D6c) ────────────────────────────────

/// O bootstrap guardado vale só para a sessão que o gravou. Um cache antigo,
/// sem dono, vale só para a sessão antiga (também sem identificador) da mesma
/// pessoa na mesma organização. A recusa é na leitura: não depende de a
/// limpeza do cache ter dado certo.
bool bootstrapBelongsTo(BootstrapSession cached, AuthSession session) {
  final owner = cached.ownerKey;
  // dart format off
    if (owner != null) return owner == sessionKeyOf(session); // dono gravado: tem de ser esta sessão
    return session.sessionNonce == null && cached.user.userId == session.user.sub && cached.activeTenant.tenantId == session.user.tenantId; // cache antigo, sem dono
  // dart format on
}

// ── Dio / remote implementation ───────────────────────────────────────────────

class DioMobileBootstrapRepository implements MobileBootstrapRepository {
  DioMobileBootstrapRepository(
    this._storage, {
    required Dio Function(ApiConfig config) createClient,
  }) : _createClient = createClient;

  final AuthTokenStorage _storage;
  final Dio Function(ApiConfig config) _createClient;

  @override
  Future<BootstrapSession> fetch(AuthSession? session) async {
    if (session == null) throw const ApiUnauthorizedError();

    final client = _createClient(
      ApiConfig(accessToken: session.tokens.accessToken),
    );
    try {
      final response = await client.get(ExpenseApiEndpoints.mobileBootstrap);
      // dart format off
      final bootstrap = bootstrapSessionFromJson(response.data as Map<String, dynamic>).withOwnerKey(sessionKeyOf(session)); // dono: fetch remoto
      // dart format on
      await cache(bootstrap);
      return bootstrap;
    } on DioException catch (e) {
      throw mapDioError(e);
    }
  }

  @override
  Future<BootstrapSession?> restoreCached() async {
    final json = await _storage.loadBootstrapJson();
    if (json == null) return null;
    try {
      return BootstrapSessionCodec.decode(json);
    } catch (_) {
      await _storage.clearBootstrap();
      return null;
    }
  }

  @override
  Future<void> cache(BootstrapSession session) =>
      _storage.saveBootstrapJson(BootstrapSessionCodec.encode(session));

  @override
  Future<void> clearCache() => _storage.clearBootstrap();
}

// ── Riverpod providers ────────────────────────────────────────────────────────

final mobileBootstrapRepositoryProvider = Provider<MobileBootstrapRepository>((
  ref,
) {
  final storage = ref.watch(authTokenStorageProvider);
  if (kIsRemoteAuth) {
    // D5: o bootstrap também passa pela porta da renovação.
    return DioMobileBootstrapRepository(
      storage,
      createClient: (config) => sessionHttpClient(ref, config),
    );
  }
  return LocalDevBootstrapRepository(storage);
});

// ── Falha do bootstrap ────────────────────────────────────────────────────────

/// O Riverpod 3 tenta de novo sozinho até 10 vezes e, enquanto isso, o estado
/// segue "carregando" e o `.future` não responde: sem internet ou com o
/// servidor lento, a pessoa ficava minutos só com a rodinha. A falha aparece na
/// hora, com o botão de tentar de novo.
Duration? _semTentativaAutomatica(int _, Object _) => null;

/// Lê o bootstrap e, se a leitura falhou, lê de novo sozinho quando a internet
/// voltar.
Future<BootstrapSession> _lerBootstrap(Ref ref) async {
  var falhou = false;
  ref.listen(networkStatusProvider, (anterior, atual) {
    if (falhou &&
        atual == NetworkStatus.online &&
        anterior != NetworkStatus.online) {
      ref.invalidateSelf();
    }
  });
  try {
    // B-APP-SESSAO-RENOVA (D6): só a chave da sessão; renovar não recarrega.
    final key = await ref.watch(
      authStateProvider.selectAsync(sessionKeyOfState),
    );
    final session = ref.read(authStateProvider).asData?.value.session;
    final repo = ref.watch(mobileBootstrapRepositoryProvider);

    if (key != null && session != null) {
      final cached = await repo.restoreCached();
      if (cached != null && bootstrapBelongsTo(cached, session)) {
        return cached;
      }

      final fetched = await repo.fetch(session);
      await repo.cache(fetched);
      return fetched;
    }

    return await repo.fetch(null);
  } catch (_) {
    falhou = true;
    rethrow;
  }
}

// ── Bootstrap session provider (FutureProvider — kept for backward compat) ────
//
// All screens and pre-B-098 tests continue to use this provider unchanged.
// HomeScreen now watches bootstrapNotifierProvider for retry/switchTenant.

final bootstrapSessionProvider = FutureProvider<BootstrapSession>(
  _lerBootstrap,
  retry: _semTentativaAutomatica,
);

// ── Bootstrap notifier (B-098) — adds retry() (a troca é do orquestrador) ────

class BootstrapNotifier extends AsyncNotifier<BootstrapSession> {
  @override
  Future<BootstrapSession> build() => _lerBootstrap(ref);

  Future<void> retry() async {
    final repo = ref.read(mobileBootstrapRepositoryProvider);
    try {
      await repo.clearCache();
    } catch (_) {
      // A guarda do aparelho falhou: a nova tentativa não pode parar por isso.
    }
    if (!ref.mounted) return;
    // As outras telas leem a mesma falha: a nova tentativa vale para todas.
    if (ref.exists(bootstrapSessionProvider) &&
        ref.read(bootstrapSessionProvider).hasError) {
      ref.invalidate(bootstrapSessionProvider);
    }
    ref.invalidateSelf();
  }
}

final bootstrapNotifierProvider =
    AsyncNotifierProvider<BootstrapNotifier, BootstrapSession>(
      BootstrapNotifier.new,
      retry: _semTentativaAutomatica,
    );
