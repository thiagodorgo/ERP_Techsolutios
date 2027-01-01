import 'package:equatable/equatable.dart';

import '../../features/navigation/domain/nav_settings.dart';

import '../permissions/permission_resolver.dart';
import 'bootstrap_expanded_session.dart';

enum MobileScreen {
  workOrders('mobile.workOrders'),
  towExecution('mobile.towExecution'),
  towInspection('mobile.towInspection');

  const MobileScreen(this.id);
  final String id;
}

/// Projeção do catálogo do servidor usada somente para navegação.
class MobileScreenAccess extends Equatable {
  const MobileScreenAccess.closed()
    : towAllowed = false,
      home = null,
      screens = const {},
      yardEnabled = false,
      yardReason = null,
      yards = const [];

  MobileScreenAccess.fromFields({
    required this.towAllowed,
    required Object? home,
    required Object? screens,
    Object? yard,
  }) : home = MobileScreen.values
           .where((screen) => screen.id == home)
           .firstOrNull,
       screens = Set.unmodifiable({
         if (screens is List<Object?> && screens.every((id) => id is String))
           for (final screen in MobileScreen.values)
             if (screens.contains(screen.id)) screen,
       }),
       yardEnabled = yard is Map && yard['enabled'] == true,
       yardReason = yard is Map && yard['reason'] is String
           ? yard['reason'] as String
           : null,
       yards = List<({String id, String name})>.unmodifiable([
         if (yard is Map && yard['yards'] is List)
           for (final item in yard['yards'] as List)
             if (item is Map && item['id'] is String && item['name'] is String)
               (id: item['id'] as String, name: item['name'] as String),
       ]);

  final bool towAllowed;
  final MobileScreen? home;
  final Set<MobileScreen> screens;
  final bool yardEnabled;
  final String? yardReason;
  final List<({String id, String name})> yards;

  bool allows(MobileScreen screen) => towAllowed && screens.contains(screen);

  MobileScreen? get allowedHome {
    final candidate = home;
    return candidate != null && allows(candidate) ? candidate : null;
  }

  @override
  List<Object?> get props => [
    towAllowed,
    home,
    screens,
    yardEnabled,
    yardReason,
    yards,
  ];
}

class AuthenticatedUser extends Equatable {
  const AuthenticatedUser({
    required this.userId,
    required this.email,
    this.name,
    required this.tenantRole,
    required this.tenantRoles,
    required this.scope,
  });

  final String userId;
  final String email;
  final String? name;
  final String tenantRole;
  final List<String> tenantRoles;
  final String scope;

  @override
  List<Object?> get props => [
    userId,
    email,
    name,
    tenantRole,
    tenantRoles,
    scope,
  ];
}

class TenantContext extends Equatable {
  const TenantContext({
    required this.tenantId,
    required this.displayName,
    this.userRole,
  });

  final String tenantId;
  final String displayName;
  final String? userRole;

  @override
  List<Object?> get props => [tenantId, displayName, userRole];
}

class EnabledModule extends Equatable {
  const EnabledModule({
    required this.id,
    required this.title,
    required this.route,
    this.requiredPermissions = const <String>[],
  });

  final String id;
  final String title;
  final String route;
  final List<String> requiredPermissions;

  @override
  List<Object?> get props => [id, title, route, requiredPermissions];
}

class MobilePolicy extends Equatable {
  const MobilePolicy({
    required this.offlineEnabled,
    required this.syncBatchSize,
    required this.receiptMaxSizeMb,
  });

  final bool offlineEnabled;
  final int syncBatchSize;
  final int receiptMaxSizeMb;

  @override
  List<Object?> get props => [offlineEnabled, syncBatchSize, receiptMaxSizeMb];
}

class ExpenseCategorySnapshot extends Equatable {
  const ExpenseCategorySnapshot({
    required this.id,
    required this.label,
    required this.requiresReceipt,
    this.limit,
  });

  final String id;
  final String label;
  final bool requiresReceipt;
  final double? limit;

  @override
  List<Object?> get props => [id, label, requiresReceipt, limit];
}

class ExpensePolicySnapshot extends Equatable {
  const ExpensePolicySnapshot({
    required this.version,
    required this.categoryLimits,
    required this.receiptRequiredCategories,
  });

  final String version;
  final Map<String, double> categoryLimits;
  final Set<String> receiptRequiredCategories;

  @override
  List<Object?> get props => [
    version,
    categoryLimits,
    receiptRequiredCategories,
  ];
}

class BootstrapSession extends Equatable {
  const BootstrapSession({
    required this.activeTenant,
    required this.enabledModules,
    required this.permissions,
    this.availableTenants = const <TenantContext>[],
    this.user = const AuthenticatedUser(
      userId: 'employee-1',
      email: 'tecnico@tenant.demo',
      tenantRole: 'field_technician',
      tenantRoles: <String>['field_technician'],
      scope: 'tenant',
    ),
    this.mobilePolicy = const MobilePolicy(
      offlineEnabled: true,
      syncBatchSize: 25,
      receiptMaxSizeMb: 10,
    ),
    this.expenseCategories = const <ExpenseCategorySnapshot>[],
    this.expensePolicy = const ExpensePolicySnapshot(
      version: '2026-06-11',
      categoryLimits: <String, double>{},
      receiptRequiredCategories: <String>{},
    ),
    // Expanded contract fields — absent when loaded from cache (defaults apply).
    this.featureFlags = const <String, FeatureFlag>{},
    this.expandedPolicy = ExpandedMobilePolicy.defaultPolicy,
    this.contractMeta,
    this.syncCursors = SyncCursors.empty,
    this.ownerKey,
    this.mobileAppAllowed,
    this.screenAccess = const MobileScreenAccess.closed(),
    this.navigation = const NavSettings.off(),
  });

