// d14mbp-2812 — prova da troca de rota (MB-4d/e) e do host de materiais.
// O fluxo antigo vivia em PrestadorServiceScreen (/service) e
// TechnicianStockScreen (/work-orders/:id/technician-stock). As telas aprovadas
// do campo assumiram essas rotas, e a rota nova /materiais abre a lista de
// materiais usados (MB-4d). Aqui o GoRouter do app aponta para as telas NOVAS,
// e a remoção de material continua enfileirando a MESMA ação de sempre
// (materialAdd descartada com o mesmo id e conteúdo).
import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_stalled_resolver.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/materiais_usados_tela.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/atendimento_concluido_tela.dart';
import 'package:erp_techsolutions_mobile/shared/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/features/prestador/data/prestador_local_store.dart';
import 'package:erp_techsolutions_mobile/features/prestador/data/prestador_repository.dart';
import 'package:erp_techsolutions_mobile/features/prestador/domain/prestador_models.dart';
import 'package:erp_techsolutions_mobile/features/prestador/ui/estoque_tecnico_screen.dart';
import 'package:erp_techsolutions_mobile/features/prestador/ui/materiais_usados_screen.dart';
import 'package:erp_techsolutions_mobile/features/prestador/ui/prestador_atendimento_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../support/location_gate_test_support.dart';

const _tenant = gateTenant;
const _wo = 'wo-d14rot';

const _session = BootstrapSession(
  activeTenant: TenantContext(tenantId: _tenant, displayName: 'Tenant D14'),
  enabledModules: [],
  permissions: PermissionSet({'work_orders:read', 'work_orders:status'}),
  user: AuthenticatedUser(
    userId: gateUser,
    email: '',
    tenantRole: 'field_technician',
    tenantRoles: ['field_technician'],
    scope: 'tenant',
  ),
);

const _catalog = [
  TechnicianStockItem(
    sku: 'ELE-0031',
    name: 'Fusível 20A',
    category: 'Protecao',
    available: 24,
    unit: 'un',
  ),
];

WorkOrder _woDe() => WorkOrder(
  localId: _wo,
  serverId: 'srv-$_wo',
  tenantId: _tenant,
  code: 'OS-D14',
  title: 'Troca de disjuntor',
  customerName: 'Cliente D14',
  serviceAddress: 'Rua D14, 1',
  status: WorkOrderStatus.inService,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2026, 11, 14),
  serviceType: WorkOrderServiceType.provider,
);

WorkOrderRepository _woRepo() {
  final wo = _woDe();
  return WorkOrderRepository(
    session: _session,
    syncQueue: InMemorySyncQueueRepository(),
    actionFactory: SyncActionFactory(),
    localStore: InMemoryWorkOrderLocalStore([wo]),
    seedWorkOrders: [wo],
  );
}

PrestadorRepository _repo({
  PrestadorLocalStore? store,
  SyncActionStore? actionStore,
}) => PrestadorRepository(
  session: _session,
  syncQueue: PersistentSyncQueueRepository(
    actionStore ?? InMemorySyncActionStore([]),
  ),
  actionFactory: SyncActionFactory(currentUserId: () => gateUser),
  localStore: store ?? InMemoryPrestadorLocalStore(),
);

Widget _seguro(Widget child, PrestadorRepository repo) => ProviderScope(
  overrides: [
    bootstrapSessionProvider.overrideWith((_) async => _session),
    prestadorRepositoryProvider.overrideWithValue(repo),
    workOrderRepositoryProvider.overrideWithValue(_woRepo()),
  ],
  child: child,
);

Future<ProviderContainer> _montarRoteador(
  WidgetTester t,
  PrestadorRepository repo,
  String path, {
  BootstrapSession session = _session,
  bool offline = false,
}) async {
  final world = GateWorld(accepted: true);
  world.auth.complete(gateAuthState());
  world.bootstrap.complete(session);
  final container = ProviderContainer(
    overrides: [
      ...world.overrides,
      ...locationGateOpenOverrides,
      // As sessões falsas deste teste não trazem a decisão do servidor
      // (mobileAppAllowed/screenAccess). O roteador do app exige a resposta
      // "entra no app" para liberar as telas: abre o portão aqui, como nas
      // sessões reais de campo.
      appEntryKnownProvider.overrideWithValue(true),
      appWebOnlyProvider.overrideWithValue(false),
      mobileScreenAccessProvider.overrideWithValue(
        MobileScreenAccess.fromFields(
          towAllowed: true,
          home: 'mobile.workOrders',
          screens: [
            'mobile.workOrders',
            'mobile.towExecution',
            'mobile.towInspection',
          ],
        ),
      ),
      prestadorRepositoryProvider.overrideWithValue(repo),
      workOrderRepositoryProvider.overrideWithValue(_woRepo()),
    ],
  );
  addTearDown(container.dispose);
  await container.read(authStateProvider.future);
  await container.read(bootstrapSessionProvider.future);
  if (offline) container.read(networkStatusProvider.notifier).setOffline();
  final router = container.read(appRouterProvider);
  router.go(path);
  await t.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child: MaterialApp.router(routerConfig: router),
    ),
  );
  await t.pumpAndSettle();
  return container;
}

