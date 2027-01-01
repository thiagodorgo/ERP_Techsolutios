// appvis2-2412 — a Lista (tarefa 2) e o caminho de etapas da OS aberta
// (tarefa 3). Testes NOVOS dos comportamentos visuais acrescentados, que os
// testes de hoje ainda não cobriam:
//   - a contagem dentro de cada chip de situação (tLista `.filtros`);
//   - a OS da vez destacada (tLista `.os.ja`);
//   - o painel "Mais filtros" com prioridade e tipo (tLista `.fol`);
//   - o relógio de 15 min da lista (mesmo padrão das outras telas);
//   - a tira de etapas do detalhe (tDetalhe `.eta`, `buildWorkOrderSteps`).
// Cada peça nova renderiza nos três temas e aguenta letra do aparelho a 200%;
// os alvos de toque respeitam 48 pt.
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/detalhe_os_view.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_list_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_cores.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_letra.dart';
import 'package:flutter/rendering.dart';
import '../../support/mobile_access_test_support.dart';
import '../../capturas/captura_helper.dart'
    show
        loadRoboto,
        loadMaterialIcons,
        capturaKey,
        capturasDir,
        fixarTela,
        capturar;
import 'package:erp_techsolutions_mobile/shared/ui/ps_componentes.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

const _tenant = 'tenant-appvis2';

const _session = BootstrapSession(
  activeTenant: TenantContext(tenantId: _tenant, displayName: 'Tenant appvis2'),
  enabledModules: [],
  permissions: PermissionSet({'work_orders:read', 'work_orders:create'}),
);

WorkOrder _wo(
  String id, {
  WorkOrderStatus status = WorkOrderStatus.scheduled,
  WorkOrderPriority priority = WorkOrderPriority.normal,
  WorkOrderServiceType? serviceType,
  DateTime? scheduledAt,
}) => WorkOrder(
  localId: id,
  tenantId: _tenant,
  code: 'OS-$id',
  title: 'Chamado $id',
  customerName: 'Cliente $id',
  serviceAddress: 'Rua Teste $id',
  status: status,
  priority: priority,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2026, 7, 1),
  serviceType: serviceType,
  scheduledAt: scheduledAt,
);

/// Um repositório que conta as passadas `refresh()` (para o relógio de 15 min).
class _CountingRepo extends WorkOrderRepository {
  _CountingRepo({
    required super.session,
    required super.syncQueue,
    required super.actionFactory,
    required super.localStore,
    super.seedWorkOrders,
  });

  int refreshes = 0;

  @override
  Future<WorkOrderPullOutcome> refresh() async {
    refreshes += 1;
    return WorkOrderPullOutcome.success;
  }
}

Widget _wrap(
  List<WorkOrder> seed, {
  WorkOrderRepository? repo,
  ThemeData? theme,
  double textScale = 1.0,
}) {
  final store = InMemoryWorkOrderLocalStore(seed);
  final router = GoRouter(
    initialLocation: '/work-orders',
    routes: [
      GoRoute(
        path: '/work-orders',
        builder: (_, _) => const WorkOrderListScreen(),
      ),
      GoRoute(
        path: '/work-orders/new',
        builder: (_, _) => const Scaffold(body: Text('Nova OS')),
      ),
      GoRoute(
        path: '/work-orders/:id',
        builder: (_, _) => const Scaffold(body: Text('Detalhe')),
      ),
    ],
  );
  return ProviderScope(
    overrides: [
      towMobileScreenOverride,
      bootstrapSessionProvider.overrideWith((_) async => _session),
      workOrderLocalStoreProvider.overrideWithValue(store),
      expenseLocalStoreProvider.overrideWithValue(InMemoryExpenseLocalStore()),
      syncActionStoreProvider.overrideWithValue(InMemorySyncActionStore([])),
      workOrderRepositoryProvider.overrideWithValue(
        repo ??
            WorkOrderRepository(
              session: _session,
              syncQueue: InMemorySyncQueueRepository(),
              actionFactory: SyncActionFactory(),
              localStore: store,
              seedWorkOrders: seed,
            ),
      ),
    ],
    child: MaterialApp.router(
      theme: theme,
      builder: textScale == 1.0
          ? null
          : (context, child) => MediaQuery(
              data: MediaQuery.of(
                context,
              ).copyWith(textScaler: TextScaler.linear(textScale)),
              child: child!,
            ),
      routerConfig: router,
    ),
  );
}

