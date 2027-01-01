import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_access.dart';
import 'package:flutter_test/flutter_test.dart';

final session = AuthSession(
  tokens: AuthTokens(accessToken: 'test-only', expiresAt: DateTime.utc(2030)),
  user: const AuthUser(
    sub: 'user-test',
    email: 'test@example.invalid',
    tenantId: 'org-test',
    tenantRole: 'yard_operator',
    tenantRoles: ['yard_operator'],
    permissions: [],
    scope: 'tenant',
  ),
);

Map<String, Object?> bootstrap({Object? access}) => {
  'data': {
    'tenant': {'id': 'org-test'},
    'user': {'id': 'user-test'},
    'access': access,
  },
};

void main() {
  test('T-01 papel e permissões locais não concedem entrada', () {
    final access = FieldWebAccess.fromBootstrap(bootstrap(), session);
    expect(access.home, '/sem-acesso');
    expect(access.allows('/patio'), isFalse);
    expect(access.allows('/guincho'), isFalse);
  });
  test('T-02 entrada de pátio só com sim explícito do servidor', () {
    for (final enabled in [null, false, 'true', 1]) {
      expect(
        FieldWebAccess.fromBootstrap(
          bootstrap(
            access: {
              'yard': {'enabled': enabled},
            },
          ),
          session,
        ).yard,
        isFalse,
      );
    }
    final access = FieldWebAccess.fromBootstrap(
      bootstrap(
        access: {
          'yard': {'enabled': true},
        },
      ),
      session,
    );
    expect(access.home, '/patio');
    expect(access.allows('/patio'), isTrue);
    expect(access.allows('/guincho'), isFalse);
  });
  test('T-03 guincho exige canal, vínculo e tela; ambos oferecem escolha', () {
    final fields = <String, Object?>{
      'channel': {
        'tow_app': {'allowed': true, 'reason': null},
      },
      'tow': {
        'driver': {'id': 'test-driver'},
      },
      'screens': ['mobile.workOrders'],
      'yard': {'enabled': true},
    };
    expect(
      FieldWebAccess.fromBootstrap(bootstrap(access: fields), session).home,
      '/operacoes',
    );
    for (final key in ['channel', 'tow', 'screens']) {
      final incomplete = {...fields}..remove(key);
      expect(
        FieldWebAccess.fromBootstrap(
          bootstrap(access: incomplete),
          session,
        ).tow,
        isFalse,
        reason: key,
      );
    }
  });
  test('T-04 resposta sem identidade correspondente é recusada', () {
    for (final field in ['tenant', 'user']) {
      final data = (bootstrap()['data'] as Map)..[field] = {'id': 'unexpected'};
      expect(
        () => FieldWebAccess.fromBootstrap({'data': data}, session),
        throwsFormatException,
      );
    }
    expect(
      () => FieldWebAccess.fromBootstrap({}, session),
      throwsFormatException,
    );
  });
  test('T-05 endereço desconhecido não ganha acesso', () {
    final access = FieldWebAccess.fromBootstrap(
      bootstrap(
        access: {
          'yard': {'enabled': true},
        },
      ),
      session,
    );
    expect(access.allows('/authority'), isFalse);
    expect(access.allows('/patio/unknown'), isFalse);
  });
  test(
    'W3-01 autoridade e combinações dependem das capacidades do servidor',
    () {
      const authority = FieldWebAccess(authorityCapabilities: {'profile'});
      expect(authority.home, '/authority');
      expect(authority.allows('/authority/profile'), isTrue);
      expect(authority.allows('/authority/request-removal'), isFalse);
      expect(authority.allows('/patio'), isFalse);
      expect(authority.allows('/guincho'), isFalse);
      expect(
        const FieldWebAccess(authorityCapabilities: {'invented'}).home,
        '/sem-acesso',
      );
      expect(
        const FieldWebAccess(
          yard: true,
          authorityCapabilities: {'profile'},
        ).home,
        '/operacoes',
      );
      expect(
        const FieldWebAccess(
          tow: true,
          authorityCapabilities: {'my_requests'},
        ).home,
        '/operacoes',
      );
    },
  );
  test('T-24 projeção para gates mantém só módulos e permissões efetivos', () {
    final body = bootstrap(
      access: {
        'channel': {
          'tow_app': {'allowed': true, 'reason': null},
        },
        'tow': {
          'driver': {'id': 'test-driver'},
        },
        'screens': ['mobile.workOrders'],
      },
    );
    (body['data'] as Map)['modules'] = [
      {'key': 'work_orders', 'enabled': true},
      {'key': 'tenant_checklist', 'enabled': false},
    ];
    (body['data'] as Map)['permissions'] = ['work_orders:read'];
    final snapshot = FieldWebAccess.fromBootstrap(body, session).bootstrap!;
    expect(snapshot.screenAccess.allows(MobileScreen.workOrders), isTrue);
    expect(snapshot.screenAccess.allows(MobileScreen.towExecution), isFalse);
    expect(snapshot.enabledModules.map((m) => m.id), ['work_orders']);
    expect(snapshot.permissions.permissions, {'work_orders:read'});
    expect(snapshot.activeTenant.tenantId, session.user.tenantId);
    expect(snapshot.user.userId, session.user.sub);
    expect(snapshot.mobilePolicy.offlineEnabled, isFalse);
  });
}