  final TenantContext activeTenant;
  final List<TenantContext> availableTenants;
  final AuthenticatedUser user;
  final List<EnabledModule> enabledModules;
  final PermissionSet permissions;
  final MobilePolicy mobilePolicy;
  final List<ExpenseCategorySnapshot> expenseCategories;
  final ExpensePolicySnapshot expensePolicy;

  // Expanded bootstrap fields (B-098A). Empty/default when session comes from cache.
  final Map<String, FeatureFlag> featureFlags;
  final ExpandedMobilePolicy expandedPolicy;
  final BootstrapContractMeta? contractMeta;
  final SyncCursors syncCursors;

  /// B-APP-SESSAO-RENOVA (D6c): a chave da sessão que gravou este bootstrap
  /// (`sessionKeyOf`). `null` num cache antigo, gravado antes do dono existir.
  final String? ownerKey;

  /// B-APP-SO-CAMPO: o que o servidor disse sobre esta pessoa usar o app.
  /// `null` = o servidor (ou o cache antigo) não disse: não recusa.
  final bool? mobileAppAllowed;
  final MobileScreenAccess screenAccess;
  final NavSettings navigation;

  /// Uma cópia com o dono [key].
  BootstrapSession withOwnerKey(String key) => BootstrapSession(
    activeTenant: activeTenant,
    availableTenants: availableTenants,
    user: user,
    enabledModules: enabledModules,
    permissions: permissions,
    mobilePolicy: mobilePolicy,
    expenseCategories: expenseCategories,
    expensePolicy: expensePolicy,
    featureFlags: featureFlags,
    expandedPolicy: expandedPolicy,
    contractMeta: contractMeta,
    syncCursors: syncCursors,
    ownerKey: key,
    mobileAppAllowed: mobileAppAllowed,
    screenAccess: screenAccess,
    navigation: navigation,
  );

  /// Returns true only when the backend explicitly enabled this flag.
  bool isFeatureEnabled(String flagKey) =>
      featureFlags[flagKey]?.enabled ?? false;

  /// Returns the backend-reported capability status for [flagKey].
  /// Defaults to [CapabilityStatus.unavailable] when the flag is absent.
  CapabilityStatus featureStatus(String flagKey) =>
      featureFlags[flagKey]?.status ?? CapabilityStatus.unavailable;

  @override
  List<Object?> get props => [
    activeTenant,
    availableTenants,
    user,
    enabledModules,
    permissions,
    mobilePolicy,
    expenseCategories,
    expensePolicy,
    featureFlags,
    expandedPolicy,
    contractMeta,
    syncCursors,
    ownerKey,
    mobileAppAllowed,
    screenAccess,
    navigation,
  ];
}

const devBootstrapSession = BootstrapSession(
  activeTenant: TenantContext(
    tenantId: 'tenant-demo',
    displayName: 'Organização Demonstração',
  ),
  availableTenants: [
    TenantContext(
      tenantId: 'tenant-demo',
      displayName: 'Organização Demonstração',
    ),
    TenantContext(
      tenantId: 'tenant-field',
      displayName: 'Organização Serviços de Campo',
    ),
  ],
  enabledModules: [
    EnabledModule(
      id: 'expense_management',
      title: 'Gestão de Despesas',
      route: '/expenses',
      requiredPermissions: ['expense_report:read', 'expense_report:create'],
    ),
    EnabledModule(
      id: 'field_operations',
      title: 'Operações de Campo',
      route: '/work-orders',
      requiredPermissions: ['field_location:send'],
    ),
    EnabledModule(
      id: 'tenant_checklist',
      title: 'Checklists',
      route: '/checklists',
      requiredPermissions: ['checklist_runs:read'],
    ),
    EnabledModule(
      id: 'inventory',
      title: 'Estoque do Técnico',
      route: '/inventory',
      requiredPermissions: ['inventory.read'],
    ),
  ],
  // B-MOBILE-GATE-CHAVE — subconjunto do que o catálogo do servidor dá ao técnico de campo (T4.3), igual à lista do
  // `LocalDevAuthRepository`. Sem chave inventada.
  permissions: PermissionSet({
    'dashboard:read',
    'expense_report:create',
    'expense_report:read_own',
    'expense_report:update',
    'expense_report:submit',
    'expense_sync:write',
    'field_location:send',
    'work_orders:read',
    'work_orders:status',
    'inventory.read',
    'checklist_runs:read',
    'checklist_runs:update',
    'checklist_runs:complete',
    'checklist_runs:acknowledge',
  }),
  expenseCategories: [
    ExpenseCategorySnapshot(
      id: 'fuel',
      label: 'Combustivel',
      requiresReceipt: true,
      limit: 150,
    ),
    ExpenseCategorySnapshot(
      id: 'meal',
      label: 'Alimentação',
      requiresReceipt: false,
      limit: 80,
    ),
    ExpenseCategorySnapshot(
      id: 'parking',
      label: 'Estacionamento',
      requiresReceipt: true,
      limit: 60,
    ),
  ],
  expensePolicy: ExpensePolicySnapshot(
    version: '2026-06-11',
    categoryLimits: {'fuel': 150, 'meal': 80, 'parking': 60},
    receiptRequiredCategories: {'fuel', 'parking'},
  ),
);