/// A tira de etapas sozinha, para o teste de componente.
Widget _etapas(WorkOrder wo, {ThemeData? theme, double textScale = 1.0}) {
  final props = DetalheOsViewProps(
    wo: wo,
    now: DateTime(2026, 11, 17, 10),
    onBack: () {},

    acao: DetalheOsAcao.iniciar,
    historico: const [],
    localizacao: const SizedBox.shrink(),
  );
  return MaterialApp(
    debugShowCheckedModeBanner: false,
    theme: theme,
    builder: textScale == 1.0
        ? null
        : (context, child) => MediaQuery(
            data: MediaQuery.of(
              context,
            ).copyWith(textScaler: TextScaler.linear(textScale)),
            child: child!,
          ),
    home: Scaffold(body: DetalheOsEtapas(props: props)),
  );
}

/// Os botões do tema não nomeiam fonte; no teste isso vira a fonte de blocos.
/// Só a captura usa isto.
ThemeData _comFonteNosBotoes(ThemeData t) {
  ButtonStyle com(ButtonStyle? s) {
    final base = s?.textStyle?.resolve(<WidgetState>{}) ?? const TextStyle();
    return (s ?? const ButtonStyle()).copyWith(
      textStyle: WidgetStatePropertyAll(base.copyWith(fontFamily: 'Roboto')),
    );
  }

  return t.copyWith(
    filledButtonTheme: FilledButtonThemeData(
      style: com(t.filledButtonTheme.style),
    ),
    elevatedButtonTheme: ElevatedButtonThemeData(
      style: com(t.elevatedButtonTheme.style),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: com(t.outlinedButtonTheme.style),
    ),
  );
}

