// B-APP-TELA-AVISOS — capturas da tela de notificações nos 3 temas, para a
// conferência visual. Não é golden: grava PNG fora do repositório, na pasta de
// `ERP_CAPTURAS_DIR`; sem a variável, o teste é pulado.
import 'dart:async';

import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/notifications/data/notices_repository.dart';
import 'package:erp_techsolutions_mobile/features/notifications/domain/app_notice.dart';
import 'package:erp_techsolutions_mobile/features/notifications/state/notices_controller.dart';
import 'package:erp_techsolutions_mobile/features/notifications/ui/notifications_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/home_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'captura_helper.dart';

final _agora = DateTime(2026, 12, 28, 14, 12);
const _scope = NoticesScope(tenantId: 't', userId: 'u');

AppNotice _n(
  String id,
  String type,
  String title,
  String message,
  NoticeSeverity severity,
  Duration ago, {
  bool isRead = false,
}) => AppNotice(
  id: id,
  type: type,
  title: title,
  message: message,
  severity: severity,
  isRead: isRead,
  createdAt: _agora.subtract(ago),
);

final _avisos = [
  _n(
    '1',
    'work_order.unable_to_start',
    'OS-2893 com impedimento',
    'Remoção de veículo · endereço sem acesso para o guincho.',
    NoticeSeverity.warning,
    const Duration(minutes: 5),
  ),
  _n(
    '2',
    'inventory.low_stock',
    'Estoque baixo — Cinta de reboque',
    'Saldo (1 un.) abaixo do mínimo.',
    NoticeSeverity.critical,
    const Duration(minutes: 18),
  ),
  _n(
    '3',
    'checklist_run.completed',
    'Vistoria concluída',
    'A central recebeu a vistoria do atendimento.',
    NoticeSeverity.success,
    const Duration(hours: 1),
  ),
  _n(
    '4',
    'work_order.updated',
    'OS-2892 atualizada',
    'Pane elétrica · agendada para 14:00.',
    NoticeSeverity.info,
    const Duration(hours: 22),
    isRead: true,
  ),
  _n(
    '5',
    'account.password_changed',
    'Senha alterada',
    'Se não foi você, fale com o administrador da sua organização.',
    NoticeSeverity.info,
    const Duration(days: 3),
    isRead: true,
  ),
];

const _sessao = BootstrapSession(
  activeTenant: TenantContext(tenantId: 't', displayName: 'Pátio Sul'),
  enabledModules: [],
  permissions: PermissionSet({'work_orders:read', 'notifications:read'}),
  user: AuthenticatedUser(
    userId: 'u',
    email: 'tecnico@org-exemplo.app',
    tenantRole: 'field_technician',
    tenantRoles: ['field_technician'],
    scope: 'tenant',
  ),
);

/// O botão de texto do tema não nomeia a fonte: no aparelho vale a do
/// sistema; no teste, sem isto, sairiam blocos no lugar das letras.
ThemeData _tema(AppThemeMode modo) {
  final tema = temaDe(modo);
  return tema.copyWith(
    textButtonTheme: TextButtonThemeData(
      style: const ButtonStyle(
        textStyle: WidgetStatePropertyAll(
          TextStyle(fontFamily: 'Roboto', fontWeight: FontWeight.w700),
        ),
      ).merge(tema.textButtonTheme.style),
    ),
  );
}

class _Api implements NoticesApi {
  _Api(this.answer);
  final Future<List<AppNotice>> Function() answer;

  @override
  Future<List<AppNotice>> fetch() => answer();
  @override
  Future<void> markRead(String noticeId) async {}
  @override
  Future<void> markAllRead() async {}
}

class _Cache implements NoticesCache {
  _Cache(this.saved);
  final SavedNotices? saved;

  @override
  Future<SavedNotices?> load(NoticesScope scope) async => saved;
  @override
  Future<void> save(NoticesScope scope, SavedNotices value) async {}
  @override
  Future<void> clear(NoticesScope scope) async {}
}

class _Network extends NetworkStatusNotifier {
  _Network(this.inicial);
  final NetworkStatus inicial;

  @override
  NetworkStatus build() => inicial;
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

