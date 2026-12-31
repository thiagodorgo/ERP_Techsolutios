import 'package:dio/dio.dart';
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

WorkOrder _workOrder({
  String localId = 'wo-t10',
  String? vehicleId,
  String? teamId,
}) => WorkOrder(
  localId: localId,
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

const _vehicles = [
  VehicleOption(id: 'veh-antiga', plate: 'AAA-1A11', model: 'Ducato'),
  VehicleOption(id: 'veh-nova', plate: 'BBB-2B22', model: 'Sprinter'),
];

/// Listas controladas pelo teste: cada uma responde ou falha por conta própria.
final class _ListasApi implements RegistryOptionsApi {
  _ListasApi({
    this.vehicles = _vehicles,
    this.teams = _teams,
    this.vehiclesError,
    this.teamsError,
  });

  List<VehicleOption> vehicles;
  List<TeamOption> teams;
  Object? vehiclesError;
  Object? teamsError;

  @override
  Future<List<VehicleOption>> fetchVehicles() async {
    if (vehiclesError case final error?) throw error;
    return vehicles;
  }

  @override
  Future<List<TeamOption>> fetchTeams() async {
    if (teamsError case final error?) throw error;
    return teams;
  }
}

const _campoViatura = Key('registry-assignment-vehicle');
const _campoEquipe = Key('registry-assignment-team');
const _viaturaFalhou = Key('registry-assignment-vehicles-failed');
const _equipeFalhou = Key('registry-assignment-teams-failed');
const _tentarViaturas = Key('registry-assignment-vehicles-retry');
const _tentarEquipes = Key('registry-assignment-teams-retry');
const _salvar = Key('registry-assignment-save');

bool _salvarAceso(WidgetTester tester) =>
    tester.widget<FilledButton>(find.byKey(_salvar)).onPressed != null;

Future<void> _escolher(WidgetTester tester, Key campo, String texto) async {
  await tester.tap(find.byKey(campo));
  await tester.pumpAndSettle();
  await tester.tap(find.text(texto).last);
  await tester.pumpAndSettle();
}

Future<void> _tocar(WidgetTester tester, Key chave) async {
  await tester.tap(find.byKey(chave));
  await tester.pumpAndSettle();
}

/// A seção com o carregador real das listas. [os] permite trocar a OS por baixo
/// da tela, como faz o detalhe quando o servidor atualiza o aparelho.
Future<({InMemorySyncQueueRepository fila, ValueNotifier<WorkOrder> os})>
_abrir(WidgetTester tester, RegistryOptionsApi api, WorkOrder wo) async {
  final fila = InMemorySyncQueueRepository();
  final repo = _repo(wo, fila, InMemoryWorkOrderLocalStore([wo]));
  await repo.load(seedIfEmpty: false);
  final os = ValueNotifier(wo);
  addTearDown(os.dispose);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        workOrderRepositoryProvider.overrideWithValue(repo),
        registryOptionsApiProvider.overrideWithValue(api),
      ],
      child: MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: ValueListenableBuilder(
              valueListenable: os,
              builder: (_, atual, _) =>
                  RegistryAssignmentSection(workOrder: atual),
            ),
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return (fila: fila, os: os);
}

/// O único envio da fila, já como o replay offline o manda ao servidor.
Future<Map<String, Object?>> _unicoEnvio(SyncQueueRepository fila) async {
  final acoes = await fila.pendingForTenant(_tenant);
  expect(acoes, hasLength(1));
  return _encodedPayload(acoes.single);
}

