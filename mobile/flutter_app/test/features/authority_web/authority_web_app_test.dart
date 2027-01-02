import 'dart:async';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/authority_web/authority_web_app.dart';
import 'package:erp_techsolutions_mobile/authority_web/authority_web_login_screen.dart';
import 'package:erp_techsolutions_mobile/authority_web/authority_web_notice.dart';
import 'package:erp_techsolutions_mobile/authority_web/authority_web_router.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_codec.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_repository.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_componentes.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'authority_web_envio_test.dart' show AuthorityWebTestTab;

const allCapabilities = ['request_removal', 'my_requests', 'profile'];

/// Uma aba do navegador com o app de verdade e o servidor de mentira.
class AuthorityWebPage {
  AuthorityWebPage(
    this.tester, {
    NetworkStatus network = NetworkStatus.online,
    this.capabilities = allCapabilities,
  }) : tab = AuthorityWebTestTab(initial: network) {
    final base = tab.respond;
    tab.respond = (request) async {
      if (answer case final answer?) {
        final data = await answer(request);
        if (data != null) return data;
      }
      final data = await base(request);
      return request.path.endsWith('/bootstrap')
          ? {
              ...data,
              'authorityName': 'Órgão de Teste',
              'capabilities': capabilities,
            }
          : data;
    };
  }

  final WidgetTester tester;
  final AuthorityWebTestTab tab;
  final List<String> capabilities;

  /// Troca a resposta de um pedido; nulo segue a padrão.
  Future<Map<String, Object?>?> Function(RequestOptions request)? answer;

  GoRouter get router => tab.container.read(authorityWebRouterProvider);
  String get path => router.state.uri.path;

  Future<void> open({Size size = const Size(390, 812), Key? boundary}) async {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: tab.container,
        child: RepaintBoundary(key: boundary, child: const AuthorityWebApp()),
      ),
    );
    await settle();
  }

  Future<void> settle() async {
    for (var i = 0; i < 12; i++) {
      await tester.pump(const Duration(milliseconds: 20));
    }
  }

  /// O endereço digitado, ou o "voltar" do navegador.
  Future<void> address(String path) async {
    await router.routeInformationProvider.didPushRouteInformation(
      RouteInformation(uri: Uri.parse(path)),
    );
    await settle();
  }

  Future<void> enter() async {
    await tester.enterText(find.byKey(const Key('entrar-usuario')), 'agente');
    expect(find.byTooltip('Mostrar senha'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('entrar-senha')), 'segredo');
    await tester.tap(find.byKey(const Key('entrar-botao')));
    await settle();
  }

  /// Fecha a aba (e os relógios dela).
  Future<void> close() async {
    await tester.pumpWidget(const SizedBox());
    tab.container.dispose();
    await tester.pump();
  }
}

DioException refusal(RequestOptions request, int status) => DioException(
  requestOptions: request,
  response: Response(requestOptions: request, statusCode: status),
);

const _fieldPaths = [
  '/',
  '/home',
  '/login',
  '/work-orders',
  '/profile',
  '/sync',
  '/authority/release',
];