void main() {
  group('Capturas das telas de OS', () {
    final skip = capturasDir == null;
    setUpAll(() async {
      if (skip) return;
      await loadRoboto();
      await loadMaterialIcons();
    });
    final temas = <String, ThemeData>{
      'claro': ErpMobileTheme.light(),
      'escuro': ErpMobileTheme.dark(),
      'alto-contraste': ErpMobileTheme.highContrast(),
    };
    for (final tema in temas.entries.map(
      (e) => MapEntry(e.key, _comFonteNosBotoes(e.value)),
    )) {
      testWidgets('lista ${tema.key}', skip: skip, (t) async {
        fixarTela(t, const Size(390, 812));
        await t.pumpWidget(
          RepaintBoundary(
            key: capturaKey,
            child: _wrap(
              [
                _wo(
                  '1042',
                  status: WorkOrderStatus.enRoute,
                  serviceType: WorkOrderServiceType.tow,
                  scheduledAt: DateTime(2026, 12, 25, 10),
                ),
                _wo('1043', serviceType: WorkOrderServiceType.provider),
              ],
              theme: tema.value,
              textScale: 1.5,
            ),
          ),
        );
        await t.pumpAndSettle();
        await capturar(t, 'lista-${tema.key}-390-150', pixelRatio: 1);
      });
      testWidgets('detalhe ${tema.key}', skip: skip, (t) async {
        fixarTela(t, const Size(390, 812));
        final props = DetalheOsViewProps(
          wo: _wo(
            '1042',
            status: WorkOrderStatus.dispatched,
            serviceType: WorkOrderServiceType.tow,
          ),
          now: DateTime(2026, 12, 25, 10),
          onBack: () {},

          acao: DetalheOsAcao.iniciar,
          onAcao: () {},
          historico: const [],
          localizacao: const SizedBox.shrink(),
        );
        final router = GoRouter(
          initialLocation: '/work-orders/1042',
          routes: [
            GoRoute(
              path: '/work-orders/:id',
              builder: (_, _) => DetalheOsView(props: props),
            ),
          ],
        );
        await t.pumpWidget(
          RepaintBoundary(
            key: capturaKey,
            child: ProviderScope(
              overrides: [
                towMobileScreenOverride,
                bootstrapSessionProvider.overrideWith((_) async => _session),
              ],
              child: MaterialApp.router(
                debugShowCheckedModeBanner: false,
                theme: tema.value,
                builder: (context, child) => MediaQuery(
                  data: MediaQuery.of(
                    context,
                  ).copyWith(textScaler: const TextScaler.linear(1.3)),
                  child: child!,
                ),
                routerConfig: router,
              ),
            ),
          ),
        );
        await t.pumpAndSettle();
        await capturar(t, 'detalhe-${tema.key}-390-130', pixelRatio: 1);
      });
    }
  });
  group('Cores B na lista e etapas', () {
    setUpAll(loadRoboto);
    final temas = <String, ThemeData>{
      'claro': ErpMobileTheme.light(),
      'escuro': ErpMobileTheme.dark(),
      'alto contraste': ErpMobileTheme.highContrast(),
    };
    for (final tema in temas.entries) {
      for (final largura in [360.0, 390.0]) {
        testWidgets('Conclusão em uma linha a 130% ${tema.key} $largura', (
          t,
        ) async {
          t.view.physicalSize = Size(largura, 812);
          t.view.devicePixelRatio = 1;
          addTearDown(t.view.reset);
          await t.pumpWidget(
            _etapas(
              _wo(
                'a',
                status: WorkOrderStatus.dispatched,
                serviceType: WorkOrderServiceType.tow,
              ),
              theme: tema.value,
              textScale: 1.3,
            ),
          );
          await t.pumpAndSettle();
          final render = t.renderObject<RenderParagraph>(
            find.text('Conclusão'),
          );
          // A 390 a letra fica nos 130% pedidos; a 360 as seis palavras não
          // cabem lado a lado e a trilha encolhe por igual, no máximo a 120%.
          // A letra da etapa subiu de 13 para 14 px (escala do app): a régua é
          // o tamanho final na tela, contado sobre os 13 px aprovados.
          final escala = render.textScaler.scale(PsLetra.rotulo) / 13;
          expect(escala, greaterThanOrEqualTo(largura >= 390 ? 1.299 : 1.2));
          final painter = TextPainter(
            text: render.text,
            textDirection: TextDirection.ltr,
            textScaler: render.textScaler,
          )..layout(maxWidth: render.size.width);
          expect(painter.computeLineMetrics().length, 1);
          painter.dispose();
        });
      }
      for (final largura in [360.0, 390.0]) {
        for (final servico in [
          WorkOrderServiceType.tow,
          WorkOrderServiceType.provider,
        ]) {
          testWidgets('nenhuma etapa cortada a 130% ${tema.key} $largura '
              '${servico.name}', (t) async {
            t.view.physicalSize = Size(largura, 812);
            t.view.devicePixelRatio = 1;
            addTearDown(t.view.reset);
            await t.pumpWidget(
              _etapas(
                _wo(
                  'a',
                  status: WorkOrderStatus.dispatched,
                  serviceType: servico,
                ),
                theme: tema.value,
                textScale: 1.3,
              ),
            );
            await t.pumpAndSettle();
            final textos = find.descendant(
              of: find.byKey(const Key('detalhe-os-etapas')),
              matching: find.byType(RichText),
            );
            expect(textos, findsWidgets);
            for (final el in textos.evaluate()) {
              final r = el.renderObject! as RenderParagraph;
              final rotulo = r.text.toPlainText();
              expect(
                r.textScaler.scale(PsLetra.rotulo) / 13,
                greaterThanOrEqualTo(1.2),
                reason: 'letra encolhida demais: $rotulo',
              );
              expect(r.didExceedMaxLines, isFalse, reason: rotulo);
              for (final palavra in rotulo.split(' ')) {
                final medida = TextPainter(
                  text: TextSpan(text: palavra, style: r.text.style),
                  textDirection: TextDirection.ltr,
                  textScaler: r.textScaler,
                )..layout();
                expect(
                  medida.width,
                  lessThanOrEqualTo(r.size.width + 0.5),
                  reason: 'palavra partida: $palavra',
                );
                medida.dispose();
              }
            }
          });
        }
        testWidgets('hora do cartão em uma linha a 130% ${tema.key} $largura', (
          t,
        ) async {
          t.view.physicalSize = Size(largura, 812);
          t.view.devicePixelRatio = 1;
          addTearDown(t.view.reset);
          await t.pumpWidget(
            _wrap(
              [
                _wo(
                  'a',
                  status: WorkOrderStatus.enRoute,
                  scheduledAt: DateTime(2026, 12, 25, 10),
                ),
              ],
              theme: tema.value,
              textScale: 1.3,
            ),
          );
          await t.pumpAndSettle();
          final r = t.renderObject<RenderParagraph>(find.text('10:00'));
          final caixas = r.getBoxesForSelection(
            const TextSelection(baseOffset: 0, extentOffset: 5),
          );
          expect(caixas.map((c) => c.top.round()).toSet().length, 1);
        });
      }
      testWidgets('sem amarelo na trilha e texto ativo legível ${tema.key}', (
        t,
      ) async {
        await t.pumpWidget(
          _etapas(
            _wo(
              'a',
              status: WorkOrderStatus.dispatched,
              serviceType: WorkOrderServiceType.tow,
            ),
            theme: tema.value,
          ),
        );
        await t.pumpAndSettle();
        final c = tema.value.extension<PsCores>()!;
        final etapa = find.byKey(const Key('detalhe-os-etapas'));
        final containers = t.widgetList<Container>(
          find.descendant(of: etapa, matching: find.byType(Container)),
        );
        for (final item in containers) {
          final decoracao = item.decoration;
          if (decoracao is BoxDecoration) {
            expect(decoracao.color, isNot(c.acao));
          }
        }
        final tinta = t.widget<Text>(find.text('Início')).style!.color!;
        final a = tinta.computeLuminance();
        final b = c.superficie.computeLuminance();
        final contraste = a > b ? (a + .05) / (b + .05) : (b + .05) / (a + .05);
        expect(contraste, greaterThanOrEqualTo(4.5));
      });
      testWidgets(
        'amarelo apenas na ação, não nos filtros ou cartão ${tema.key}',
        (t) async {
          await t.pumpWidget(
            _wrap([
              _wo('a', status: WorkOrderStatus.enRoute),
            ], theme: tema.value),
          );
          await t.pumpAndSettle();
          final c = tema.value.extension<PsCores>()!;
          final chip = find
              .ancestor(
                of: find.text('Todas'),
                matching: find.byType(Container),
              )
              .first;
          final destaque = find.byKey(const Key('lista-os-da-vez'));
          for (final alvo in [chip, destaque]) {
            final decoracao =
                t.widget<Container>(alvo).decoration! as BoxDecoration;
            expect(decoracao.color, isNot(c.acao));
          }
          final fab = t.widget<FloatingActionButton>(
            find.byType(FloatingActionButton),
          );
          expect(fab.backgroundColor, c.acao);
        },
      );
    }
  });
  group('Lista — contagem nos filtros de situação', () {
    testWidgets('cada chip traz o rótulo e o número de OS do grupo', (t) async {
      await t.pumpWidget(
        _wrap([
          _wo('a', status: WorkOrderStatus.scheduled),
          _wo('b', status: WorkOrderStatus.scheduled),
          _wo('c', status: WorkOrderStatus.enRoute),
          _wo('d', status: WorkOrderStatus.arrived),
          _wo('e', status: WorkOrderStatus.inService),
          _wo('f', status: WorkOrderStatus.completed),
        ]),
      );
      await t.pumpAndSettle();

      // 6 no total; 2 agendadas; 3 em campo; 1 concluída.
      expect(find.text('Todas'), findsOneWidget);
      expect(find.text('6'), findsOneWidget);
      expect(find.text('Agendadas'), findsOneWidget);
      expect(find.text('2'), findsOneWidget);
      expect(find.text('Em campo'), findsOneWidget);
      expect(find.text('3'), findsOneWidget);
      expect(find.text('Concluídas'), findsOneWidget);
      expect(find.text('1'), findsOneWidget);
    });

    testWidgets('tocar no chip filtra e a contagem continua no total', (
      t,
    ) async {
      await t.pumpWidget(
        _wrap([
          _wo('a', status: WorkOrderStatus.scheduled),
          _wo('b', status: WorkOrderStatus.enRoute),
          _wo('c', status: WorkOrderStatus.completed),
        ]),
      );
      await t.pumpAndSettle();

      await t.tap(find.text('Agendadas'));
      await t.pumpAndSettle();
      expect(find.text('OS-a'), findsOneWidget);
      expect(find.text('OS-b'), findsNothing);
      expect(find.text('OS-c'), findsNothing);
      // As contagens ficam: a seleção do grupo não muda o número de cada
      // grupo (vem do total do repositório).
      expect(find.text('3'), findsOneWidget);
    });
  });

  group('Lista — a OS da vez', () {
    testWidgets('com OS em campo, a mais cedo é a destacada', (t) async {
      await t.pumpWidget(
        _wrap([
          _wo(
            'a',
            status: WorkOrderStatus.enRoute,
            scheduledAt: DateTime(2026, 7, 1, 9),
          ),
          _wo(
            'b',
            status: WorkOrderStatus.arrived,
            scheduledAt: DateTime(2026, 7, 1, 10),
          ),
          _wo(
            'c',
            status: WorkOrderStatus.scheduled,
            scheduledAt: DateTime(2026, 7, 1, 8),
          ),
        ]),
      );
      await t.pumpAndSettle();

      final marca = find.byKey(const Key('lista-os-da-vez'));
      expect(marca, findsOneWidget);
      final cartao = find.ancestor(of: marca, matching: find.byType(PsCard));
      expect(cartao, findsOneWidget);
      expect(
        find.descendant(of: cartao, matching: find.text('OS-a')),
        findsOneWidget,
      );
    });

    testWidgets('sem OS em campo, a próxima agendada é a destacada', (t) async {
      await t.pumpWidget(
        _wrap([
          _wo(
            'a',
            status: WorkOrderStatus.scheduled,
            scheduledAt: DateTime(2026, 7, 1, 9, 30),
          ),
          _wo(
            'b',
            status: WorkOrderStatus.scheduled,
            scheduledAt: DateTime(2026, 7, 1, 9),
          ),
        ]),
      );
      await t.pumpAndSettle();

      final marca = find.byKey(const Key('lista-os-da-vez'));
      final cartao = find.ancestor(of: marca, matching: find.byType(PsCard));
      expect(cartao, findsOneWidget);
      expect(
        find.descendant(of: cartao, matching: find.text('OS-b')),
        findsOneWidget,
      );
    });
  });

  testWidgets('L1-14 dois filtros no ícone e a mesma folha', (t) async {
    await t.pumpWidget(
      _wrap([
        _wo(
          'a',
          priority: WorkOrderPriority.high,
          serviceType: WorkOrderServiceType.tow,
        ),
        _wo('b', serviceType: WorkOrderServiceType.provider),
      ]),
    );
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('lista-mais-filtros')));
    await t.pumpAndSettle();
    final sheet = find.byType(BottomSheet);
    await t.tap(find.descendant(of: sheet, matching: find.text('Alta')));
    await t.tap(find.descendant(of: sheet, matching: find.text('Guincho')));
    await t.tap(find.byKey(const Key('lista-filtros-ver')));
    await t.pumpAndSettle();
    final badge = find.ancestor(
      of: find.byKey(const Key('lista-mais-filtros')),
      matching: find.byType(Badge),
    );
    expect(
      find.descendant(of: badge, matching: find.text('2')),
      findsOneWidget,
    );
    expect(
      t.getSize(find.byKey(const Key('lista-mais-filtros'))),
      const Size(48, 48),
    );
    expect(find.text('OS-a'), findsOneWidget);
    expect(find.text('OS-b'), findsNothing);
    await t.tap(find.byTooltip('Filtros'));
    await t.pumpAndSettle();
    expect(find.byType(BottomSheet), findsOneWidget);
  });
  for (final mixed in [false, true]) {
    testWidgets(
      'L1-15 tipo de serviço só em lista mista $mixed e prioridade só alta',
      (t) async {
        await t.pumpWidget(
          _wrap([
            _wo('a', serviceType: WorkOrderServiceType.tow),
            _wo(
              'b',
              priority: WorkOrderPriority.high,
              serviceType: mixed
                  ? WorkOrderServiceType.provider
                  : WorkOrderServiceType.tow,
            ),
          ]),
        );
        await t.pumpAndSettle();
        expect(find.text('Normal'), findsNothing);
        expect(find.text('Alta'), findsOneWidget);
        expect(find.text('Guincho'), mixed ? findsOneWidget : findsNothing);
      },
    );
  }
  group('Lista — painel Mais filtros (prioridade e tipo)', () {
    testWidgets('filtra por tipo pelo painel', (t) async {
      await t.pumpWidget(
        _wrap([
          _wo('a', serviceType: WorkOrderServiceType.tow),
          _wo('b', serviceType: WorkOrderServiceType.provider),
          _wo('c', serviceType: WorkOrderServiceType.tow),
        ]),
      );
      await t.pumpAndSettle();

      await t.tap(find.byKey(const Key('lista-mais-filtros')));
      await t.pumpAndSettle();

      // O painel lista prioridade e tipo, com "Ver N OS" e "Limpar".
      final folha = find.byType(BottomSheet);
      expect(folha, findsOneWidget);
      expect(
        find.descendant(of: folha, matching: find.text('Prioridade')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: folha, matching: find.text('Tipo')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: folha, matching: find.text('Guincho')),
        findsOneWidget,
      );

      await t.tap(find.descendant(of: folha, matching: find.text('Guincho')));
      await t.pumpAndSettle();
      expect(
        find.descendant(of: folha, matching: find.text('Ver 2 OS')),
        findsOneWidget,
      );

      await t.tap(find.byKey(const Key('lista-filtros-ver')));
      await t.pumpAndSettle();

      expect(find.text('OS-a'), findsOneWidget);
      expect(find.text('OS-c'), findsOneWidget);
      expect(find.text('OS-b'), findsNothing);
    });

    testWidgets('filtra por prioridade e o Limpar zera', (t) async {
      await t.pumpWidget(
        _wrap([
          _wo('a', priority: WorkOrderPriority.high),
          _wo('b', priority: WorkOrderPriority.normal),
        ]),
      );
      await t.pumpAndSettle();

      await t.tap(find.byKey(const Key('lista-mais-filtros')));
      await t.pumpAndSettle();
      final folha = find.byType(BottomSheet);

      await t.tap(find.descendant(of: folha, matching: find.text('Alta')));
      await t.pumpAndSettle();
      await t.tap(find.descendant(of: folha, matching: find.text('Ver 1 OS')));
      await t.pumpAndSettle();
      expect(find.text('OS-a'), findsOneWidget);
      expect(find.text('OS-b'), findsNothing);

      // "Limpar" dentro do painel devolve as duas.
      await t.tap(find.byKey(const Key('lista-mais-filtros')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('lista-filtros-limpar')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('lista-filtros-ver')));
      await t.pumpAndSettle();
      expect(find.text('OS-a'), findsOneWidget);
      expect(find.text('OS-b'), findsOneWidget);
    });
  });

  group('Lista — relógio de 15 min', () {
    testWidgets('a lista chama refresh a cada 15 min', (t) async {
      final store = InMemoryWorkOrderLocalStore([_wo('a')]);
      final repo = _CountingRepo(
        session: _session,
        syncQueue: InMemorySyncQueueRepository(),
        actionFactory: SyncActionFactory(),
        localStore: store,
        seedWorkOrders: [_wo('a')],
      );
      await t.pumpWidget(_wrap([_wo('a')], repo: repo));
      await t.pumpAndSettle();
      expect(repo.refreshes, 0);

      await t.pump(workOrderListAutoRefresh);
      await t.pump();
      expect(repo.refreshes, greaterThanOrEqualTo(1));
    });
  });

  group('Detalhe — a tira de etapas', () {
    testWidgets('guincho desenha as 6 etapas com o passo atual ativo', (
      t,
    ) async {
      await t.pumpWidget(
        _etapas(
          _wo(
            'a',
            status: WorkOrderStatus.dispatched,
            serviceType: WorkOrderServiceType.tow,
          ),
        ),
      );
      await t.pumpAndSettle();

      for (final rotulo in [
        'Início',
        'Rota coleta',
        'Coleta',
        'Rota entrega',
        'Entrega',
        'Conclusão',
      ]) {
        expect(find.text(rotulo), findsOneWidget, reason: rotulo);
      }

      // O passo atual (Início) fica em negrito; os demais, não.
      final inicio = _texto(t, 'Início');
      expect(inicio.style?.fontWeight, FontWeight.w700);
      final rotaColeta = _texto(t, 'Rota coleta');
      expect(rotaColeta.style?.fontWeight, isNot(FontWeight.w700));
    });

    testWidgets('prestador desenha as 4 etapas', (t) async {
      await t.pumpWidget(
        _etapas(
          _wo(
            'a',
            status: WorkOrderStatus.scheduled,
            serviceType: WorkOrderServiceType.provider,
          ),
        ),
      );
      await t.pumpAndSettle();

      for (final rotulo in ['Início', 'Rota', 'Atendimento', 'Conclusão']) {
        expect(find.text(rotulo), findsOneWidget, reason: rotulo);
      }
      expect(find.text('Rota coleta'), findsNothing);
      expect(find.text('Coleta'), findsNothing);
    });
  });

  group('três temas e letra a 200%', () {
    final temas = <String, ThemeData>{
      'claro': ErpMobileTheme.light(),
      'escuro': ErpMobileTheme.dark(),
      'alto contraste': ErpMobileTheme.highContrast(),
    };

    for (final entrada in temas.entries) {
      testWidgets('a lista renderiza no ${entrada.key}', (t) async {
        await t.pumpWidget(
          _wrap([
            _wo(
              'a',
              status: WorkOrderStatus.enRoute,
              serviceType: WorkOrderServiceType.tow,
              scheduledAt: DateTime(2026, 7, 1, 9),
            ),
            _wo('b'),
          ], theme: entrada.value),
        );
        await t.pumpAndSettle();
        expect(t.takeException(), isNull);
        expect(find.text('Ordens de Serviço'), findsOneWidget);
      });

      testWidgets('a tira de etapas renderiza no ${entrada.key}', (t) async {
        await t.pumpWidget(
          _etapas(
            _wo(
              'a',
              status: WorkOrderStatus.dispatched,
              serviceType: WorkOrderServiceType.tow,
            ),
            theme: entrada.value,
          ),
        );
        await t.pumpAndSettle();
        expect(t.takeException(), isNull);
        expect(find.text('Início'), findsOneWidget);
      });
    }

    testWidgets('a lista não estoura com letra do aparelho a 200%', (t) async {
      await t.pumpWidget(
        _wrap([
          _wo(
            'a',
            status: WorkOrderStatus.enRoute,
            serviceType: WorkOrderServiceType.tow,
            scheduledAt: DateTime(2026, 7, 1, 9),
          ),
          _wo('b', serviceType: WorkOrderServiceType.provider),
        ], textScale: 2.0),
      );
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
    });

    testWidgets('a tira de etapas não estoura a 200%', (t) async {
      await t.pumpWidget(
        _etapas(
          _wo(
            'a',
            status: WorkOrderStatus.dispatched,
            serviceType: WorkOrderServiceType.tow,
          ),
          textScale: 2.0,
        ),
      );
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      expect(find.text('Início'), findsOneWidget);
    });

    testWidgets('o chip de filtro respeita o alvo de toque de 48', (t) async {
      await t.pumpWidget(_wrap([_wo('a')]));
      await t.pumpAndSettle();

      final chip = find.ancestor(
        of: find.text('Todas'),
        matching: find.byType(InkWell),
      );
      expect(chip, findsOneWidget);
      expect(t.getSize(chip).height, greaterThanOrEqualTo(48));
    });
  });
}

/// O `Text` com um único rótulo, para ler o estilo.
Text _texto(WidgetTester t, String label) => t.widget<Text>(find.text(label));
