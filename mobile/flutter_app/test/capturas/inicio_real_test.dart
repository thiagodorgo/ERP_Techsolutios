import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/home_screen.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'captura_helper.dart';

const _s = BootstrapSession(
  activeTenant: TenantContext(tenantId: 't1', displayName: 'Pátio Sul'),
  enabledModules: [],
  permissions: PermissionSet({
    'work_orders:read',
    'work_orders:create',
    'work_orders:status',
    'work_orders:update',
    'expense_report:read',
    'expense_report:create',
  }),
);
WorkOrder _wo(
  String id,
  String titulo,
  String end,
  WorkOrderStatus st,
  int h, {
  WorkOrderPriority p = WorkOrderPriority.normal,
  SyncStatus sy = SyncStatus.synced,
}) {
  final n = DateTime.now();
  return WorkOrder(
    localId: id,
    tenantId: 't1',
    code: 'OS-$id',
    title: titulo,
    customerName: 'Cliente de exemplo',
    serviceAddress: end,
    status: st,
    priority: p,
    syncStatus: sy,
    createdAt: n.subtract(const Duration(hours: 3)),
    scheduledAt: DateTime(n.year, n.month, n.day, h, 30),
  );
}

void main() {
  final temas = {
    'claro': ErpMobileTheme.light(),
    'escuro': ErpMobileTheme.dark(),
    'contraste': ErpMobileTheme.highContrast(),
  };
  final cheio = [
    _wo(
      '2891',
      'Remoção de veículo',
      'Rua Augusta, 1200, Consolação',
      WorkOrderStatus.enRoute,
      21,
      p: WorkOrderPriority.high,
    ),
    _wo(
      '2895',
      'Troca de pneu',
      'Av. Paulista, 900, Bela Vista',
      WorkOrderStatus.scheduled,
      22,
      sy: SyncStatus.pending,
    ),
    _wo(
      '2897',
      'Remoção de veículo',
      'Rua Vergueiro, 310, Liberdade',
      WorkOrderStatus.scheduled,
      23,
    ),
  ];
  for (final escala in [1.0, 1.3]) {
    for (final caso in {'cheio': cheio, 'vazio': <WorkOrder>[]}.entries) {
      testWidgets('inicio ${caso.key} escala $escala', (t) async {
        await t.runAsync(() async {
          await loadRoboto();
          await loadMaterialIcons();
        });
        fixarTela(t, const Size(1190, 844));
        await t.pumpWidget(
          Directionality(
            textDirection: TextDirection.ltr,
            child: RepaintBoundary(
              key: capturaKey,
              child: Row(
                children: [
                  for (final tm in temas.entries)
                    SizedBox(
                      width: 390,
                      child: MediaQuery(
                        data: const MediaQueryData(
                          size: Size(390, 844),
                          devicePixelRatio: 2,
                        ),
                        child: ProviderScope(
                          overrides: [
                            if (caso.key == 'vazio')
                              remoteAuthModeProvider.overrideWithValue(true),
                            bootstrapSessionProvider.overrideWith(
                              (_) async => _s,
                            ),
                            workOrderLocalStoreProvider.overrideWithValue(
                              InMemoryWorkOrderLocalStore(caso.value),
                            ),
                            expenseLocalStoreProvider.overrideWithValue(
                              InMemoryExpenseLocalStore(),
                            ),
                            syncActionStoreProvider.overrideWithValue(
                              InMemorySyncActionStore([]),
                            ),
                          ],
                          child: MaterialApp.router(
                            debugShowCheckedModeBanner: false,
                            theme: tm.value,
                            builder: (context, child) => MediaQuery(
                              data: MediaQuery.of(
                                context,
                              ).copyWith(textScaler: TextScaler.linear(escala)),
                              child: child!,
                            ),
                            routerConfig: GoRouter(
                              routes: [
                                GoRoute(
                                  path: '/',
                                  builder: (_, _) => HomeScreen(session: _s),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
        );
        for (var i = 0; i < 12; i++) {
          await t.pump(const Duration(milliseconds: 100));
        }
        expect(
          MediaQuery.textScalerOf(
            t.element(find.byType(HomeScreen).first),
          ).scale(10),
          10 * escala,
        );
        if (caso.key == 'vazio') {
          expect(find.text('Nenhuma OS para você agora'), findsNWidgets(3));
        }
        if (escala == 1.3) {
          final cortados = <String>[];
          for (final element in find.byType(RichText).evaluate()) {
            final render = element.renderObject;
            if (render is RenderParagraph && render.didExceedMaxLines) {
              cortados.add(render.text.toPlainText());
            }
          }
          expect(cortados, isEmpty, reason: 'texto truncado na captura a 130%');
        }
        if (caso.key == 'cheio' && escala == 1.0) {
          final cards = find.byWidgetPredicate(
            (w) => w is MobileOsCard && w.code == 'OS-2895',
          );
          final barras = find.byType(MobileBottomNav);
          expect(cards, findsNWidgets(3));
          for (var i = 0; i < 3; i++) {
            final card = t.getRect(cards.at(i));
            final barra = t.getRect(barras.at(i));
            debugPrint(
              'primeira OS tema ${temas.keys.elementAt(i)}: topo ${card.top}, barra ${barra.top}',
            );
            final titulo = find.descendant(
              of: cards.at(i),
              matching: find.text('Troca de pneu'),
            );
            expect(titulo, findsOneWidget);
            expect(t.getBottomLeft(titulo).dy, lessThan(barra.top));
          }
        }
        await capturar(
          t,
          'inicio-real-${caso.key}${escala == 1.3 ? '-130' : ''}',
        );
      }, skip: capturasDir == null);
    }
  }
  for (final caso in ['vazio', 'sem-internet', 'erro']) {
    testWidgets('inicio $caso 390x812', (t) async {
      await t.runAsync(() async {
        await loadRoboto();
        await loadMaterialIcons();
      });
      fixarTela(t, const Size(390, 812));
      final router = GoRouter(
        routes: [
          GoRoute(
            path: '/',
            builder: (_, _) => caso == 'erro'
                ? const HomeScreen()
                : const HomeScreen(session: _s),
          ),
        ],
      );
      await t.pumpWidget(
        ProviderScope(
          overrides: [
            bootstrapSessionProvider.overrideWith((_) async => _s),
            if (caso == 'erro')
              bootstrapNotifierProvider.overrideWith(_ErroBootstrap.new),
            if (caso == 'sem-internet')
              networkStatusProvider.overrideWith(_Offline.new),
            if (caso == 'vazio') remoteAuthModeProvider.overrideWithValue(true),
            workOrderLocalStoreProvider.overrideWithValue(
              InMemoryWorkOrderLocalStore(caso == 'sem-internet' ? cheio : []),
            ),
            expenseLocalStoreProvider.overrideWithValue(
              InMemoryExpenseLocalStore(),
            ),
            syncActionStoreProvider.overrideWithValue(
              InMemorySyncActionStore(),
            ),
          ],
          child: RepaintBoundary(
            key: capturaKey,
            child: MaterialApp.router(
              theme: ErpMobileTheme.light(),
              routerConfig: router,
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      if (caso == 'vazio') {
        expect(find.text('Nenhuma OS para você agora'), findsOneWidget);
      }
      if (caso == 'sem-internet') {
        expect(
          find.text('Sem internet. Pode continuar: nada se perde.'),
          findsOneWidget,
        );
      }
      if (caso == 'erro') {
        expect(find.text('Erro ao carregar sistema'), findsOneWidget);
        expect(find.text('Tentar novamente'), findsOneWidget);
      }
      await capturar(t, 'inicio-$caso-390');
    }, skip: capturasDir == null);
  }
}

class _Offline extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.offline;
}

class _ErroBootstrap extends BootstrapNotifier {
  @override
  Future<BootstrapSession> build() async => throw const ApiNetworkError();
}
