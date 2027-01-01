import '../features/auth/auth_models.dart';
import '../core/auth/session_renewal.dart';
import '../core/bootstrap/bootstrap_session.dart';
import '../core/permissions/permission_resolver.dart';

/// Somente o bootstrap autenticado decide as operações. Nunca o nome do papel.
class FieldWebAccess {
  const FieldWebAccess({
    this.tow = false,
    this.yard = false,
    this.authorityCapabilities = const {},
    this.permissions = const {},
    this.organizations = const {},
    this.yards = const [],
    this.bootstrap,
  });

  factory FieldWebAccess.fromBootstrap(Object? body, AuthSession session) {
    if (body is! Map) throw const FormatException();
    final data = body['data'];
    if (data is! Map ||
        data['tenant'] is! Map ||
        data['user'] is! Map ||
        data['tenant']['id'] != session.user.tenantId ||
        data['user']['id'] != session.user.sub) {
      throw const FormatException();
    }
    final access = data['access'];
    final channel = access is Map ? access['channel'] : null;
    final tow = channel is Map ? channel['tow_app'] : null;
    final yard = access is Map ? access['yard'] : null;
    final screens = access is Map ? access['screens'] : null;
    final organizations = <String, String>{};
    final available = data['available_tenants'];
    if (available is List) {
      for (final item in available) {
        if (item is Map &&
            item['tenantId'] is String &&
            item['displayName'] is String) {
          organizations[item['tenantId'] as String] =
              item['displayName'] as String;
        }
      }
    }
    final towEnabled =
        tow is Map &&
        tow['allowed'] == true &&
        tow['reason'] == null &&
        access is Map &&
        access['tow'] is Map &&
        screens is List &&
        screens.contains('mobile.workOrders');
    final permissions = Set<String>.unmodifiable(
      data['permissions'] is List
          ? (data['permissions'] as List).whereType<String>()
          : <String>[],
    );
    return FieldWebAccess(
      tow: towEnabled,
      yard: yard is Map && yard['enabled'] == true,
      permissions: permissions,
      organizations: Map.unmodifiable(organizations),
      yards: List.unmodifiable([
        if (yard is Map && yard['yards'] is List)
          for (final item in yard['yards'] as List)
            if (item is Map && item['id'] is String && item['name'] is String)
              (id: item['id'] as String, name: item['name'] as String),
      ]),
      bootstrap: BootstrapSession(
        activeTenant: TenantContext(
          tenantId: session.user.tenantId,
          displayName: data['tenant']['name'] is String
              ? data['tenant']['name'] as String
              : 'Organização',
        ),
        availableTenants: List.unmodifiable([
          for (final org in organizations.entries)
            TenantContext(tenantId: org.key, displayName: org.value),
        ]),
        user: AuthenticatedUser(
          userId: session.user.sub,
          email: session.user.email,
          tenantRole: session.user.tenantRole,
          tenantRoles: session.user.tenantRoles,
          scope: session.user.scope,
        ),
        permissions: PermissionSet(permissions),
        enabledModules: List.unmodifiable([
          if (data['modules'] is List)
            for (final module in data['modules'] as List)
              if (module is Map &&
                  module['enabled'] == true &&
                  module['key'] is String)
                EnabledModule(
                  id: module['key'] as String,
                  title: 'Operação',
                  route: '',
                ),
        ]),
        screenAccess: MobileScreenAccess.fromFields(
          towAllowed: towEnabled,
          home: access is Map ? access['home'] : null,
          screens: screens,
        ),
        mobilePolicy: const MobilePolicy(
          offlineEnabled: false,
          syncBatchSize: 0,
          receiptMaxSizeMb: 0,
        ),
        ownerKey: sessionKeyOf(session),
      ),
    );
  }

  final bool tow;
  final bool yard;
  final Set<String> authorityCapabilities;
  bool get authority => authorityCapabilities.any(
    const {'request_removal', 'my_requests', 'profile'}.contains,
  );
  bool get hasChoice => [tow, yard, authority].where((v) => v).length > 1;

  FieldWebAccess withAuthority(Set<String> capabilities) => FieldWebAccess(
    tow: tow,
    yard: yard,
    authorityCapabilities: Set.unmodifiable(capabilities),
    permissions: permissions,
    organizations: organizations,
    yards: yards,
    bootstrap: bootstrap,
  );
  final Set<String> permissions;
  final Map<String, String> organizations;
  final List<({String id, String name})> yards;

  /// Projeção em memória para os gates existentes de campoweb. Não importa
  /// bootstrap_repository, que também inicializa o grafo nativo do Android.
  final BootstrapSession? bootstrap;

  String get home => hasChoice
      ? '/operacoes'
      : tow
      ? '/guincho'
      : yard
      ? '/patio'
      : authority
      ? '/authority'
      : '/sem-acesso';

  bool allows(String path) => switch (path) {
    '/guincho' => tow,
    '/patio' => yard,
    '/operacoes' => tow || yard || authority,
    '/authority' => authority,
    '/authority/request-removal' => authorityCapabilities.contains(
      'request_removal',
    ),
    '/authority/my-requests' => authorityCapabilities.contains('my_requests'),
    '/authority/profile' => authorityCapabilities.contains('profile'),
    '/sem-acesso' => true,
    _ => false,
  };
}
