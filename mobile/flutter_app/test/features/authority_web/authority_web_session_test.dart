import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/config/server_config.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_removal_store.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_repository.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority_web/authority_web_session.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

const _session = AuthoritySession(
  token: 'token-de-teste',
  authorityName: 'Autoridade de teste',
  locationNoticeRequired: true,
  unitId: 'unidade-de-teste',
  capabilities: {'my_requests'},
  credentialKey: 'credencial-de-teste',
);

void main() {
  test('a sessão é lida na mesma aba e outra aba começa vazia', () async {
    final first = ProviderContainer(
      overrides: [
        authorityWebSessionStorageOverride(),
        authorityConfigurationErrorProvider.overrideWithValue(null),
      ],
    );
    addTearDown(first.dispose);

    final storage = first.read(authoritySessionStorageProvider);
    expect(await storage.read(), isNull);
    await storage.write(_session);
    final restored = await first.read(authorityAuthStateProvider.future);
    expect(restored.isAuthenticated, isTrue);
    expect(restored.session?.token, _session.token);
    expect(restored.session?.authorityName, _session.authorityName);
    expect(
      restored.session?.locationNoticeRequired,
      _session.locationNoticeRequired,
    );
    expect(restored.session?.unitId, _session.unitId);
    expect(restored.session?.capabilities, _session.capabilities);

    final second = ProviderContainer(
      overrides: [
        authorityWebSessionStorageOverride(),
        authorityConfigurationErrorProvider.overrideWithValue(null),
      ],
    );
    addTearDown(second.dispose);

    expect(await second.read(authoritySessionStorageProvider).read(), isNull);
    expect(
      (await second.read(authorityAuthStateProvider.future)).isAuthenticated,
      isFalse,
    );
    expect((await storage.read())?.token, _session.token);
  });

  test('logout solicita a revogação e limpa a sessão da aba', () async {
    final dio = Dio();
    addTearDown(() => dio.close(force: true));
    final logoutRequests = <RequestOptions>[];
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) {
          logoutRequests.add(options);
          handler.resolve(
            Response<void>(requestOptions: options, statusCode: 200),
          );
        },
      ),
    );
    final container = ProviderContainer(
      overrides: [
        authorityWebSessionStorageOverride(),
        authorityConfigurationErrorProvider.overrideWithValue(null),
        authorityRemovalStoreProvider.overrideWithValue(
          InMemoryAuthorityRemovalStore(),
        ),
        authorityRepositoryProvider.overrideWithValue(
          AuthorityRepository(erpDio: dio, portalDio: dio),
        ),
      ],
    );
    addTearDown(container.dispose);

    final storage = container.read(authoritySessionStorageProvider);
    await storage.write(_session);
    expect(
      (await container.read(authorityAuthStateProvider.future)).isAuthenticated,
      isTrue,
    );

    await container.read(authorityAuthStateProvider.notifier).logout();

    final request = logoutRequests.single;
    expect(request.method, 'POST');
    expect(request.path, '/portal/v1/authority-mobile/logout');
    expect(request.headers[kAuthoritySessionHeader], _session.token);
    expect(await storage.read(), isNull);
    expect(
      (await container.read(authorityAuthStateProvider.future)).isAuthenticated,
      isFalse,
    );
  });
}
