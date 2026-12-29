// B-REQUISITOS-OS-PATIO-APP — a OS do aplicativo nasce com pátio.
//   A/B (CA-F4-2, 3, 4): criação sem internet, reenvio, conflito, troca do pátio, aplicativo fechado no meio.
//   C   (CA-F4-3, 5):    as opções do contrato e a lista guardada no aparelho.
//   F   a criação de OS sem versão no servidor não some do aparelho pela Sincronização.
//   D/E (CA-F4-1, 3, 4): o campo na Nova OS e o "Escolher o pátio" no detalhe da OS e na Sincronização.
//
// O servidor dublado segue o contrato: confere o pátio, devolve os dois conflitos sem gravar recibo e guarda um recibo
// por `client_action_id` do que aceitou. O app fala com ele pelo cliente de rede e pelo codec REAIS.
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/database_provider.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_work_order_yard_options_cache.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/auto_sync_coordinator.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_conflict_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_reclaim_service.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_user_scope.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_conflict_resolution_service.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_yard_options.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/new_work_order_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_detail_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/sync_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../../capturas/captura_helper.dart';

const patioTenant = 'org-patio';
const patioUser = 'pessoa-patio';
const patioScope = WorkOrderYardScope(tenantId: patioTenant, userId: patioUser);
const patioNorte = WorkOrderYardOption(id: 'yard-norte', name: 'Pátio Norte');
const patioLeste = WorkOrderYardOption(id: 'yard-leste', name: 'Pátio Leste');

const patioSession = BootstrapSession(
  activeTenant: TenantContext(tenantId: patioTenant, displayName: 'Org'),
  user: AuthenticatedUser(
    userId: patioUser,
    email: 'pessoa@example.com',
    tenantRole: 'operator',
    tenantRoles: ['operator'],
    scope: 'tenant',
  ),
  enabledModules: [],
  permissions: PermissionSet({'work_orders:read', 'work_orders:create'}),
);

SyncAction patioConflict({
  String id = 'acao-1',
  String code = 'yard_required',
  String? userId = patioUser,
  SyncStatus status = SyncStatus.conflict,
  Map<String, Object?> extra = const {},
}) => SyncAction(
  clientActionId: id,
  tenantId: patioTenant,
  userId: userId,
  type: WorkOrderSyncActionTypes.create,
  payload: {
    'local_id': 'wo-local-$id',
    'title': 'Remoção na avenida',
    'customer_name': 'Cliente Exemplo',
    'service_address': 'Rua Um, 10',
    'priority': 'normal',
    ...extra,
  },
  status: status,
  createdAt: DateTime.utc(2026, 12, 23, 12),
  retryCount: 1,
  lastErrorCode: code,
  lastSafeError: 'Conflito remoto exige decisão manual.',
);

WorkOrder patioOrder(String localId, {SyncStatus sync = SyncStatus.conflict}) =>
    WorkOrder(
      localId: localId,
      tenantId: patioTenant,
      code: 'OS-local-1',
      title: 'Remoção na avenida',
      customerName: 'Cliente Exemplo',
      serviceAddress: 'Rua Um, 10',
      status: WorkOrderStatus.scheduled,
      priority: WorkOrderPriority.normal,
      syncStatus: sync,
      createdAt: DateTime.utc(2026, 12, 23, 12),
    );

/// O servidor do contrato. [reach] = os pátios da pessoa.
class PatioServer implements HttpClientAdapter {
  bool requireVehicle = false;
  PatioServer(this.reach);

  Set<String> reach;
  bool loseNextResponse = false;
  bool down = false;

  /// O que chegou em cada envio, na ordem.
  final sent = <Map<String, Object?>>[];

  /// As OS que existem no servidor: id → pátio.
  final orders = <String, String>{};
  final _receipts = <String, (String, String)>{};

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    if (down) {
      throw DioException.connectionError(
        requestOptions: options,
        reason: 'sem internet',
      );
    }
    if (options.path == '/api/v1/work-orders/options/yards') {
      return _json({
        'data': {
          'yards': [
            for (final id in reach) {'id': id, 'name': 'Pátio $id'},
          ],
        },
      });
    }
    if (options.path != '/api/v1/mobile/sync/work-order-actions') {
      return _json({
        'error': {'code': 'NOT_FOUND'},
      }, 404);
    }
    final body = jsonDecode(jsonEncode(options.data)) as Map<String, dynamic>;
    final accepted = <Object>[];
    final already = <Object>[];
    final conflicts = <Object>[];
    for (final raw in body['actions'] as List) {
      final action = Map<String, Object?>.from(raw as Map);
      sent.add(action);
      final id = action['client_action_id']! as String;
      final payload = Map<String, Object?>.from(action['payload']! as Map);
      final content = jsonEncode(payload);
      final receipt = _receipts[id];
      if (receipt != null) {
        if (receipt.$1 == content) {
          already.add({'client_action_id': id, 'work_order_id': receipt.$2});
        } else {
          conflicts.add(_conflict(id, 'idempotency_payload_mismatch'));
        }
        continue;
      }
      if (requireVehicle && payload['service_details'] == null) {
        conflicts.add(_conflict(id, 'work_order_vehicle_flag_required'));
        continue;
      }
      final asked = payload['yard_id'] as String?;
      if (asked != null && !reach.contains(asked)) {
        conflicts.add(_conflict(id, 'yard_not_available'));
        continue;
      }
      if (asked == null && reach.length != 1) {
        conflicts.add(_conflict(id, 'yard_required'));
        continue;
      }
      final orderId = 'os-${orders.length + 1}';
      orders[orderId] = asked ?? reach.single;
      _receipts[id] = (content, orderId);
      accepted.add({'client_action_id': id, 'work_order_id': orderId});
    }
    if (loseNextResponse) {
      loseNextResponse = false;
      throw DioException.receiveTimeout(
        timeout: const Duration(seconds: 1),
        requestOptions: options,
      );
    }
    return _json({
      'data': {
        'accepted': accepted,
        'already_applied': already,
        'rejected': <Object>[],
        'conflicts': conflicts,
      },
    });
  }

  static Map<String, Object?> _conflict(String id, String type) => {
    'client_action_id': id,
    'conflict': {
      'conflict_type': type,
      'next_action': 'choose_work_order_yard',
    },
  };

  static ResponseBody _json(Object body, [int status = 200]) =>
      ResponseBody.fromString(
        jsonEncode(body),
        status,
        headers: {
          Headers.contentTypeHeader: [Headers.jsonContentType],
        },
      );

  Dio get client =>
      Dio(BaseOptions(baseUrl: 'https://erp.example'))
        ..httpClientAdapter = this;

  @override
  void close({bool force = false}) {}
}