void main() {
  test('T-10d cliente real lê a lista de alocação sem abrir a Frota', () async {
    final dio = Dio(BaseOptions(baseUrl: 'https://api.example.invalid'));
    addTearDown(() => dio.close(force: true));
    final paths = <String>[];
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (request, handler) {
          paths.add(request.path);
          handler.resolve(
            Response<Map<String, Object?>>(
              requestOptions: request,
              statusCode: 200,
              data: request.path == '/api/v1/teams'
                  ? {
                      'data': {
                        'items': [
                          {'id': 'team-1', 'name': 'Equipe de teste'},
                        ],
                      },
                    }
                  : {
                      'items': [
                        {
                          'id': 'vehicle-1',
                          'plate': 'ABC1D23',
                          'model': 'Modelo',
                        },
                      ],
                      'pagination': {'limit': 100, 'offset': 0, 'total': 1},
                    },
            ),
          );
        },
      ),
    );
    final api = DioRegistryOptionsApi(dio);
    final vehicles = await api.fetchVehicles();
    final teams = await api.fetchTeams();

    expect(paths, ['/api/v1/work-orders/vehicle-options', '/api/v1/teams']);
    expect(vehicles.single.label, 'ABC1D23 · Modelo');
    expect(teams.single.name, 'Equipe de teste');
  });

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
    expect(options.vehiclesFailed, isTrue);
    expect(options.teamsFailed, isFalse);
    expect(options.vehicles, isEmpty);
    expect(options.teams, hasLength(1));
  });

  // GRAVE (rev1107): falha em UMA das listas. O campo dela não pode aparecer em
  // branco com o Salvar aceso, nem levar o valor antigo por cima do servidor.
  const falhas = <String, Object>{
    'rede': ApiNetworkError(),
    'erro 500': ApiServerError(statusCode: 500),
    'resposta inesperada': FormatException('corpo inválido'),
  };
  for (final MapEntry(key: nome, value: erro) in falhas.entries) {
    testWidgets('T-11 viaturas com falha ($nome): avisa, e só a equipe vai', (
      tester,
    ) async {
      final tela = await _abrir(
        tester,
        _ListasApi(vehiclesError: erro),
        _workOrder(vehicleId: 'veh-antiga', teamId: 'team-1'),
      );

      expect(find.byKey(_viaturaFalhou), findsOneWidget);
      expect(find.text('A lista de viaturas não carregou.'), findsOneWidget);
      expect(find.byKey(_tentarViaturas), findsOneWidget);
      expect(find.byKey(_campoViatura), findsNothing);
      expect(
        find.byKey(const Key('registry-assignment-vehicles-denied')),
        findsNothing,
      );
      expect(_salvarAceso(tester), isFalse);

      await _escolher(tester, _campoEquipe, 'Equipe Bravo');
      await _tocar(tester, _salvar);

      final envio = await _unicoEnvio(tela.fila);
      expect(envio['team_id'], 'team-2');
      expect(envio.containsKey('vehicle_id'), isFalse);
    });
  }

  for (final MapEntry(key: nome, value: erro) in {
    ...falhas,
    'recusa 403': const ApiForbiddenError(),
  }.entries) {
    testWidgets('T-12 equipes com falha ($nome): avisa, e só a viatura vai', (
      tester,
    ) async {
      final tela = await _abrir(
        tester,
        _ListasApi(teamsError: erro),
        _workOrder(vehicleId: 'veh-antiga', teamId: 'team-1'),
      );

      expect(find.byKey(_equipeFalhou), findsOneWidget);
      expect(find.text('A lista de equipes não carregou.'), findsOneWidget);
      expect(find.byKey(_tentarEquipes), findsOneWidget);
      expect(find.byKey(_campoEquipe), findsNothing);
      expect(_salvarAceso(tester), isFalse);

      await _escolher(tester, _campoViatura, 'BBB-2B22 · Sprinter');
      await _tocar(tester, _salvar);

      final envio = await _unicoEnvio(tela.fila);
      expect(envio['vehicle_id'], 'veh-nova');
      expect(envio.containsKey('team_id'), isFalse);
    });
  }

  testWidgets('T-13 as duas listas com falha: dois avisos e nada a salvar', (
    tester,
  ) async {
    await _abrir(
      tester,
      _ListasApi(
        vehiclesError: const ApiNetworkError(),
        teamsError: const ApiNetworkError(),
      ),
      _workOrder(vehicleId: 'veh-antiga', teamId: 'team-1'),
    );

    expect(find.byKey(_viaturaFalhou), findsOneWidget);
    expect(find.byKey(_equipeFalhou), findsOneWidget);
    expect(find.byKey(const Key('registry-assignment-empty')), findsNothing);
    expect(_salvarAceso(tester), isFalse);
  });

  testWidgets('T-14 lista vazia de verdade não aparece como falha', (
    tester,
  ) async {
    await _abrir(tester, _ListasApi(vehicles: const []), _workOrder());

    expect(find.byKey(_campoViatura), findsOneWidget);
    expect(find.byKey(_viaturaFalhou), findsNothing);
    expect(find.byKey(_equipeFalhou), findsNothing);
  });

  testWidgets('T-15 tentar de novo busca as listas e mostra o valor atual', (
    tester,
  ) async {
    final api = _ListasApi(vehiclesError: const ApiNetworkError());
    final tela = await _abrir(
      tester,
      api,
      _workOrder(vehicleId: 'veh-antiga', teamId: 'team-1'),
    );
    await _escolher(tester, _campoEquipe, 'Equipe Bravo');

    api.vehiclesError = null;
    await _tocar(tester, _tentarViaturas);

    expect(find.byKey(_viaturaFalhou), findsNothing);
    expect(find.text('AAA-1A11 · Ducato'), findsOneWidget);
    // A equipe escolhida antes de tentar de novo continua escolhida.
    expect(find.text('Equipe Bravo'), findsOneWidget);

    await _tocar(tester, _salvar);
    final envio = await _unicoEnvio(tela.fila);
    expect(envio['team_id'], 'team-2');
    expect(envio.containsKey('vehicle_id'), isFalse);
  });

  testWidgets(
    'T-15a viatura escolhida cuja lista falhou depois não é enviada',
    (tester) async {
      final api = _ListasApi(teamsError: const ApiNetworkError());
      final tela = await _abrir(
        tester,
        api,
        _workOrder(vehicleId: 'veh-antiga', teamId: 'team-1'),
      );
      await _escolher(tester, _campoViatura, 'BBB-2B22 · Sprinter');

      api
        ..teamsError = null
        ..vehiclesError = const ApiNetworkError();
      await _tocar(tester, _tentarEquipes);
      expect(find.byKey(_viaturaFalhou), findsOneWidget);
      expect(_salvarAceso(tester), isFalse);

      await _escolher(tester, _campoEquipe, 'Equipe Bravo');
      await _tocar(tester, _salvar);
      final envio = await _unicoEnvio(tela.fila);
      expect(envio['team_id'], 'team-2');
      expect(envio.containsKey('vehicle_id'), isFalse);
    },
  );

  testWidgets('T-16 listas carregadas: trocar só a equipe não leva a viatura', (
    tester,
  ) async {
    final tela = await _abrir(
      tester,
      _ListasApi(),
      _workOrder(vehicleId: 'veh-antiga', teamId: 'team-1'),
    );
    expect(_salvarAceso(tester), isFalse);

    await _escolher(tester, _campoEquipe, 'Equipe Bravo');
    await _tocar(tester, _salvar);

    final envio = await _unicoEnvio(tela.fila);
    expect(envio['team_id'], 'team-2');
    expect(envio.containsKey('vehicle_id'), isFalse);
    // MR2: salvo, não há mais mudança a enviar.
    expect(_salvarAceso(tester), isFalse);
  });

  testWidgets(
    'T-16a listas carregadas: trocar só a viatura não leva a equipe',
    (tester) async {
      final tela = await _abrir(
        tester,
        _ListasApi(),
        _workOrder(vehicleId: 'veh-antiga', teamId: 'team-1'),
      );

      await _escolher(tester, _campoViatura, 'BBB-2B22 · Sprinter');
      await _tocar(tester, _salvar);

      final envio = await _unicoEnvio(tela.fila);
      expect(envio['vehicle_id'], 'veh-nova');
      expect(envio.containsKey('team_id'), isFalse);
      expect(_salvarAceso(tester), isFalse);
    },
  );

  testWidgets('T-17 escolher e voltar ao valor da OS não deixa nada a salvar', (
    tester,
  ) async {
    await _abrir(
      tester,
      _ListasApi(vehiclesError: const ApiForbiddenError()),
      _workOrder(vehicleId: 'veh-antiga', teamId: 'team-1'),
    );

    // MR3: a OS já tem equipe; sem mudança o Salvar fica apagado.
    expect(_salvarAceso(tester), isFalse);
    await _escolher(tester, _campoEquipe, 'Equipe Bravo');
    expect(_salvarAceso(tester), isTrue);
    await _escolher(tester, _campoEquipe, 'Equipe Alpha');
    expect(_salvarAceso(tester), isFalse);
  });

  testWidgets(
    'T-18 a OS atualizada pelo servidor vira o novo ponto de partida',
    (tester) async {
      final tela = await _abrir(
        tester,
        _ListasApi(),
        _workOrder(vehicleId: 'veh-antiga', teamId: 'team-1'),
      );
      await _escolher(tester, _campoEquipe, 'Equipe Bravo');

      tela.os.value = _workOrder(vehicleId: 'veh-nova', teamId: 'team-1');
      await tester.pumpAndSettle();

      expect(find.text('BBB-2B22 · Sprinter'), findsOneWidget);
      expect(find.text('Equipe Bravo'), findsOneWidget);

      await _tocar(tester, _salvar);
      final envio = await _unicoEnvio(tela.fila);
      expect(envio['team_id'], 'team-2');
      expect(envio.containsKey('vehicle_id'), isFalse);
    },
  );

  testWidgets('T-19 trocar de OS descarta a escolha feita na anterior', (
    tester,
  ) async {
    final tela = await _abrir(
      tester,
      _ListasApi(),
      _workOrder(vehicleId: 'veh-antiga', teamId: 'team-1'),
    );
    await _escolher(tester, _campoEquipe, 'Equipe Bravo');
    expect(_salvarAceso(tester), isTrue);

    tela.os.value = _workOrder(
      localId: 'wo-outra',
      vehicleId: 'veh-antiga',
      teamId: 'team-1',
    );
    await tester.pumpAndSettle();

    expect(find.text('Equipe Alpha'), findsOneWidget);
    expect(_salvarAceso(tester), isFalse);
  });

  testWidgets(
    'T-20 viaturas negadas e nenhuma equipe: o aviso continua (MR4)',
    (tester) async {
      await _abrir(
        tester,
        _ListasApi(vehiclesError: const ApiForbiddenError(), teams: const []),
        _workOrder(vehicleId: 'veh-antiga'),
      );

      expect(
        find.byKey(const Key('registry-assignment-vehicles-denied')),
        findsOneWidget,
      );
      expect(find.byKey(const Key('registry-assignment-empty')), findsNothing);
      expect(_salvarAceso(tester), isFalse);
    },
  );

  test('T-21 recusa, falha e lista vazia são opções diferentes (MR5)', () {
    const vazias = RegistryOptions(vehicles: [], teams: []);
    const variantes = [
      vazias,
      RegistryOptions(vehicles: [], teams: [], vehiclesDenied: true),
      RegistryOptions(vehicles: [], teams: [], vehiclesFailed: true),
      RegistryOptions(vehicles: [], teams: [], teamsFailed: true),
    ];
    expect(variantes.toSet(), hasLength(4));
    expect(vazias, RegistryOptions.empty);
  });
}
