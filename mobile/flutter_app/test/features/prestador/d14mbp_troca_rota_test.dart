// d14mbp-2812 — prova da troca de rota (MB-4d/e) e do host de materiais.
// O fluxo antigo vivia em PrestadorServiceScreen (/service) e
// TechnicianStockScreen (/work-orders/:id/technician-stock). As telas aprovadas
// do campo assumiram essas rotas, e a rota nova /materiais abre a lista de
// materiais usados (MB-4d). Aqui o GoRouter do app aponta para as telas NOVAS,
// e a remoção de material continua enfileirando a MESMA ação de sempre
// (materialAdd descartada com o mesmo id e conteúdo).
import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_stalled_resolver.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/materiais_usados_tela.dart';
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

const _tenant = 'tenant-d14rot';
const _wo = 'wo-d14rot';

const _session = BootstrapSession(
  activeTenant: TenantContext(tenantId: _tenant, displayName: 'Tenant D14'),
  enabledModules: [],
  permissions: PermissionSet({'work_orders:read'}),
);

const _catalog = [
  TechnicianStockItem(
    sku: 'ELE-0031',
    name: 'Fusivel 20A',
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
  actionFactory: SyncActionFactory(),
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

void main() {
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
        expect(find.text('Fusivel 20A'), findsOneWidget);
        expect((await actionStore.load()).single, before);

        await t.tap(find.text('Remover'));
        await t.pumpAndSettle();
        expect(find.text('Remover Fusivel 20A?'), findsOneWidget);

        await t.tap(
          find.descendant(
            of: find.byType(RemoverMaterialFolha),
            matching: find.text('Remover'),
          ),
        );
        await t.pumpAndSettle();

        expect(find.text('Fusivel 20A'), findsNothing);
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
