import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_repository.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_token_storage.dart';
import 'package:erp_techsolutions_mobile/core/network/http_client.dart';
import 'package:erp_techsolutions_mobile/core/config/server_config.dart';
import 'package:erp_techsolutions_mobile/core/config/app_config.dart';
import 'package:erp_techsolutions_mobile/features/auth/login_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

const _demoExplicita =
    String.fromEnvironment('ERP_ENV') == 'dev' &&
    String.fromEnvironment('ERP_AUTH_MODE') == 'local';

bool containerErrorForBuild() {
  final container = ProviderContainer();
  final error = container.read(serverConfigurationErrorProvider);
  container.dispose();
  return error != null;
}

void main() {
  test('padrões de repositório e endereço acompanham o build', () {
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
      expect(kDefaultApiBaseUrl, kIsDevMode ? 'http://10.0.2.2:3000' : '');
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
      if (!kIsDevMode && !const bool.hasEnvironment('API_BASE_URL')) {
        final container = ProviderContainer();
        addTearDown(container.dispose);
        expect(
          container.read(serverConfigurationErrorProvider),
          kServerAddressError,
        );
        expect(find.textContaining('endereço do servidor'), findsWidgets);
      } else if (containerErrorForBuild()) {
        expect(find.textContaining('endereço do servidor'), findsWidgets);
      } else {
        expect(find.textContaining('endereço do servidor'), findsNothing);
      }
      expect(find.text('Sessão de desenvolvimento'), findsNothing);
    }
  });
}