/// O aparelho: um arquivo de banco. [reopen] fecha o aplicativo e abre de novo sobre o mesmo arquivo.
class PatioDevice {
  PatioDevice._(this.file, this.server) {
    _open();
  }

  static Future<PatioDevice> create(PatioServer server) async {
    final dir = await Directory.systemTemp.createTemp('erp_os_patio');
    return PatioDevice._(File('${dir.path}/erp_mobile.db'), server);
  }

  final File file;
  final PatioServer server;
  late AppDatabase db;
  late SyncQueueRepository queue;
  late DriftWorkOrderLocalStore store;
  late WorkOrderRepository orders;
  late WorkOrderConflictResolutionService conflicts;

  /// "Minhas OS" do servidor, lida até o fim: só o que ele tem. É ela que tira do aparelho o que não está lá.
  WorkOrderRemoteApi? minhasOs;

  void _open() {
    db = AppDatabase(NativeDatabase(file));
    queue = PersistentSyncQueueRepository(DriftSyncActionStore(db));
    store = DriftWorkOrderLocalStore(db);
    orders = WorkOrderRepository(
      session: patioSession,
      syncQueue: queue,
      actionFactory: SyncActionFactory(currentUserId: () => patioUser),
      localStore: store,
      allowSeedOrders: false,
      creationDatabase: db,
      remoteApi: minhasOs,
    );
    conflicts = WorkOrderConflictResolutionService(queue: queue, store: store);
  }

  Future<void> reopen() async {
    await db.close();
    _open();
    await orders.load();
  }

  /// Reabre o aplicativo e lê "Minhas OS" até o fim, com o servidor sem nenhuma OS da pessoa.
  Future<void> reabrirELerDoServidor() async {
    minhasOs = const _NenhumaOsNoServidor();
    await reopen();
    for (var i = 0; orders.lastPulledAt == null && i < 200; i++) {
      await Future<void>.delayed(const Duration(milliseconds: 5));
    }
    expect(orders.lastPulledAt, isNotNull, reason: 'a leitura não terminou');
  }

  Future<void> dispose() async {
    await db.close();
    await file.parent.delete(recursive: true);
  }

  Future<WorkOrderMutationResult> criar(WorkOrderYardOption? yard) =>
      orders.createWorkOrder(
        title: 'Remoção',
        customerName: 'Cliente Exemplo',
        serviceAddress: 'Rua Um, 10',
        priority: WorkOrderPriority.normal,
        yard: yard,
      );

  Future<SyncReplayResult> enviar() => WorkOrderSyncReplayService(
    queue: queue,
    api: DioWorkOrderSyncBatchApi(server.client),
    entityUpdater: buildWorkOrderSyncEntityUpdater(store),
  ).replayTenant(patioTenant);

  Future<SyncAction> acao() async =>
      (await queue.actionsForTenant(patioTenant)).single;

  Future<WorkOrder> os() async => (await store.loadWorkOrders()).single;
}

/// O servidor não tem nenhuma OS da pessoa.
class _NenhumaOsNoServidor extends PendingBackendWorkOrderRemoteApi
    implements WalkingWorkOrderRemoteApi {
  const _NenhumaOsNoServidor();

  @override
  Future<WorkOrderFetchResult> fetchAssignedOpenWorkOrders({
    String? tenantId,
  }) async => const WorkOrderFetchResult(orders: [], complete: true);
}

class MemoryYardCache implements WorkOrderYardOptionsCache {
  final entries = <WorkOrderYardScope, SavedWorkOrderYards>{};

  @override
  Future<SavedWorkOrderYards?> load(WorkOrderYardScope scope) async =>
      entries[scope];

  @override
  Future<void> save(
    WorkOrderYardScope scope,
    List<WorkOrderYardOption> yards,
    DateTime fetchedAt,
  ) async =>
      entries[scope] = SavedWorkOrderYards(yards: yards, fetchedAt: fetchedAt);

  @override
  Future<void> clear(WorkOrderYardScope scope) async => entries.remove(scope);
}

/// A resposta das opções, trocável no meio do teste. `null` = [error].
class FakeYardApi implements WorkOrderYardOptionsApi {
  FakeYardApi(this.yards);

  List<WorkOrderYardOption>? yards;
  ApiError error = const ApiNetworkError();
  int calls = 0;

  @override
  Future<List<WorkOrderYardOption>> fetch() async {
    calls++;
    return yards ?? (throw error);
  }
}

class FixedNetwork extends NetworkStatusNotifier {
  FixedNetwork(this.initial);

  final NetworkStatus initial;

  @override
  NetworkStatus build() => initial;
}

Future<PatioDevice> _device(PatioServer server) async {
  final device = await PatioDevice.create(server);
  addTearDown(device.dispose);
  return device;
}

class _SyncSpy extends AutoSyncCoordinator {
  int calls = 0;

  @override
  AutoSyncState build() => const AutoSyncState();

  @override
  Future<void> triggerManual() async => calls++;
}

/// O mundo da tela: fila e OS em memória, opções trocáveis.
class _World {
  _World({List<WorkOrderYardOption>? yards, this.offline = false})
    : api = FakeYardApi(yards) {
    orders = WorkOrderRepository(
      session: patioSession,
      syncQueue: queue,
      actionFactory: SyncActionFactory(currentUserId: () => patioUser),
      localStore: store,
      allowSeedOrders: false,
    );
  }

  final FakeYardApi api;
  final bool offline;
  final cache = MemoryYardCache();
  final queue = InMemorySyncQueueRepository();
  final store = InMemoryWorkOrderLocalStore();
  final sync = _SyncSpy();
  late final WorkOrderRepository orders;

