import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_repository.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_token_storage.dart';
import 'package:erp_techsolutions_mobile/core/network/http_client.dart';
import 'package:erp_techsolutions_mobile/features/auth/login_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

const _demoExplicita =
    String.fromEnvironment('ERP_ENV') == 'dev' &&
    String.fromEnvironment('ERP_AUTH_MODE') == 'local';

void main() {
  test('padrão usa repositório remoto e não inventa endereço', () {
    final container = ProviderContainer(
      overrides: [
        authTokenStorageProvider.overrideWithValue(InMemoryAuthTokenStorage()),
      ],
    );
    addTearDown(container.dispose);
    if (_demoExplicita) {
      expect(
        container.read(authRepositoryProvider),
        isA<LocalDevAuthRepository>(),
      );
    } else {
      expect(container.read(authRepositoryProvider), isA<DioAuthRepository>());
    }
    if (!const bool.hasEnvironment('API_BASE_URL')) {
      expect(kDefaultApiBaseUrl, isEmpty);
    }
  });

  test('repositório remoto não ressuscita sessão da demonstração', () async {
    final storage = InMemoryAuthTokenStorage();
    final demo = LocalDevAuthRepository(storage: storage);
    await demo.login(email: 'demo@example.test', password: 'demo');
    final remoto = DioAuthRepository(client: Dio(), storage: storage);
    expect(await remoto.restoreSession(), isNull);
    expect(remoto.currentSession(), isNull);
  });

  testWidgets('entrada mostra erro claro quando não há endereço', (
    tester,
  ) async {
    final storage = InMemoryAuthTokenStorage();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [authTokenStorageProvider.overrideWithValue(storage)],
        child: MaterialApp(
          theme: ErpMobileTheme.light(),
          home: const LoginScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();
    if (_demoExplicita) {
      expect(find.text('Sessão de desenvolvimento'), findsOneWidget);
    } else {
      expect(find.textContaining('endereço do servidor'), findsWidgets);
      expect(find.text('Sessão de desenvolvimento'), findsNothing);
    }
  });
}
