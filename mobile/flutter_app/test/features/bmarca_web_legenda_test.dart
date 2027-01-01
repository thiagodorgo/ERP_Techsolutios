import 'package:erp_techsolutions_mobile/authority_web/authority_web_login_screen.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/auth/login_screen.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_login_screen.dart';
import 'package:erp_techsolutions_mobile/shared/brand/patiosul_brand.dart';
import 'package:erp_techsolutions_mobile/shared/brand/patiosul_logo.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../field_web/field_web_session_test.dart' show Transport, enter;
import 'authority_web/authority_web_envio_test.dart' show AuthorityWebTestTab;

class _SemSessao extends AuthNotifier {
  @override
  Future<AuthState> build() async =>
      const AuthState(status: AuthStatus.unauthenticated);
}

class _Online extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.online;
}

void main() {
  final temas = {
    'claro': ErpMobileTheme.light(),
    'escuro': ErpMobileTheme.dark(),
    'alto contraste': ErpMobileTheme.highContrast(),
  };

  void prepara(WidgetTester tester) {
    tester.view.physicalSize = const Size(390, 812);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
  }

  void confereMarcaWeb(WidgetTester tester) {
    final logo = find.byType(PatiosulLogo);
    final legenda = find.text(patiosulNome);
    expect(logo, findsOneWidget);
    expect(legenda, findsOneWidget);
    expect(find.bySemanticsLabel(patiosulLogoRotulo), findsOneWidget);
    final desenho = tester.getRect(logo);
    final texto = tester.getRect(legenda);
    expect(texto.top, greaterThanOrEqualTo(desenho.bottom));
    expect(texto.center.dx, closeTo(desenho.center.dx, 1));
    expect(tester.takeException(), isNull);
  }

  for (final tema in temas.entries) {
    final nome = tema.key;
    testWidgets('marca web da autoridade preserva a legenda: $nome', (
      tester,
    ) async {
      prepara(tester);
      final tab = AuthorityWebTestTab();
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: tab.container,
          child: MaterialApp(
            theme: tema.value,
            home: const AuthorityWebLoginScreen(),
          ),
        ),
      );
      await tester.pumpAndSettle();
      confereMarcaWeb(tester);
      expect(
        find.byKey(const Key('entrar-botao')).hitTestable(),
        findsOneWidget,
      );
    });

    testWidgets('marca web de campo preserva a legenda: $nome', (tester) async {
      prepara(tester);
      final session = await tester.runAsync(() => enter(Transport()));
      await tester.pumpWidget(
        MaterialApp(
          theme: tema.value,
          home: FieldWebLoginScreen(session: session!, online: true),
        ),
      );
      await tester.pumpAndSettle();
      confereMarcaWeb(tester);
      expect(
        find.byKey(const Key('field-enter')).hitTestable(),
        findsOneWidget,
      );
      await tester.pumpWidget(const SizedBox());
    });

    testWidgets('marca do app continua sem legenda: $nome', (tester) async {
      prepara(tester);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authStateProvider.overrideWith(_SemSessao.new),
            networkStatusProvider.overrideWith(_Online.new),
          ],
          child: MaterialApp(theme: tema.value, home: const LoginScreen()),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.byType(PatiosulLogo), findsOneWidget);
      expect(find.bySemanticsLabel(patiosulLogoRotulo), findsOneWidget);
      expect(find.text(patiosulNome), findsNothing);
      expect(tester.takeException(), isNull);
    });
  }
}