  Future<void> comConflito({String code = 'yard_required'}) async {
    await store.saveWorkOrder(patioOrder('wo-local-acao-1'));
    await queue.enqueue(
      patioConflict(
        code: code,
        extra: {
          if (code == 'yard_not_available') ...{
            'yard_id': 'yard-fechado',
            'yard_name': 'Pátio Fechado',
          },
        },
      ),
    );
    await orders.load();
  }

  void guardar(List<WorkOrderYardOption> yards) =>
      cache.entries[patioScope] = SavedWorkOrderYards(
        yards: yards,
        fetchedAt: DateTime(2026, 12, 23, 8, 50),
      );

  Future<List<SyncAction>> get actions => queue.actionsForTenant(patioTenant);

  Widget app(Widget home, {ThemeData? theme}) {
    final router = GoRouter(
      routes: [
        GoRoute(path: '/', builder: (_, _) => home),
        GoRoute(
          path: '/work-orders/:id',
          builder: (_, _) => const Scaffold(body: Text('Detalhe da OS')),
        ),
      ],
    );
    return ProviderScope(
      overrides: [
        bootstrapSessionProvider.overrideWith((_) async => patioSession),
        networkStatusProvider.overrideWith(
          () => FixedNetwork(
            offline ? NetworkStatus.offline : NetworkStatus.online,
          ),
        ),
        workOrderRepositoryProvider.overrideWithValue(orders),
        syncQueueRepositoryProvider.overrideWithValue(queue),
        currentSyncUserIdProvider.overrideWithValue(patioUser),
        autoSyncCoordinatorProvider.overrideWith(() => sync),
        workOrderConflictResolutionServiceProvider.overrideWithValue(
          WorkOrderConflictResolutionService(queue: queue, store: store),
        ),
        workOrderYardOptionsRepositoryProvider.overrideWithValue(
          WorkOrderYardOptionsRepository(
            scope: patioScope,
            cache: cache,
            api: api,
          ),
        ),
      ],
      child: RepaintBoundary(
        key: capturaKey,
        child: MaterialApp.router(
          debugShowCheckedModeBanner: false,
          theme: theme ?? ErpMobileTheme.light(),
          themeAnimationDuration: Duration.zero,
          routerConfig: router,
        ),
      ),
    );
  }
}

final _criar = find.widgetWithText(FilledButton, 'Criar ordem de serviço');
final _dropdown = find.byWidgetPredicate(
  (w) => w is DropdownButtonFormField<String>,
);

bool _ligado(WidgetTester t, Finder f) =>
    t.widget<ButtonStyleButton>(f).onPressed != null;

Future<void> _abrir(
  WidgetTester t,
  _World world,
  Widget home, {
  ThemeData? theme,
}) async {
  fixarTela(t, const Size(390, 812));
  final base = theme ?? ErpMobileTheme.light();
  // Os botões não herdam a família no teste; no aparelho ela é a do sistema.
  ButtonStyle comLetra(ButtonStyle? s) => (s ?? const ButtonStyle()).copyWith(
    textStyle: WidgetStatePropertyAll(
      (s?.textStyle?.resolve({}) ?? const TextStyle()).copyWith(
        fontFamily: 'Roboto',
      ),
    ),
  );
  await t.pumpWidget(
    world.app(
      home,
      theme: base.copyWith(
        filledButtonTheme: FilledButtonThemeData(
          style: comLetra(base.filledButtonTheme.style),
        ),
        outlinedButtonTheme: OutlinedButtonThemeData(
          style: comLetra(base.outlinedButtonTheme.style),
        ),
        // O selo de situação e o texto dele também não herdam a família.
        chipTheme: base.chipTheme.copyWith(
          labelStyle: base.chipTheme.labelStyle?.copyWith(fontFamily: 'Roboto'),
        ),
        textButtonTheme: TextButtonThemeData(
          style: comLetra(base.textButtonTheme.style),
        ),
      ),
    ),
  );
  await t.pumpAndSettle();
}

Future<void> _preencher(WidgetTester t) async {
  await t.enterText(find.widgetWithText(TextFormField, 'Título *'), 'Remoção');
  await t.enterText(
    find.widgetWithText(TextFormField, 'Cliente *'),
    'Cliente Exemplo',
  );
  await t.enterText(
    find.widgetWithText(TextFormField, 'Endereço de atendimento *'),
    'Rua Um, 10',
  );
  final naoVeiculo = find.byKey(const Key('work-order-vehicle-no'));
  await t.ensureVisible(naoVeiculo);
  await t.tap(naoVeiculo);
  await t.pump();
}

Future<void> _tocarCriar(WidgetTester t) async {
  await t.ensureVisible(_criar);
  await t.tap(_criar);
  await t.pumpAndSettle();
}

Future<void> _escolher(WidgetTester t, WorkOrderYardOption yard) async {
  await t.ensureVisible(_dropdown);
  await t.tap(_dropdown);
  await t.pumpAndSettle();
  await t.tap(find.text(yard.name).last);
  await t.pumpAndSettle();
}