Future<void> _preencher(WidgetTester t, String campo, String texto) async {
  final field = find.byKey(Key(campo));
  await t.scrollUntilVisible(
    field,
    120,
    scrollable: find.byType(Scrollable).first,
  );
  await t.enterText(field, texto);
  await t.pumpAndSettle();
}

Future<ProviderContainer> _abrirExecucao(
  WidgetTester t,
  PrestadorRepository repo, {
  bool offline = false,
}) async {
  final container = await _montarRoteador(
    t,
    repo,
    '/work-orders/$_wo/service',
    offline: offline,
  );
  await _preencher(t, 'prestador-diagnostico', 'Diagnóstico válido');
  await t.tap(find.widgetWithText(FilledButton, 'Ir para a execução'));
  await t.pumpAndSettle();
  return container;
}

void main() {
  for (final offline in [false, true]) {
    testWidgets('material pendente permite avançar (offline: $offline)', (
      t,
    ) async {
      final repo = _repo();
      await repo.addSelection(
        workOrderLocalId: _wo,
        selection: {'ELE-0031': 2},
        catalog: _catalog,
      );
      final container = await _abrirExecucao(t, repo, offline: offline);
      await _preencher(t, 'prestador-servico', 'Peça substituída');

      final avancar = find.widgetWithText(FilledButton, 'Revisar e concluir');
      expect(avancar, findsOneWidget);
      expect(find.text('Ver fila de envio'), findsOneWidget);
      await t.tap(avancar);
      await t.pumpAndSettle();
      final assinatura = find.text('Adicionar assinatura do cliente');
      await t.scrollUntilVisible(
        assinatura,
        120,
        scrollable: find.byType(Scrollable).first,
      );
      await t.tap(assinatura);
      await t.pumpAndSettle();
      await t.enterText(find.byKey(const Key('assinatura-nome')), 'Cliente');
      await t.drag(
        find.bySemanticsLabel('Quadro para assinar, vazio'),
        const Offset(120, 20),
      );
      await t.pumpAndSettle();
      expect(
        t
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Confirmar assinatura'),
            )
            .onPressed,
        isNotNull,
      );
      await t.tap(find.text('Confirmar assinatura'));
      await t.pumpAndSettle();
      final concluir = find.widgetWithText(FilledButton, 'Concluir');
      expect(t.widget<FilledButton>(concluir).onPressed, isNotNull);
      await t.tap(concluir);
      await t.pumpAndSettle();
      expect(gateRoute(container), '/work-orders/$_wo/conclusion');
    });
  }

  testWidgets('voltar da execução reabre o diagnóstico da mesma OS', (t) async {
    final container = await _abrirExecucao(t, _repo());
    await t.tap(find.byIcon(Icons.arrow_back));
    await t.pumpAndSettle();
    expect(gateRoute(container), '/work-orders/$_wo/service');
    final diagnostico = find.byKey(const Key('prestador-diagnostico'));
    expect(
      t.widget<TextField>(diagnostico).controller!.text,
      'Diagnóstico válido',
    );
  });
  testWidgets(
    'roteador redireciona materiais para o detalhe sem leitura de OS',
    (t) async {
      const semLeitura = BootstrapSession(
        activeTenant: TenantContext(
          tenantId: _tenant,
          displayName: 'Tenant D14',
        ),
        enabledModules: [],
        permissions: PermissionSet({}),
      );
      final container = await _montarRoteador(
        t,
        _repo(),
        '/work-orders/$_wo/materiais',
        session: semLeitura,
      );
      expect(gateRoute(container), '/work-orders/$_wo');
      expect(find.text('Acesso não permitido'), findsOneWidget);
      expect(find.byType(MateriaisUsadosScreen), findsNothing);
    },
  );

  testWidgets(
    'retenção de materiais segue a ação Diagnóstico e peças do detalhe',
    (t) async {
      const apenasLeitura = BootstrapSession(
        activeTenant: TenantContext(
          tenantId: _tenant,
          displayName: 'Tenant D14',
        ),
        enabledModules: [],
        permissions: PermissionSet({'work_orders:read'}),
      );
      final container = await _montarRoteador(
        t,
        _repo(),
        '/work-orders/$_wo/materiais',
        session: apenasLeitura,
      );
      expect(gateRoute(container), '/work-orders/$_wo');
      expect(find.text('Acesso não permitido'), findsNothing);
      expect(find.byType(MateriaisUsadosScreen), findsNothing);
    },
  );

  testWidgets(
    'conclusão do prestador informa que a assinatura só vale na tela',
    (t) async {
      for (final situacao in [CampoSituacao.offline, CampoSituacao.falha]) {
        await t.pumpWidget(
          MaterialApp(
            home: AtendimentoConcluidoTela(
              tipo: TipoAtendimento.prestador,
              codigoOs: 'OS-D14',
              servico: 'Manutenção',
              cliente: 'Cliente',
              situacao: situacao,
            ),
          ),
        );
        await t.pumpAndSettle();
        expect(
          find.textContaining('A assinatura ainda não é guardada'),
          findsOneWidget,
        );
        expect(find.textContaining('as fotos e a assinatura'), findsNothing);
      }
    },
  );

  testWidgets('Mais ações confirma o consumo sem criar outro lançamento', (
    t,
  ) async {
    final actionStore = InMemorySyncActionStore([]);
    final repo = _repo(actionStore: actionStore);
    await repo.addSelection(
      workOrderLocalId: _wo,
      selection: {'ELE-0031': 2},
      catalog: _catalog,
    );
    final pending = (await actionStore.load()).single;
    final container = await _montarRoteador(
      t,
      repo,
      '/work-orders/$_wo/materiais',
      offline: true,
    );
    expect(find.text('Confirmar consumo'), findsNothing);
    await t.tap(find.text('Mais ações'));
    await t.pumpAndSettle();
    await t.tap(find.text('Confirmar consumo'));
    await t.pumpAndSettle();
    expect(gateRoute(container), '/work-orders/$_wo');
    expect((await actionStore.load()).single, pending);
  });

  group('d14mbp · troca de rota', () {
    testWidgets(
      'as rotas /service, /technician-stock e /materiais abrem as telas novas',
      (t) async {
        final repo = _repo();
        // Navega antes de montar: o splash agenda um Timer (2,2s) e anima sem
        // parar; começando direto na OS nada disso nasce.
        appRouter.go('/work-orders/$_wo/service');
        await t.pumpWidget(
          _seguro(MaterialApp.router(routerConfig: appRouter), repo),
        );
        await t.pumpAndSettle();
        expect(find.byType(PrestadorAtendimentoScreen), findsOneWidget);
        expect(find.byKey(const Key('prestador-diagnostico')), findsOneWidget);

        appRouter.go('/work-orders/$_wo/technician-stock');
        await t.pumpAndSettle();
        expect(find.byType(EstoqueTecnicoScreen), findsOneWidget);

        appRouter.go('/work-orders/$_wo/materiais');
        await t.pumpAndSettle();
        expect(find.byType(MateriaisUsadosScreen), findsOneWidget);
      },
    );
  });

  group('d14mbp · MateriaisUsadosScreen (MB-4d)', () {
    testWidgets(
      'remover pela folha descarta a mesma ação com o mesmo id e conteúdo',
      (t) async {
        final store = InMemoryPrestadorLocalStore();
        final actionStore = InMemorySyncActionStore([]);
        await _repo(store: store, actionStore: actionStore).addSelection(
          workOrderLocalId: _wo,
          selection: {'ELE-0031': 2},
          catalog: _catalog,
        );
        final before = (await actionStore.load()).single;
        final repo = _repo(store: store, actionStore: actionStore);

        await t.pumpWidget(
          _seguro(
            const MaterialApp(home: MateriaisUsadosScreen(workOrderId: _wo)),
            repo,
          ),
        );
        await t.pumpAndSettle();

        // A lista aprovada mostra o lançamento e nenhuma ação nova caiu na
        // fila só de abrir a tela.
        expect(find.text('Fusível 20A'), findsOneWidget);
        expect((await actionStore.load()).single, before);

        await t.tap(find.text('Remover'));
        await t.pumpAndSettle();
        expect(find.text('Remover Fusível 20A?'), findsOneWidget);

        await t.tap(
          find.descendant(
            of: find.byType(RemoverMaterialFolha),
            matching: find.text('Remover'),
          ),
        );
        await t.pumpAndSettle();

        expect(find.text('Fusível 20A'), findsNothing);
        expect(await store.loadMaterials(_wo), isEmpty);
        final discarded = (await actionStore.load()).single;
        expect(discarded.clientActionId, before.clientActionId);
        expect(discarded.type, InventorySyncActionTypes.materialAdd);
        expect(discarded.payload, before.payload);
        expect(discarded.lastErrorCode, syncDiscardedErrorCode);
      },
    );
  });
}
