// B-MARCA-SO-PATIO-SUL (devmarca-ms2-1950 · D-DONO-2312-APP-MARCA-PATIO-SUL) —
// capturas das telas de marca (abertura e entrar, mais a troca de senha) nos
// 3 temas pessoais, como pede o mandato. Não é golden: grava PNG fora do
// repositório em `ERP_CAPTURAS_DIR`; sem a variável, o teste é pulado.
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/auth/change_password_screen.dart';
import 'package:erp_techsolutions_mobile/features/auth/login_screen.dart';
import 'package:erp_techsolutions_mobile/features/auth/splash_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'captura_helper.dart';

const _size = Size(390, 812);

class _SemSessao extends AuthNotifier {
  @override
  Future<AuthState> build() async =>
      const AuthState(status: AuthStatus.unauthenticated);
}

class _ComEmail extends AuthNotifier {
  @override
  Future<AuthState> build() async => AuthState(
    status: AuthStatus.authenticated,
    session: AuthSession(
      tokens: AuthTokens(accessToken: 'tok', expiresAt: DateTime(2099)),
      user: const AuthUser(
        sub: 'u1',
        email: 'tecnico@exemplo.com',
        tenantId: 'tenant-demo',
        tenantRole: 'field_technician',
        tenantRoles: ['field_technician'],
        permissions: [],
        scope: 'tenant',
      ),
    ),
  );
}

class _OnlineNetwork extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.online;
}

Widget _loginApp(ThemeData theme) => ProviderScope(
  overrides: [
    authStateProvider.overrideWith(_SemSessao.new),
    networkStatusProvider.overrideWith(_OnlineNetwork.new),
  ],
  child: RepaintBoundary(
    key: capturaKey,
    child: MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: _comFonte(theme),
      themeAnimationDuration: Duration.zero,
      home: const LoginScreen(),
    ),
  ),
);

Widget _changeApp(ThemeData theme) => ProviderScope(
  overrides: [
    authStateProvider.overrideWith(_ComEmail.new),
    networkStatusProvider.overrideWith(_OnlineNetwork.new),
  ],
  child: RepaintBoundary(
    key: capturaKey,
    child: MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: _comFonte(theme),
      themeAnimationDuration: Duration.zero,
      home: const ChangePasswordScreen(),
    ),
  ),
);

Widget _splashApp(ThemeData theme) {
  final router = GoRouter(
    initialLocation: '/splash',
    routes: [
      GoRoute(path: '/splash', builder: (_, _) => const SplashScreen()),
      GoRoute(
        path: '/',
        builder: (_, _) => const Scaffold(body: SizedBox()),
      ),
    ],
  );
  return RepaintBoundary(
    key: capturaKey,
    child: MaterialApp.router(
      debugShowCheckedModeBanner: false,
      theme: _comFonte(theme),
      themeAnimationDuration: Duration.zero,
      routerConfig: router,
    ),
  );
}

/// Deixa a imagem de marca (asset) decodificar antes da captura.
Future<void> _assentaImagem(WidgetTester t) async {
  await t.runAsync(
    () => Future<void>.delayed(const Duration(milliseconds: 250)),
  );
  await t.pump();
}

/// Aplaca a Roboto do repositório nos botões, como o bapp_perda_de_campo faz:
/// sem isso o texto dos botões sai em retângulos na captura (o tema real do app
/// não crava `fontFamily` na hora do botão).
ThemeData _comFonte(ThemeData base) {
  ButtonStyle fonte(ButtonStyle? s) => (s ?? const ButtonStyle()).copyWith(
    textStyle: WidgetStatePropertyAll(
      (s?.textStyle?.resolve(const {}) ?? const TextStyle()).copyWith(
        fontFamily: 'Roboto',
      ),
    ),
  );
  return base.copyWith(
    filledButtonTheme: FilledButtonThemeData(
      style: fonte(base.filledButtonTheme.style),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: fonte(base.outlinedButtonTheme.style),
    ),
    textButtonTheme: TextButtonThemeData(
      style: fonte(base.textButtonTheme.style),
    ),
    elevatedButtonTheme: ElevatedButtonThemeData(
      style: fonte(base.elevatedButtonTheme.style),
    ),
    chipTheme: base.chipTheme.copyWith(
      labelStyle: base.chipTheme.labelStyle?.copyWith(fontFamily: 'Roboto'),
    ),
  );
}

void main() {
  final skip = capturasDir == null
      ? 'sem ERP_CAPTURAS_DIR: captura só sob pedido, fora do repositório'
      : null;

  setUpAll(() async {
    if (skip != null) return;
    await loadRoboto();
    await loadMaterialIcons();
  });

  for (final tema in AppThemeMode.values) {
    testWidgets('splash-${tema.name}-390', skip: skip != null, (t) async {
      fixarTela(t, _size);
      await t.pumpWidget(_splashApp(temaDe(tema)));
      await _assentaImagem(t);
      await capturar(t, 'splash-${tema.name}-390');
      // Dispara o timer de 2,2 s da abertura para o teste encerrar sem timer pendente.
      await t.pump(const Duration(seconds: 3));
      await t.pump();
    });

    testWidgets('login-${tema.name}-390', skip: skip != null, (t) async {
      fixarTela(t, _size);
      await t.pumpWidget(_loginApp(temaDe(tema)));
      await _assentaImagem(t);
      await capturar(t, 'login-${tema.name}-390');
    });

    testWidgets('troca-senha-${tema.name}-390', skip: skip != null, (t) async {
      fixarTela(t, _size);
      await t.pumpWidget(_changeApp(temaDe(tema)));
      await _assentaImagem(t);
      await capturar(t, 'troca-senha-${tema.name}-390');
    });
  }
}