  Future<void> tela(
    WidgetTester t,
    AppThemeMode tema,
    String nome, {
    Future<List<AppNotice>> Function()? answer,
    bool offline = false,
    bool canRead = true,
    bool saved = false,
    double largura = 390,
    double escala = 1,
    bool inicio = false,
    Future<void> Function()? depois,
  }) async {
    fixarTela(t, Size(largura, 812));
    t.platformDispatcher.textScaleFactorTestValue = escala;
    addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
    await t.pumpWidget(
      ProviderScope(
        overrides: [
          networkStatusProvider.overrideWith(
            () => _Network(
              offline ? NetworkStatus.offline : NetworkStatus.online,
            ),
          ),
          workOrderLocalStoreProvider.overrideWithValue(
            InMemoryWorkOrderLocalStore(),
          ),
          expenseLocalStoreProvider.overrideWithValue(
            InMemoryExpenseLocalStore(),
          ),
          syncActionStoreProvider.overrideWithValue(
            InMemorySyncActionStore([]),
          ),
          bootstrapSessionProvider.overrideWith((_) async => _sessao),
          noticesClockProvider.overrideWithValue(() => _agora),
          noticesRepositoryProvider.overrideWithValue(
            NoticesRepository(
              scope: _scope,
              cache: _Cache(
                saved
                    ? SavedNotices(
                        notices: _avisos,
                        fetchedAt: _agora.subtract(const Duration(hours: 2)),
                      )
                    : null,
              ),
              api: _Api(answer ?? () async => _avisos),
              canRead: canRead,
              canUpdate: true,
            ),
          ),
        ],
        child: RepaintBoundary(
          key: capturaKey,
          child: MaterialApp.router(
            debugShowCheckedModeBanner: false,
            theme: _tema(tema),
            themeAnimationDuration: Duration.zero,
            routerConfig: GoRouter(
              routes: [
                GoRoute(
                  path: '/',
                  builder: (_, _) => inicio
                      ? HomeScreen(
                          session: _sessao,
                          modoDev: false,
                          clock: () => _agora,
                        )
                      : const NotificationsScreen(),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    for (var i = 0; i < 5; i++) {
      await t.pump(const Duration(milliseconds: 50));
    }
    await depois?.call();
    await capturar(t, 'cltelaavisos-2712-$nome-${tema.name}', pixelRatio: 1);
  }

  for (final tema in AppThemeMode.values) {
    testWidgets('avisos letra grande ${tema.name}', skip: skip != null, (
      t,
    ) async {
      await tela(t, tema, 'letra-150', escala: 1.5);
    });
    testWidgets('avisos ${tema.name}', skip: skip != null, (t) async {
      await tela(t, tema, 'lista');
    });
    testWidgets('sino do Início ${tema.name}', skip: skip != null, (t) async {
      await tela(t, tema, 'inicio', inicio: true);
    });
    testWidgets('sem internet ${tema.name}', skip: skip != null, (t) async {
      await tela(t, tema, 'offline', offline: true, saved: true);
    });
    testWidgets('erro ${tema.name}', skip: skip != null, (t) async {
      await tela(
        t,
        tema,
        'erro',
        answer: () async => throw const ApiNetworkError(),
      );
    });
    testWidgets('sem acesso ${tema.name}', skip: skip != null, (t) async {
      await tela(t, tema, 'sem-acesso', canRead: false);
    });
  }

  const claro = AppThemeMode.light;
  testWidgets('vazio', skip: skip != null, (t) async {
    await tela(t, claro, 'vazio', answer: () async => const []);
  });
  testWidgets('carregando', skip: skip != null, (t) async {
    await tela(
      t,
      claro,
      'carregando',
      answer: () => Completer<List<AppNotice>>().future,
    );
  });
  testWidgets('desatualizado, 360 de largura', skip: skip != null, (t) async {
    await tela(
      t,
      claro,
      'desatualizado-360',
      saved: true,
      largura: 360,
      answer: () async => throw const ApiNetworkError(),
    );
  });
  testWidgets('detalhe', skip: skip != null, (t) async {
    await tela(
      t,
      claro,
      'detalhe',
      depois: () async {
        await t.tap(find.text('Estoque baixo — Cinta de reboque'));
        for (var i = 0; i < 10; i++) {
          await t.pump(const Duration(milliseconds: 50));
        }
      },
    );
  });
}
