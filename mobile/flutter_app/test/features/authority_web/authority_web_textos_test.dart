import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_notifier.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_store.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_removal_store.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_repository.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_session_storage.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_removal.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_home_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_profile_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_request_removal_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_requests_list.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/erp_components.dart'
    show PsFocusRingPainter;
import 'package:erp_techsolutions_mobile/shared/ui/ps_componentes.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'authority_web_app_test.dart' show AuthorityWebPage, refusal;

/// O que a web não pode dizer: fila, guarda no aparelho ou termo técnico.
final _falsePromise = RegExp(
  'sincroniz|funciona sem internet|aparelho|guardad|guardando|vai sozinho|'
  'no app|servidor|fila',
  caseSensitive: false,
);

Set<String> _shown(WidgetTester tester) => {
  for (final text in tester.widgetList<Text>(find.byType(Text))) ?text.data,
  for (final node in tester.widgetList<Semantics>(find.byType(Semantics)))
    ?node.properties.label,
  for (final tip in tester.widgetList<Tooltip>(find.byType(Tooltip)))
    ?tip.message,
};

const _paths = [
  '/authority',
  '/authority/request-removal',
  '/authority/my-requests',
  '/authority/profile',
];

void main() {
  testWidgets('a web não promete fila nem guarda no aparelho', (tester) async {
    final page = AuthorityWebPage(tester);
    // Alta o bastante para a tela inteira existir na árvore.
    await page.open(size: const Size(390, 2400));
    void check(String where) {
      for (final text in _shown(tester)) {
        expect(text, isNot(matches(_falsePromise)), reason: where);
      }
    }

    check('entrar');
    await page.enter();
    for (final status in [NetworkStatus.online, NetworkStatus.offline]) {
      page.tab.network.emit(status);
      await page.settle();
      for (final path in _paths) {
        await page.address(path);
        expect(page.path, path);
        check('$path $status');
      }
    }
    expect(find.textContaining('até sair ou fechar esta aba'), findsOneWidget);
    await page.address('/authority');
    expect(
      find.textContaining('Sem conexão. Última atualização: hoje '),
      findsOneWidget,
    );
    expect(find.text('ABC1D23'), findsOneWidget);
    await page.close();

    // Aberta sem internet, com sessão nenhuma: só a tela de entrar.
    final offline = AuthorityWebPage(tester, network: NetworkStatus.offline);
    await offline.open(size: const Size(390, 2400));
    check('entrar sem internet');
    await offline.close();

    for (final situation in AuthorityRequestSituation.values) {
      expect(
        situation.labelFor(offlineQueue: false),
        isNot(matches(_falsePromise)),
      );
      expect(situation.labelFor(offlineQueue: true), situation.label);
    }
  });

  testWidgets('sem confirmação a web diz isso e mantém o texto', (
    tester,
  ) async {
    final page = AuthorityWebPage(tester);
    await page.open(size: const Size(390, 1600));
    await page.enter();
    await page.address('/authority/request-removal');
    await tester.enterText(find.byKey(const Key('authority-plate')), 'XYZ9A87');
    for (final (status, message) in [
      (500, 'Não houve confirmação do envio.'),
      (429, 'O pedido não foi enviado: muitos pedidos'),
      (400, 'O pedido não foi aceito e nada foi registrado.'),
    ]) {
      page.answer = (request) async =>
          request.path == kAuthorityRemovalsPath && request.method == 'POST'
          ? throw refusal(request, status)
          : null;
      await tester.tap(find.byType(PsPrimaryButton));
      await page.settle();
      expect(find.textContaining(message), findsOneWidget);
      expect(find.text('XYZ9A87'), findsOneWidget);
      expect(find.text('Pedido enviado'), findsNothing);
    }

    // Sem internet o botão espera, e a volta da internet não envia nada.
    final posts = page.tab.posts.length;
    page.answer = null;
    page.tab.network.emit(NetworkStatus.offline);
    await page.settle();
    expect(
      find.textContaining('O pedido só sai com internet.'),
      findsOneWidget,
    );
    await tester.tap(find.byType(PsPrimaryButton));
    page.tab.network.emit(NetworkStatus.online);
    await page.settle();
    expect(page.tab.posts, hasLength(posts));
    expect(find.text('XYZ9A87'), findsOneWidget);

    // Pelo teclado: o foco chega ao botão e Enter envia.
    await tester.tap(find.byKey(const Key('authority-reason')));
    await tester.sendKeyEvent(LogicalKeyboardKey.tab);
    await tester.pump();
    final primary = find.byType(PsPrimaryButton);
    expect(
      find.ancestor(
        of: primary,
        matching: find.byWidgetPredicate(
          (widget) =>
              widget is CustomPaint &&
              widget.foregroundPainter is PsFocusRingPainter,
        ),
      ),
      findsOneWidget,
    );
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await page.settle();
    expect(page.tab.posts, hasLength(posts + 1));
    expect(find.text('Pedido enviado'), findsOneWidget);
    for (final text in _shown(tester)) {
      expect(text, isNot(matches(_falsePromise)));
    }
    await page.close();
  });

  for (final size in const [
    Size(390, 812),
    Size(768, 1024),
    Size(924, 900),
    Size(1440, 900),
  ]) {
    testWidgets('navegação responsiva e texto a 200% em $size', (tester) async {
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      final page = AuthorityWebPage(tester);
      await page.open(size: size);
      await page.enter();
      for (final mode in AppThemeMode.values) {
        await page.tab.container.read(themeModeProvider.notifier).setMode(mode);
        for (final path in _paths) {
          await page.address(path);
          expect(page.path, path);
          final navigation = find.byType(NavigationBar);
          final appBar = find.byType(AppBar);
          if (size.width >= 900) {
            expect(navigation, findsNothing);
            final profile = find.widgetWithText(InkWell, 'Perfil');
            expect(profile, findsOneWidget);
            expect(tester.getRect(profile).right, lessThanOrEqualTo(220));
          } else {
            final nav = tester.getRect(navigation);
            expect(nav.width, size.width);
            expect(nav.bottom, closeTo(size.height, 1));
          }
          expect(MediaQuery.textScalerOf(tester.element(appBar)).scale(10), 20);
          expect(tester.takeException(), isNull, reason: '$mode $path');
        }
      }
      final button = find.widgetWithText(PsSecondaryButton, 'Sair');
      await tester.scrollUntilVisible(button, 120);
      expect(tester.getSize(button).height, greaterThanOrEqualTo(48));
      if (size.width == 768 || size.width == 1440) {
        final rect = tester.getRect(button);
        final bodyLeft = size.width == 1440 ? 220 : 0;
        expect(rect.width, 720);
        expect(rect.center.dx, (bodyLeft + size.width) / 2);
      }
      if (size.width == 1440) {
        await tester.tap(find.widgetWithText(InkWell, 'Início'));
        await page.settle();
        expect(page.path, '/authority');
      }
      await page.close();
    });
  }

  testWidgets('no app os textos não mudam', (tester) async {
    const session = AuthoritySession(
      token: 'token',
      authorityName: 'Órgão de Teste',
      locationNoticeRequired: false,
      credentialKey: 'agente',
      capabilities: {'request_removal', 'my_requests', 'profile'},
    );
    final storage = InMemoryAuthoritySessionStorage();
    await storage.write(session);
    // Largo de propósito: o app segue com a barra de baixo.
    tester.view.physicalSize = const Size(1280, 2400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    Future<Set<String>> show(Widget screen, NetworkStatus status) async {
      final container = ProviderContainer(
        overrides: [
          authoritySessionStorageProvider.overrideWithValue(storage),
          authorityRemovalStoreProvider.overrideWithValue(
            InMemoryAuthorityRemovalStore(),
          ),
          themeModeStoreProvider.overrideWithValue(InMemoryThemeModeStore()),
          currentSyncUserIdProvider.overrideWithValue(null),
          authorityRepositoryProvider.overrideWithValue(_OfflineRepository()),
        ],
      );
      container.read(networkStatusProvider.notifier).setStatus(status);
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: MaterialApp(theme: ErpMobileTheme.light(), home: screen),
        ),
      );
      for (var i = 0; i < 6; i++) {
        await tester.pump(const Duration(milliseconds: 20));
      }
      expect(find.byType(NavigationBar), findsOneWidget);
      final texts = _shown(tester);
      await tester.pumpWidget(const SizedBox());
      container.dispose();
      await tester.pump();
      return texts;
    }

    expect(
      await show(
        const AuthorityHomeScreen(session: session),
        NetworkStatus.offline,
      ),
      containsAll([
        '0 pedidos a sincronizar',
        'Sem conexão. O que está guardado vai quando a internet voltar.',
      ]),
    );
    expect(
      await show(const AuthorityRequestRemovalScreen(), NetworkStatus.offline),
      containsAll([
        'Sem conexão. Pode pedir: o pedido fica no aparelho e vai quando a '
            'internet voltar.',
        'Pedir remoção',
      ]),
    );
    final profile = await show(
      AuthorityProfileScreen(session: session, onLogout: () {}),
      NetworkStatus.online,
    );
    expect(
      profile,
      containsAll([
        'Tema do app',
        'Escolha pessoal: vale só para você, neste aparelho, no app inteiro.',
      ]),
    );
    expect(profile, isNot(contains(contains('outras pessoas'))));
  });
}

class _OfflineRepository extends AuthorityRepository {
  _OfflineRepository() : super(erpDio: Dio(), portalDio: Dio());

  @override
  Future<List<AuthorityRequestItem>> myRequests(
    String token, {
    bool Function()? stillCurrent,
  }) async => throw const AuthoritySendError(AuthoritySendFailure.transient);
}
