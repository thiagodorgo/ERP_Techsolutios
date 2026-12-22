import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/registry_options_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/registry_options.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/registry_assignment_section.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

// ---------------------------------------------------------------------------
// CA-10 / F4 — Acesso às viaturas negado (403) não derruba as equipes.
// GRAVE (rev2-1107): com vehiclesDenied, a OS que já tinha viatura mantinha
// _vehicleId, liberava Salvar sem equipe escolhida e reenviava o vehicle_id
// antigo, sobrescrevendo troca feita no servidor.
// ---------------------------------------------------------------------------

const _tenant = 'tenant-t10';
const _operatorId = 'operator-t10';

const _session = BootstrapSession(
  activeTenant: TenantContext(tenantId: _tenant, displayName: 'Tenant T10'),
  enabledModules: [],
  permissions: PermissionSet({'work_orders:read', 'work_orders:assign'}),
  user: AuthenticatedUser(
    userId: _operatorId,
    email: 'op@t10.demo',
    tenantRole: 'field_technician',
    tenantRoles: ['field_technician'],
    scope: 'tenant',
  ),
);

const _teams = [
  TeamOption(id: 'team-1', name: 'Equipe Alpha'),
  TeamOption(id: 'team-2', name: 'Equipe Bravo'),
];

const _deniedOptions = RegistryOptions(
  vehicles: <VehicleOption>[],
  teams: _teams,
  vehiclesDenied: true,
);

/// Viaturas recusadas por permissão (403); equipes carregam normalmente.
final class _VehiclesDeniedApi implements RegistryOptionsApi {
  bool teamsRequested = false;

  @override
  Future<List<VehicleOption>> fetchVehicles() async {
    throw const ApiForbiddenError();
  }

  @override
  Future<List<TeamOption>> fetchTeams() async {
    teamsRequested = true;
    return const [TeamOption(id: 'team-1', name: 'Equipe Alpha')];
  }
}

/// Viaturas falham por REDE (não por permissão); equipes carregam.
final class _NetworkFailVehiclesApi implements RegistryOptionsApi {
  @override
  Future<List<VehicleOption>> fetchVehicles() async {
    throw const ApiNetworkError();
  }

  @override
  Future<List<TeamOption>> fetchTeams() async {
    return const [TeamOption(id: 'team-1', name: 'Equipe Alpha')];
  }
}

WorkOrder _workOrder({String? vehicleId, String? teamId}) => WorkOrder(
  localId: 'wo-t10',
  serverId: 'srv-wo-t10',
  tenantId: _tenant,
  code: 'OS-T10',
  title: 'OS de teste',
  customerName: 'Cliente',
  serviceAddress: 'Rua Teste, 1',
  status: WorkOrderStatus.dispatched,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2026, 12, 22),
  assignedUserId: _operatorId,
  vehicleId: vehicleId,
  teamId: teamId,
);

WorkOrderRepository _repo(
  WorkOrder wo,
  SyncQueueRepository queue,
  WorkOrderLocalStore store,
) {
  return WorkOrderRepository(
    session: _session,
    syncQueue: queue,
    actionFactory: SyncActionFactory(),
    localStore: store,
    seedWorkOrders: [wo],
  );
}

Widget _wrapSection(
  WorkOrder wo,
  WorkOrderRepository repo,
  RegistryOptions options,
) {
  return ProviderScope(
    overrides: [
      workOrderRepositoryProvider.overrideWithValue(repo),
      registryOptionsControllerProvider.overrideWith((ref) => options),
    ],
    child: MaterialApp(
      home: Scaffold(
        body: SingleChildScrollView(
          child: RegistryAssignmentSection(workOrder: wo),
        ),
      ),
    ),
  );
}

/// Payload que o replay offline derivaria da ação enfileirada (produto real).
Map<String, Object?> _encodedPayload(SyncAction action) {
  final request = const WorkOrderSyncCodec().encodeRequest([action]);
  final actions = request['actions'] as List<Object?>;
  final encoded = Map<String, Object?>.from(actions.single as Map);
  return Map<String, Object?>.from(encoded['payload'] as Map);
}