void main() {
  testWidgets('botões da autoridade web têm um único nome acessível', (
    tester,
  ) async {
    final page = AuthorityWebPage(tester);
    await page.open();

    final login = find.byKey(const Key('entrar-botao'));
    expect(
      tester.getSemantics(login),
      isSemantics(label: 'Entrar', isButton: true, hasTapAction: true),
    );

    page.tab.network.emit(NetworkStatus.offline);
    await page.settle();
    expect(
      tester.getSemantics(login),
      isSemantics(label: 'Entrar', isButton: true, isEnabled: false),
    );
    page.tab.network.emit(NetworkStatus.online);
    await page.settle();

    await page.enter();
    await page.address('/authority/profile');
    final logout = find.widgetWithText(PsSecondaryButton, 'Sair');
    expect(
      tester.getSemantics(logout),
      isSemantics(label: 'Sair', isButton: true, hasTapAction: true),
    );
    await page.close();
  });

  testWidgets(
    'só as telas da autoridade existem, e sem sessão tudo leva a entrar',
    (tester) async {
      final page = AuthorityWebPage(tester);
      await page.open();
      expect(page.path, '/entrar');
      const screens = {
        '/authority': 'Início',
        '/authority/request-removal': 'Pedir remoção',
        '/authority/my-requests': 'Meus pedidos',
        '/authority/profile': 'Perfil',
      };
      for (final path in [..._fieldPaths, ...screens.keys]) {
        await page.address(path);
        expect(page.path, '/entrar', reason: path);
        expect(find.byType(AuthorityWebLoginScreen), findsOneWidget);
      }

      await page.enter();
      expect(page.path, '/authority');
      expect(find.text('Órgão de Teste'), findsOneWidget);
      for (final path in [..._fieldPaths, '/entrar']) {
        await page.address(path);
        expect(page.path, '/authority', reason: path);
      }
      for (final MapEntry(key: path, value: title) in screens.entries) {
        await page.address(path);
        expect(page.path, path);
        expect(
          find.descendant(of: find.byType(AppBar), matching: find.text(title)),
          findsOneWidget,
        );
      }

      // Sair, e o "voltar" do navegador.
      await tester.tap(find.text('Sair'));
      await page.settle();
      expect(page.path, '/entrar');
      expect(find.byKey(const Key('entrar-aviso')), findsNothing);
      for (final path in screens.keys) {
        await page.address(path);
        expect(page.path, '/entrar', reason: path);
      }
      expect(find.text('Órgão de Teste'), findsNothing);
      await page.close();

      final fresh = AuthorityWebPage(tester);
      await fresh.open();
      expect(fresh.path, '/entrar');
      expect(fresh.tab.calls, isEmpty);
      await fresh.close();
    },
  );

  const doors = {
    'request_removal': ('/authority/request-removal', 'Pedir remoção'),
    'my_requests': ('/authority/my-requests', 'Meus pedidos'),
    'profile': ('/authority/profile', 'Perfil'),
  };
  for (final MapEntry(key: missing, value: (path, label)) in doors.entries) {
    testWidgets('sem $missing somem as entradas e o endereço avisa', (
      tester,
    ) async {
      final page = AuthorityWebPage(
        tester,
        capabilities: [...allCapabilities]..remove(missing),
      );
      await page.open();
      await page.enter();
      expect(page.path, '/authority');
      expect(find.text(label), findsNothing);
      expect(find.text('Acesso não permitido'), findsNothing);
      await page.address(path);
      expect(page.path, path);
      expect(find.text('Acesso não permitido'), findsOneWidget);
      expect(find.byType(TextField), findsNothing);
      if (missing == 'my_requests') expect(page.tab.gets, isEmpty);
      if (missing == 'profile') {
        await tester.tap(find.text('Sair'));
        await page.settle();
        expect(page.path, '/entrar');
      }
      await page.close();
    });
  }

  testWidgets('acesso recusado no meio limpa a aba e diz por quê', (
    tester,
  ) async {
    final page = AuthorityWebPage(tester);
    await page.open();
    await page.enter();
    await page.tab.container
        .read(themeModeProvider.notifier)
        .setMode(AppThemeMode.dark);
    await page.address('/authority/request-removal');
    await tester.enterText(find.byKey(const Key('authority-plate')), 'XYZ9A87');
    page.answer = (request) async =>
        request.path == kAuthorityRemovalsPath && request.method == 'POST'
        ? throw refusal(request, 401)
        : null;
    await tester.tap(find.byType(PsPrimaryButton));
    await page.settle();

    expect(page.path, '/entrar');
    expect(find.text(kAuthorityWebAccessEnded), findsOneWidget);
    expect(page.tab.state.items, isEmpty);
    expect(
      themeModeOf(page.tab.container.read(themeModeProvider)),
      AppThemeMode.light,
    );
    await page.enter();
    await page.address('/authority/request-removal');
    expect(find.text('XYZ9A87'), findsNothing);
    await page.close();
  });

  testWidgets('Meus pedidos mostra carregamento, erro recuperável e vazio', (
    tester,
  ) async {
    final page = AuthorityWebPage(tester);
    final loading = Completer<void>();
    var reads = 0;
    page.answer = (request) async {
      if (request.path != kAuthorityRemovalsPath || request.method != 'GET') {
        return null;
      }
      if (++reads == 1) {
        await loading.future;
        throw refusal(request, 500);
      }
      return {'items': []};
    };
    await page.open();
    await page.enter();
    await page.address('/authority/my-requests');
    expect(find.byType(PsSkeleton), findsOneWidget);
    loading.complete();
    await page.settle();
    expect(
      find.text('Não foi possível atualizar os seus pedidos'),
      findsOneWidget,
    );
    expect(find.text('Nenhum pedido'), findsNothing);
    await tester.tap(find.text('Tentar de novo'));
    await page.settle();
    expect(reads, 2);
    expect(find.text('Nenhum pedido'), findsOneWidget);
    await page.close();
  });

  testWidgets('entrar: vazio, conferindo, recusado e sem conexão', (
    tester,
  ) async {
    final page = AuthorityWebPage(tester);
    await page.open();
    for (final field in tester.widgetList<TextField>(find.byType(TextField))) {
      expect(field.autofillHints, isNull);
    }
    await tester.tap(find.byKey(const Key('entrar-botao')));
    await page.settle();
    expect(find.text('Informe o usuário e a senha.'), findsOneWidget);
    expect(page.tab.calls, isEmpty);

    page.answer = (request) async {
      if (!request.path.endsWith('/auth/login')) return null;
      await Future<void>.delayed(const Duration(seconds: 2));
      throw refusal(request, 401);
    };
    await page.enter();
    expect(find.text('Conferindo o acesso'), findsOneWidget);
    await tester.pump(const Duration(seconds: 2));
    await page.settle();
    expect(find.text('Conferindo o acesso'), findsNothing);
    expect(find.text(kAuthorityLoginRefusedMessage), findsOneWidget);
    expect(
      find.text('Guincheiros entram pelo aplicativo no celular.'),
      findsOneWidget,
    );
    expect(page.path, '/entrar');

    page.tab.network.emit(NetworkStatus.offline);
    await page.settle();
    expect(find.text(kAuthorityWebOffline), findsOneWidget);
    final calls = page.tab.calls.length;
    final enter = find.byKey(const Key('entrar-botao'));
    await tester.ensureVisible(enter);
    await tester.pump();
    await tester.tap(enter);
    await tester.showKeyboard(find.byKey(const Key('entrar-senha')));
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await page.settle();
    expect(page.tab.calls, hasLength(calls));
    await page.close();
  });

  test('nenhuma recusa ao entrar traz termo técnico', () {
    const errors = <Object>[
      ApiNetworkError(),
      ApiTimeoutError(),
      ApiSessionExpiredError(),
      ApiForbiddenError(),
      ApiUnauthorizedError(),
      ApiServerError(statusCode: 400),
      ApiServerError(statusCode: 429),
      ApiServerError(statusCode: 500),
      ApiIntegrationUnavailableError(),
      FormatException('principal_kind'),
    ];
    for (final error in errors) {
      expect(
        authorityWebLoginMessage(error),
        isNot(matches(RegExp('servidor|desafio|sess|integra|aparelho|_'))),
      );
    }
  });
}