void main() {
  group('F25 a OS de veículo leva a placa', () {
    test('V1 o envio leva a resposta e a placa em service_details', () async {
      final server = PatioServer({patioNorte.id});
      final device = await _device(server);
      await device.orders.createWorkOrder(
        title: 'Remoção',
        customerName: 'Cliente Exemplo',
        serviceAddress: 'Rua Um, 10',
        priority: WorkOrderPriority.normal,
        yard: patioNorte,
        isVehicle: true,
        plate: 'ABC1D23',
      );
      await device.enviar();
      final payload = Map<String, Object?>.from(
        server.sent.single['payload']! as Map,
      );
      expect(payload['service_details'], {
        'is_vehicle': true,
        'plate': 'ABC1D23',
      });
    });

    test('V3 criação antiga sobrevive à atualização e à correção', () async {
      final server = PatioServer({patioNorte.id})..requireVehicle = true;
      final device = await _device(server);
      await device.criar(patioNorte);
      await device.reopen();
      await device.enviar();
      final action = await device.acao();
      expect(action.status, SyncStatus.conflict);
      await device.reopen();
      final corrected = await device.conflicts.answerVehicleAndRetry(
        tenantId: patioTenant,
        clientActionId: action.clientActionId,
        isVehicle: true,
        plate: 'ABC1D23',
      );
      expect(corrected, isTrue);
      await device.enviar();
      expect(server.orders, hasLength(1));
      expect((await device.os()).syncStatus, SyncStatus.synced);
      expect(server.sent.map((a) => a['client_action_id']).toSet(), {
        action.clientActionId,
      });
    });

    test('V2 recusa por placa: sem placa não responde; com ela a mesma ação '
        'volta à fila', () async {
      final world = _World();
      await world.comConflito(code: 'plate_required');
      final service = WorkOrderConflictResolutionService(
        queue: world.queue,
        store: world.store,
      );
      expect(
        await service.answerVehicleAndRetry(
          tenantId: patioTenant,
          clientActionId: 'acao-1',
          isVehicle: true,
          plate: '  ',
        ),
        isFalse,
      );
      expect((await world.actions).single.status, SyncStatus.conflict);
      expect(
        await service.answerVehicleAndRetry(
          tenantId: patioTenant,
          clientActionId: 'acao-1',
          isVehicle: true,
          plate: 'abc1d23',
        ),
        isTrue,
      );
      final action = (await world.actions).single;
      expect(action.clientActionId, 'acao-1');
      expect(action.status, SyncStatus.pending);
      expect(action.payload['is_vehicle'], isTrue);
      expect(action.payload['plate'], 'ABC1D23');
    });

    testWidgets('V3 Nova OS: nada vem marcado e sem resposta não cria', (
      t,
    ) async {
      final world = _World(yards: [patioNorte]);
      await _abrir(t, world, const NewWorkOrderScreen());
      await t.enterText(
        find.widgetWithText(TextFormField, 'Título *'),
        'Remoção',
      );
      await t.enterText(
        find.widgetWithText(TextFormField, 'Cliente *'),
        'Cliente Exemplo',
      );
      await t.enterText(
        find.widgetWithText(TextFormField, 'Endereço de atendimento *'),
        'Rua Um, 10',
      );
      for (final key in ['work-order-vehicle-yes', 'work-order-vehicle-no']) {
        expect(t.widget<ChoiceChip>(find.byKey(Key(key))).selected, isFalse);
      }
      await _tocarCriar(t);
      expect(find.text('Responda se é um serviço de veículo.'), findsOneWidget);
      expect(await world.actions, isEmpty);
    });
  });

  group('a OS e a fila, com banco em arquivo e servidor do contrato', () {
    test(
      'A1 criada sem internet, com o aplicativo fechado e reaberto, chega com '
      'o pátio escolhido, uma vez só',
      () async {
        final server = PatioServer({patioNorte.id, patioLeste.id})..down = true;
        final device = await _device(server);
        final created = await device.criar(patioLeste);
        await device.enviar();
        expect(server.orders, isEmpty);

        await device.reopen();
        expect(
          device.orders.workOrders.single.localId,
          created.workOrder.localId,
        );

        server.down = false;
        await device.enviar();
        await device.enviar();
        expect(server.orders.values, [patioLeste.id]);
        expect((await device.os()).serverId, 'os-1');
        expect((await device.os()).syncStatus, SyncStatus.synced);
      },
    );

    test('A2 o envio leva o identificador do pátio e nunca o nome', () async {
      final server = PatioServer({patioNorte.id});
      final device = await _device(server);
      await device.criar(patioNorte);
      await device.enviar();
      final payload = server.sent.single['payload']! as Map;
      expect(payload['yard_id'], patioNorte.id);
      expect(payload.containsKey('yard_name'), isFalse);
    });

    test('A3 resposta perdida e reenvio: uma OS só', () async {
      final server = PatioServer({patioNorte.id, patioLeste.id})
        ..loseNextResponse = true;
      final device = await _device(server);
      await device.criar(patioNorte);
      await device.enviar();
      expect((await device.acao()).status, SyncStatus.failed);
      expect(server.orders, hasLength(1));

      await device.reopen();
      await device.enviar();
      expect(server.orders, hasLength(1));
      expect((await device.os()).serverId, 'os-1');
      expect(
        server.sent.map((a) => a['client_action_id']).toSet(),
        hasLength(1),
      );
    });

    test('A4 conflito de pátio: a OS fica no aparelho, a pessoa escolhe outro e '
        'a MESMA ação entra uma vez', () async {
      final server = PatioServer({patioNorte.id, patioLeste.id});
      final device = await _device(server);
      await device.criar(patioNorte);
      final original = (await device.acao()).clientActionId;
      server.reach = {patioLeste.id, 'yard-oeste'};

      expect((await device.enviar()).conflicts, hasLength(1));
      final blocked = await device.acao();
      expect(blocked.lastErrorCode, 'yard_not_available');
      expect((await device.os()).syncStatus, SyncStatus.conflict);
      expect(server.orders, isEmpty);

      // Fechado com a OS em conflito, e de novo com a escolha gravada e ainda não enviada.
      await device.reopen();
      expect(
        await device.conflicts.chooseYardAndRetry(
          tenantId: patioTenant,
          clientActionId: original,
          yard: patioLeste,
        ),
        isTrue,
      );
      await device.reopen();
      final chosen = await device.acao();
      expect(chosen.status, SyncStatus.pending);
      expect(chosen.retryCount, 0);
      expect(chosen.clientActionId, original);
      expect((await device.os()).syncStatus, SyncStatus.pending);

      await device.enviar();
      await device.enviar();
      expect(server.orders.values, [patioLeste.id]);
      expect(server.sent.map((a) => a['client_action_id']).toSet(), {original});
      expect((await device.os()).serverId, 'os-1');
    });

    for (final (reach, name) in [
      ({patioNorte.id}, 'com um pátio só entra sozinha'),
      (
        {patioNorte.id, patioLeste.id},
        'com vários vira conflito e a escolha resolve',
      ),
    ]) {
      test(
        'A5 OS da versão anterior do aplicativo, sem pátio: $name',
        () async {
          final server = PatioServer(reach);
          final device = await _device(server);
          await device.store.saveWorkOrder(
            patioOrder('wo-local-antiga', sync: SyncStatus.pending),
          );
          await device.queue.enqueue(
            patioConflict(id: 'antiga', status: SyncStatus.pending),
          );
          await device.enviar();
          if (reach.length > 1) {
            final blocked = await device.acao();
            expect(blocked.lastErrorCode, 'yard_required');
            await device.conflicts.chooseYardAndRetry(
              tenantId: patioTenant,
              clientActionId: 'antiga',
              yard: patioNorte,
            );
            await device.enviar();
          }
          expect(server.orders.values, [patioNorte.id]);
          expect((await device.os()).syncStatus, SyncStatus.synced);
        },
      );
    }

    test('A6 a OS e o envio dela entram juntos ou não entram', () async {
      final device = await _device(PatioServer({patioNorte.id}));
      await device.db.customStatement(
        'CREATE TRIGGER fila_quebrada BEFORE INSERT ON sync_actions '
        "BEGIN SELECT RAISE(ABORT, 'disco cheio'); END",
      );
      await expectLater(device.criar(patioNorte), throwsA(anything));
      expect(await device.store.loadWorkOrders(), isEmpty);
      expect(device.orders.workOrders, isEmpty);
    });

    test('A7 (CA-F4-3) criada sem internet e sem lista de pátios: fica no '
        'aparelho, o servidor pede o pátio e nasce uma OS só', () async {
      final server = PatioServer({patioNorte.id, patioLeste.id})..down = true;
      final device = await _device(server);
      await device.criar(null);
      await device.enviar();
      await device.reopen();
      expect(device.orders.workOrders, hasLength(1));

      server.down = false;
      await device.enviar();
      final blocked = await device.acao();
      expect(blocked.lastErrorCode, 'yard_required');
      expect(server.orders, isEmpty);
      await device.conflicts.chooseYardAndRetry(
        tenantId: patioTenant,
        clientActionId: blocked.clientActionId,
        yard: patioNorte,
      );
      await device.enviar();
      expect(server.orders.values, [patioNorte.id]);
      expect((await device.os()).serverId, 'os-1');
    });
  });

  group('B1 trocar o pátio só vale para a ação que o servidor devolveu', () {
    final refused = {
      'envio sem resposta': patioConflict(status: SyncStatus.failed),
      'na fila': patioConflict(status: SyncStatus.pending),
      'enviando': patioConflict(status: SyncStatus.syncing),
      'já enviada': patioConflict(status: SyncStatus.synced),
      'conflito de conteúdo': patioConflict(
        code: 'idempotency_payload_mismatch',
      ),
    };
    for (final MapEntry(key: nome, value: action) in refused.entries) {
      test('$nome: nada muda', () async {
        final queue = InMemorySyncQueueRepository();
        await queue.enqueue(action);
        final changed =
            await WorkOrderConflictResolutionService(
              queue: UserScopedSyncQueueRepository(
                queue: queue,
                currentUserId: () => patioUser,
              ),
              store: InMemoryWorkOrderLocalStore(),
            ).chooseYardAndRetry(
              tenantId: patioTenant,
              clientActionId: action.clientActionId,
              yard: patioLeste,
            );
        expect(changed, isFalse);
        expect((await queue.actionsForTenant(patioTenant)).single, action);
      });
    }
  });

  test('B2 a ação de outra pessoa do aparelho é recusada e não muda', () async {
    final queue = InMemorySyncQueueRepository();
    final action = patioConflict(userId: 'outra-pessoa');
    await queue.enqueue(action);
    await expectLater(
      WorkOrderConflictResolutionService(
        queue: UserScopedSyncQueueRepository(
          queue: queue,
          currentUserId: () => patioUser,
        ),
        store: InMemoryWorkOrderLocalStore(),
      ).chooseYardAndRetry(
        tenantId: patioTenant,
        clientActionId: action.clientActionId,
        yard: patioLeste,
      ),
      throwsA(isA<SyncOwnershipError>()),
    );
    expect((await queue.actionsForTenant(patioTenant)).single, action);
  });

  group('C as opções de pátio', () {
    late MemoryYardCache cache;
    late FakeYardApi api;
    late DateTime now;

    setUp(() {
      cache = MemoryYardCache();
      api = FakeYardApi([patioNorte, patioLeste]);
      now = DateTime.utc(2026, 12, 23, 12);
    });

    WorkOrderYardOptionsRepository repo({
      WorkOrderYardScope? scope = patioScope,
      bool withApi = true,
    }) => WorkOrderYardOptionsRepository(
      scope: scope,
      cache: cache,
      api: withApi ? api : null,
      clock: () => now,
    );
    Future<List<WorkOrderYardsSource>> sources({
      bool offline = false,
    }) async => [
      await for (final state in repo().watch(offline: offline)) state.source,
    ];

    test(
      'C1 lê a lista com e sem envelope, em ordem de nome, sem item sem nome',
      () {
        final yards = [
          {'id': 'b', 'name': 'pátio b'},
          {'id': 'a', 'name': 'Pátio A'},
          {'id': 'c', 'name': '  '},
          {'name': 'sem id'},
        ];
        for (final body in [
          {'yards': yards},
          {
            'data': {'yards': yards},
          },
        ]) {
          expect(WorkOrderYardContract.decodeOptions(body).map((y) => y.id), [
            'a',
            'b',
          ]);
        }
      },
    );

    test('C2 resposta sem a lista é erro, nunca "nenhum pátio"', () {
      for (final body in [
        null,
        'x',
        <String, Object?>{},
        {'data': <Object>[]},
      ]) {
        expect(
          () => WorkOrderYardContract.decodeOptions(body),
          throwsFormatException,
        );
      }
    });

    test('C3 com internet guarda; sem internet usa a guardada, sem tentar a '
        'rede', () async {
      expect(await sources(), [WorkOrderYardsSource.live]);
      expect(await sources(), [
        WorkOrderYardsSource.updating,
        WorkOrderYardsSource.live,
      ]);
      final offline = await repo().watch(offline: true).toList();
      expect(offline.single.source, WorkOrderYardsSource.savedOffline);
      expect(offline.single.yards, [patioNorte, patioLeste]);
      expect(offline.single.fetchedAt, now);
      expect(api.calls, 2);
    });

    test('C4 a atualização falhou: vale a guardada; sem nada guardado, '
        'indisponível', () async {
      api.yards = null;
      expect(await sources(), [WorkOrderYardsSource.unavailable]);
      expect(await sources(offline: true), [WorkOrderYardsSource.unavailable]);
      cache.entries[patioScope] = SavedWorkOrderYards(
        yards: const [patioNorte],
        fetchedAt: now,
      );
      expect((await sources()).last, WorkOrderYardsSource.savedAfterFailure);
    });

    test(
      'C5 sem permissão no servidor, a lista guardada sai do aparelho',
      () async {
        await sources();
        api
          ..yards = null
          ..error = const ApiForbiddenError();
        expect((await sources()).last, WorkOrderYardsSource.forbidden);
        expect(cache.entries, isEmpty);
      },
    );

    test('C6 "nenhum pátio" do servidor substitui a lista guardada', () async {
      await sources();
      api.yards = [];
      final last = await repo().watch(offline: false).last;
      expect(last.hasNoYard, isTrue);
      expect(cache.entries[patioScope]!.yards, isEmpty);
    });

    test('C8 no banco do aparelho, cada pessoa e cada organização têm a sua '
        'lista', () async {
      final db = AppDatabase.openInMemory();
      addTearDown(db.close);
      final drift = DriftWorkOrderYardOptionsCache(db);
      const other = WorkOrderYardScope(tenantId: patioTenant, userId: 'outra');
      const otherOrg = WorkOrderYardScope(tenantId: 'org-2', userId: patioUser);
      await drift.save(patioScope, const [patioNorte], now);
      await drift.save(other, const [patioLeste], now);
      expect((await drift.load(patioScope))!.yards, [patioNorte]);
      expect((await drift.load(patioScope))!.fetchedAt, now);
      expect(await drift.load(otherOrg), isNull);
      await drift.clear(patioScope);
      expect(await drift.load(patioScope), isNull);
      expect((await drift.load(other))!.yards, [patioLeste]);
    });

    test('C9 o cliente de rede pede a rota do contrato', () async {
      final server = PatioServer({'x'});
      expect(await DioWorkOrderYardOptionsApi(server.client).fetch(), const [
        WorkOrderYardOption(id: 'x', name: 'Pátio x'),
      ]);
      server.down = true;
      await expectLater(
        DioWorkOrderYardOptionsApi(server.client).fetch(),
        throwsA(isA<ApiNetworkError>()),
      );
    });

    test('C10 (CA-F4-5) trocou a pessoa ou a organização: a lista da anterior '
        'não aparece', () async {
      BootstrapSession sessao(String tenant, String user) => BootstrapSession(
        activeTenant: TenantContext(tenantId: tenant, displayName: tenant),
        user: AuthenticatedUser(
          userId: user,
          email: '$user@example.com',
          tenantRole: 'operator',
          tenantRoles: const ['operator'],
          scope: 'tenant',
        ),
        enabledModules: const [],
        permissions: patioSession.permissions,
      );
      final db = AppDatabase.openInMemory();
      addTearDown(db.close);
      await DriftWorkOrderYardOptionsCache(
        db,
      ).save(patioScope, const [patioNorte], now);

      for (final (tenant, user, espera) in [
        (patioTenant, patioUser, WorkOrderYardsSource.savedOffline),
        (patioTenant, 'outra-pessoa', WorkOrderYardsSource.unavailable),
        ('outra-org', patioUser, WorkOrderYardsSource.unavailable),
      ]) {
        final container = ProviderContainer(
          overrides: [
            appDatabaseProvider.overrideWithValue(db),
            networkStatusProvider.overrideWith(
              () => FixedNetwork(NetworkStatus.offline),
            ),
            bootstrapSessionProvider.overrideWith(
              (_) async => sessao(tenant, user),
            ),
          ],
        );
        await container.read(bootstrapSessionProvider.future);
        final sub = container.listen(workOrderYardsProvider, (_, _) {});
        final state = await container.read(workOrderYardsProvider.future);
        expect(state.source, espera, reason: '$tenant/$user');
        sub.close();
        container.dispose();
      }
    });

    test('C11 um pátio só já vale; com vários, só o que a pessoa escolheu', () {
      WorkOrderYardsState state(List<WorkOrderYardOption> yards) =>
          WorkOrderYardsState(WorkOrderYardsSource.live, yards: yards);
      const both = [patioNorte, patioLeste];
      expect(state(const [patioNorte]).effectiveYard(null), patioNorte);
      expect(state(both).effectiveYard(null), isNull);
      expect(state(both).effectiveYard(patioLeste.id), patioLeste);
      expect(state(both).effectiveYard('saiu'), isNull);
      expect(state(const []).effectiveYard('saiu'), isNull);
    });
  });

  // A letra do aparelho: sem ela o texto mede o dobro e a tela estoura só no teste.
  setUpAll(() async {
    await loadRoboto();
    await loadMaterialIcons();
  });

  const tela = NewWorkOrderScreen();
  const ambos = [patioNorte, patioLeste];

  group('Nova OS', () {
    testWidgets('D1 um pátio só: já escolhido, só leitura, e a OS o leva', (
      t,
    ) async {
      final world = _World(yards: const [patioNorte]);
      await _abrir(t, world, tela);
      expect(find.byKey(const Key('work-order-yard-single')), findsOneWidget);
      expect(find.text('Pátio Norte'), findsOneWidget);
      expect(_dropdown, findsNothing);
      await _preencher(t);
      await _tocarCriar(t);
      expect((await world.actions).single.payload['yard_id'], patioNorte.id);
      expect(find.text('Detalhe da OS'), findsOneWidget);
    });

    testWidgets('D2 vários: nada vem escolhido, o toque cobra o pátio e nada é '
        'criado; escolhido, segue', (t) async {
      final world = _World(yards: ambos);
      await _abrir(t, world, tela);
      await _preencher(t);
      await _tocarCriar(t);
      expect(await world.actions, isEmpty);
      expect(find.text('Escolha o pátio'), findsWidgets);
      expect(find.text('Detalhe da OS'), findsNothing);

      await _escolher(t, patioLeste);
      await _tocarCriar(t);
      expect((await world.actions).single.payload['yard_id'], patioLeste.id);
    });

    testWidgets('D3 sem pátio liberado: diz o que fazer e não cria', (t) async {
      final world = _World(yards: const []);
      await _abrir(t, world, tela);
      expect(
        find.text('Você ainda não tem pátio liberado. Peça ao administrador.'),
        findsOneWidget,
      );
      expect(_ligado(t, _criar), isFalse);
    });

    testWidgets('D4 sem internet: usa os guardados, avisa quando foram '
        'guardados e cria', (t) async {
      final world = _World(offline: true)..guardar(ambos);
      await _abrir(t, world, tela);
      expect(
        find.text(
          'Sem internet. Pátios guardados neste aparelho em 23/12 às 08:50.',
        ),
        findsOneWidget,
      );
      expect(world.api.calls, 0);
      await _preencher(t);
      await _escolher(t, patioNorte);
      await _tocarCriar(t);
      expect((await world.actions).single.payload['yard_id'], patioNorte.id);
    });

    testWidgets('D5 a atualização falhou: usa os guardados e avisa', (t) async {
      final world = _World()..guardar(ambos);
      await _abrir(t, world, tela);
      expect(
        find.text(
          'Não foi possível atualizar. Pátios guardados neste aparelho em '
          '23/12 às 08:50.',
        ),
        findsOneWidget,
      );
      expect(_dropdown, findsOneWidget);
    });

    testWidgets('D6 (CA-F4-3) sem lista nenhuma: avisa e guarda a OS sem '
        'pátio', (t) async {
      final world = _World(offline: true);
      await _abrir(t, world, tela);
      expect(
        find.text(
          'Os seus pátios ainda não estão neste aparelho. O pátio será pedido '
          'no envio.',
        ),
        findsOneWidget,
      );
      await _preencher(t);
      await _tocarCriar(t);
      expect(
        (await world.actions).single.payload.containsKey('yard_id'),
        isFalse,
      );
      expect(find.text('Detalhe da OS'), findsOneWidget);
    });

    testWidgets('D8 "Tentar de novo" traz a lista sem perder o que foi '
        'digitado', (t) async {
      final world = _World();
      await _abrir(t, world, tela);
      await _preencher(t);
      world.api.yards = const [patioNorte];
      await t.ensureVisible(find.text('Tentar de novo'));
      await t.tap(find.text('Tentar de novo'));
      await t.pumpAndSettle();
      expect(find.text('Pátio Norte'), findsOneWidget);
      expect(find.text('Cliente Exemplo'), findsOneWidget);
    });

    testWidgets('D9 o servidor diz que a pessoa não pode criar OS', (t) async {
      final world = _World()..guardar(ambos);
      world.api.error = const ApiForbiddenError();
      await _abrir(t, world, tela);
      expect(
        find.byKey(const Key('work-order-yard-forbidden')),
        findsOneWidget,
      );
      expect(_ligado(t, _criar), isFalse);
    });

    testWidgets('D7 o pátio escolhido saiu da lista na atualização: a escolha '
        'cai e o campo cobra outra', (t) async {
      final world = _World()..guardar(ambos);
      await _abrir(t, world, tela);
      await _preencher(t);
      await _escolher(t, patioLeste);
      world.api.yards = const [
        patioNorte,
        WorkOrderYardOption(id: 'yard-oeste', name: 'Pátio Oeste'),
      ];
      await t.ensureVisible(find.text('Atualizar'));
      await t.tap(find.text('Atualizar'));
      await t.pumpAndSettle();
      expect(find.text('Pátio Leste'), findsNothing);
      await _tocarCriar(t);
      expect(await world.actions, isEmpty);
    });
  });

  group('F a criação de OS que o servidor não tem nunca some do aparelho', () {
    /// Aplicativo fechado no meio do envio: a volta marca a criação como conflito, sem OS no servidor.
    Future<(PatioDevice, String)> interrompida() async {
      final device = await _device(PatioServer({patioNorte.id}));
      await device.criar(patioNorte);
      final action = await device.acao();
      await device.queue.update(action.copyWith(status: SyncStatus.syncing));
      await device.reopen();
      await SyncQueueReclaimService(
        queue: device.queue,
        expenseChannelOff: () => false,
      ).reclaimTenant(patioTenant);
      expect((await device.acao()).status, SyncStatus.conflict);
      return (device, action.clientActionId);
    }

    test('F1 aceitar a versão do servidor não faz a OS sumir na leitura '
        'seguinte', () async {
      final device = await _device(PatioServer({patioNorte.id, patioLeste.id}));
      await device.criar(null);
      await device.enviar();
      expect((await device.os()).syncStatus, SyncStatus.conflict);
      await device.queue.update(
        resolveConflictAction(await device.acao(), ConflictChoice.useServer),
      );
      await device.reabrirELerDoServidor();
      expect(
        await device.store.loadWorkOrders(),
        hasLength(1),
        reason: 'a OS sumiu do aparelho',
      );
    });

    test('F2 reenviar manda a mesma ação, e nasce uma OS só', () async {
      final (device, id) = await interrompida();
      await device.queue.update(
        resolveConflictAction(await device.acao(), ConflictChoice.keepMine),
      );
      expect((await device.acao()).clientActionId, id);
      await device.enviar();
      expect(device.server.orders, hasLength(1));
      expect((await device.os()).serverId, 'os-1');
    });

    testWidgets('F5 Sincronização: tocar no que o cartão oferece não faz a OS '
        'sumir, e só há "Enviar de novo"', (t) async {
      final world = _World();
      await world.comConflito(code: 'SYNC_INTERRUPTED');
      await _abrir(t, world, const SyncScreen());
      final gestor = find.text('Versão do gestor');
      final oferecia = gestor.evaluate().isNotEmpty;
      if (oferecia) {
        await t.tap(gestor);
        await t.pump(const Duration(milliseconds: 50));
        await t.pump(const Duration(milliseconds: 50));
      }
      await WorkOrderRepository(
        session: patioSession,
        syncQueue: world.queue,
        actionFactory: SyncActionFactory(),
        localStore: world.store,
        remoteApi: const _NenhumaOsNoServidor(),
        allowSeedOrders: false,
      ).refresh();
      expect(
        await world.store.loadWorkOrders(),
        hasLength(1),
        reason: 'a OS sumiu do aparelho',
      );
      expect(oferecia, isFalse);

      await t.tap(find.text('Enviar de novo'));
      await t.pump(const Duration(milliseconds: 50));
      await t.pump(const Duration(milliseconds: 50));
      final action = (await world.actions).single;
      expect(action.status, SyncStatus.pending);
      expect(action.clientActionId, 'acao-1');
    });

    test('F3 chamada direta: a criação sem OS no servidor não vira '
        '"sincronizada"', () {
      for (final extra in <Map<String, Object?>>[
        {},
        {'result_ref': ' '},
        {'result_ref': 'wo-local-9'},
      ]) {
        final action = patioConflict(
          code: 'idempotency_payload_mismatch',
          extra: extra,
        );
        expect(
          resolveConflictAction(action, ConflictChoice.useServer),
          same(action),
        );
      }
      expect(
        resolveConflictAction(
          patioConflict(extra: {'result_ref': 'os-9'}),
          ConflictChoice.useServer,
        ).status,
        SyncStatus.synced,
      );
    });

    test('F4 detalhe da OS: "Aceitar servidor" recusa e nada muda', () async {
      final (device, _) = await interrompida();
      final before = await device.acao();
      await expectLater(
        device.conflicts.resolve(
          tenantId: patioTenant,
          localId: (await device.os()).localId,
          resolution: WorkOrderConflictResolution.acceptServer,
        ),
        throwsStateError,
      );
      expect(await device.acao(), before);
    });
  });

  group('Conflito', () {
    testWidgets('E1 Sincronização: a única saída é escolher o pátio; a mesma '
        'ação volta à fila e o envio começa', (t) async {
      final world = _World(yards: ambos);
      await world.comConflito(code: 'yard_not_available');
      await _abrir(t, world, const SyncScreen());
      expect(find.text('Minha versão'), findsNothing);
      expect(find.text('Versão do gestor'), findsNothing);
      expect(
        find.text(
          'Remoção na avenida · Cliente Exemplo. O pátio "Pátio Fechado" não '
          'está disponível para você. Escolha outro.',
        ),
        findsOneWidget,
      );

      await t.tap(find.text('Escolher o pátio'));
      await t.pumpAndSettle();
      final enviar = find.byKey(const Key('work-order-yard-confirm'));
      expect(_ligado(t, enviar), isFalse);
      await _escolher(t, patioLeste);
      await t.tap(enviar);
      await t.pumpAndSettle();

      final action = (await world.actions).single;
      expect(action.clientActionId, 'acao-1');
      expect(action.status, SyncStatus.pending);
      expect(action.payload['yard_id'], patioLeste.id);
      expect(world.sync.calls, 1);
      expect(
        find.byKey(const Key('conflict-choose-yard-acao-1')),
        findsNothing,
      );
    });

    testWidgets('E2 Cancelar não muda nada', (t) async {
      final world = _World(yards: ambos);
      await world.comConflito();
      final before = await world.actions;
      await _abrir(t, world, const SyncScreen());
      await t.tap(find.text('Escolher o pátio'));
      await t.pumpAndSettle();
      await t.tap(find.text('Cancelar'));
      await t.pumpAndSettle();
      expect(await world.actions, before);
      expect(world.sync.calls, 0);
    });

    testWidgets('E3 detalhe da OS, sem internet: escolhe entre os guardados e '
        'a OS espera a conexão', (t) async {
      final world = _World(offline: true)..guardar(const [patioNorte]);
      await world.comConflito();
      await _abrir(
        t,
        world,
        Scaffold(
          body: WorkOrderConflictResolutionPanel(
            workOrder: world.orders.workOrders.single,
            repository: world.orders,
          ),
        ),
      );
      expect(find.text('Manter local e tentar novamente'), findsNothing);
      await t.tap(find.byKey(const Key('work-order-yard-choose')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('work-order-yard-single')), findsOneWidget);
      await t.tap(find.byKey(const Key('work-order-yard-confirm')));
      await t.pumpAndSettle();
      expect((await world.actions).single.status, SyncStatus.pending);
      expect(world.orders.workOrders.single.syncStatus, SyncStatus.pending);
      expect(world.sync.calls, 0);
      expect(
        find.text('Pátio guardado. A OS segue quando a internet voltar.'),
        findsOneWidget,
      );
    });
  });

  group('capturas', () {
    final skip = capturasDir == null;
    final estados = <String, _World Function()>{
      'um': () => _World(yards: const [patioNorte]),
      'varios': () => _World(yards: ambos),
      'nenhum': () => _World(yards: const []),
      'sem-internet': () => _World(offline: true)..guardar(ambos),
      'indisponivel': _World.new,
    };
    for (final tema in AppThemeMode.values) {
      for (final MapEntry(key: nome, value: mundo) in estados.entries) {
        testWidgets('nova-os-$nome-${tema.name}', skip: skip, (t) async {
          await _abrir(t, mundo(), tela, theme: temaDe(tema));
          await capturar(t, 'nova-os-$nome-${tema.name}');
        });
      }
      testWidgets('conflito-${tema.name}', skip: skip, (t) async {
        final world = _World(yards: ambos);
        await world.comConflito(code: 'yard_not_available');
        await _abrir(t, world, const SyncScreen(), theme: temaDe(tema));
        await capturar(t, 'conflito-lista-${tema.name}');
        await t.tap(find.text('Escolher o pátio'));
        await t.pumpAndSettle();
        await capturar(t, 'conflito-escolher-${tema.name}');
      });
      testWidgets('reenviar-${tema.name}', skip: skip, (t) async {
        final world = _World();
        await world.comConflito(code: 'SYNC_INTERRUPTED');
        await _abrir(t, world, const SyncScreen(), theme: temaDe(tema));
        await capturar(t, 'conflito-reenviar-${tema.name}');
      });
    }
  });
}