void main() {
  testWidgets('T-10 recusa das viaturas mantém as equipes', (tester) async {
    final api = _VehiclesDeniedApi();

    await tester.pumpWidget(
      ProviderScope(
        overrides: [registryOptionsApiProvider.overrideWithValue(api)],
        child: MaterialApp(
          home: Scaffold(
            body: RegistryAssignmentSection(workOrder: _workOrder()),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(api.teamsRequested, isTrue);
    expect(
      find.text(
        'Você não tem acesso às viaturas. '
        'Peça ao administrador da organização.',
      ),
      findsOneWidget,
    );
    expect(find.byKey(const Key('registry-assignment-team')), findsOneWidget);

    await tester.tap(find.byKey(const Key('registry-assignment-team')));
    await tester.pumpAndSettle();
    expect(find.text('Equipe Alpha'), findsOneWidget);
  });

  testWidgets(
    'T-10a viaturas negadas: Salvar só acende com equipe escolhida ou mudada',
    (tester) async {
      final queue = InMemorySyncQueueRepository();
      final wo = _workOrder(vehicleId: 'veh-antiga');
      final store = InMemoryWorkOrderLocalStore([wo]);
      final repo = _repo(wo, queue, store);
      await repo.load(seedIfEmpty: false);

      await tester.pumpWidget(_wrapSection(wo, repo, _deniedOptions));
      await tester.pumpAndSettle();

      // Sem acesso às viaturas: aviso em português e nenhum seletor de viatura.
      expect(
        find.byKey(const Key('registry-assignment-vehicles-denied')),
        findsOneWidget,
      );
      expect(
        find.byKey(const Key('registry-assignment-vehicle')),
        findsNothing,
      );

      // GRAVE (rev2-1107): a OS já tinha viatura; Salvar NÃO pode acender só
      // por isso — sem equipe escolhida ou mudada, não há o que salvar.
      final saveFinder = find.byKey(const Key('registry-assignment-save'));
      expect(tester.widget<FilledButton>(saveFinder).onPressed, isNull);

      // Escolher uma equipe acende o Salvar.
      await tester.tap(find.byKey(const Key('registry-assignment-team')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Equipe Bravo'));
      await tester.pumpAndSettle();
      expect(tester.widget<FilledButton>(saveFinder).onPressed, isNotNull);

      expect(await queue.pendingForTenant(_tenant), isEmpty);
    },
  );

  testWidgets(
    'T-10b viaturas negadas: salvar a equipe não reenvia vehicle_id',
    (tester) async {
      final queue = InMemorySyncQueueRepository();
      final wo = _workOrder(vehicleId: 'veh-antiga');
      final store = InMemoryWorkOrderLocalStore([wo]);
      final repo = _repo(wo, queue, store);
      await repo.load(seedIfEmpty: false);

      await tester.pumpWidget(_wrapSection(wo, repo, _deniedOptions));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('registry-assignment-team')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Equipe Bravo'));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('registry-assignment-save')));
      await tester.pumpAndSettle();

      // A ação na fila offline salva SÓ a equipe: vehicle_id ausente (nem
      // null), para não sobrescrever troca de viatura feita no servidor.
      final actions = await queue.pendingForTenant(_tenant);
      expect(actions, hasLength(1));
      final action = actions.single;
      expect(action.type, WorkOrderSyncActionTypes.assign);
      expect(action.payload.containsKey('vehicle_id'), isFalse);
      expect(action.payload['team_id'], 'team-2');
      expect(action.payload['operator_id'], _operatorId);

      // O replay offline deriva o payload do servidor da fila: vehicle_id não
      // sai nem por esse caminho.
      final encoded = _encodedPayload(action);
      expect(encoded.containsKey('vehicle_id'), isFalse);
      expect(encoded['team_id'], 'team-2');

      // A OS local mantém a viatura que já tinha (a ação não apaga).
      final stored = (await store.loadWorkOrders()).single;
      expect(stored.vehicleId, 'veh-antiga');
      expect(stored.teamId, 'team-2');
    },
  );

  test('T-10c falha de rede nas viaturas não vira acesso negado', () async {
    final container = ProviderContainer(
      overrides: [
        registryOptionsApiProvider.overrideWithValue(_NetworkFailVehiclesApi()),
      ],
    );
    addTearDown(container.dispose);

    final options = await container.read(
      registryOptionsControllerProvider.future,
    );

    // Recusa (403) e falha de rede são coisas diferentes: só o 403 liga o
    // vehiclesDenied que exibe "Você não tem acesso às viaturas".
    expect(options.vehiclesDenied, isFalse);
    expect(options.vehicles, isEmpty);
    expect(options.teams, hasLength(1));
  });
}
