// B-LEG-M02-03c — a lista de custódias do pátio (entrada da vistoria sem OS).
//
// T-18 o layout único (cartões) + estados obrigatórios (§7) + alvo 44 px + portão de
// localização (M-10). T-19 o cliente Dio chama a lista certa e lê os campos
// novos (M-18). T-20 "Aguardando envio" local vale acima do servidor e atualizar
// não perde nada (M-16/M-17). T-21 a lista pede status=ACTIVE_CUSTODY uma vez e
// a situação segue a Q-03C-SITUACAO (M-24). T-24 a criação é persistida ANTES
// de navegar (R-03c-ENFILEIRA, M-30). T-25 a run concluída órfã recupera a
// criação sem duplicar (M-31). T-22 (atalho G6) vive em bmobile_gate_chave_test.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/modules/module_resolver.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_attachment_upload.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_process_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_navigation.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/yard_processes_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/erp_components.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../../support/location_gate_test_support.dart';

// ── sessão e itens ──────────────────────────────────────────────────────────

BootstrapSession _yardSession({bool read = true, bool create = true}) =>
    BootstrapSession(
      activeTenant: devBootstrapSession.activeTenant,
      user: devBootstrapSession.user,
      enabledModules: const [
        EnabledModule(id: 'patios', title: 'Pátios', route: '/yard-processes'),
        EnabledModule(
          id: 'tenant_checklist',
          title: 'Checklists',
          route: '/checklists',
        ),
      ],
      permissions: PermissionSet({
        if (read) 'impound:read',
        if (create) 'impound:yard_checklist_create',
        'checklist_runs:read',
        'checklist_runs:update',
      }),
    );

YardProcessItem _item(
  String id, {
  String? plate,
  String type = 'TRUCK',
  String? status,
  String? yardName,
  String? branchName,
  String? uopName,
}) => YardProcessItem(
  processId: id,
  status: 'ACTIVE_CUSTODY',
  vehiclePlate: plate ?? 'EXM$id',
  vehicleInspectionType: type,
  yardName: yardName,
  branchName: branchName,
  uopName: uopName,
  entryInspectionStatus: status,
  enteredAt: DateTime.utc(2026, 12, 12, 8, 42),
);

// ── API fake da lista + disponibilidade + criação ───────────────────────────

class _YardCall {
  _YardCall(this.status, this.entry, this.search, this.limit, this.offset);
  final String? status;
  final List<String>? entry;
  final String? search;
  final int limit;
  final int offset;
}

class _YardListRemote extends PendingBackendChecklistRemoteApi
    implements YardChecklistRemoteApi {
  _YardListRemote(this.processes);

  List<YardProcessItem> processes;
  bool offline = false;
  Completer<void>? hold;
  bool createOffline = false;
  String? createdId;
  final List<_YardCall> calls = [];
  final List<String> createdProcesses = [];
  int availabilityGets = 0;

  @override
  Future<YardProcessPage> fetchYardProcesses({
    String? status,
    List<String>? entryInspectionStatuses,
    String? search,
    int limit = 20,
    int offset = 0,
  }) async {
    calls.add(
      _YardCall(status, entryInspectionStatuses, search, limit, offset),
    );
    if (hold != null) await hold!.future;
    if (offline) throw const ApiNetworkError();
    var matched = processes;
    if (entryInspectionStatuses != null) {
      matched = matched
          .where(
            (p) => entryInspectionStatuses.contains(
              p.entryInspectionStatus ?? 'none',
            ),
          )
          .toList();
    }
    if (search != null && search.trim().isNotEmpty) {
      final q = search.trim().toUpperCase();
      matched = matched
          .where((p) => (p.vehiclePlate ?? '').toUpperCase().contains(q))
          .toList();
    }
    return YardProcessPage(
      items: matched.skip(offset).take(limit).toList(),
      total: matched.length,
      limit: limit,
      offset: offset,
    );
  }

  @override
  Future<YardChecklistAvailability> fetchYardAvailability(
    String processId,
  ) async {
    availabilityGets++;
    if (offline) throw const ApiNetworkError();
    return YardChecklistAvailability(
      processId: processId,
      template: const MobileChecklistTemplate(
        id: 'truck-template',
        tenantId: '',
        title: 'Vistoria de caminhão',
        isRequired: false,
        schemaVersion: '2',
        status: 'active',
      ),
      schema: const MobileChecklistSchema(
        id: 'truck-template',
        checklistId: 'truck-template',
        version: '2',
        title: 'Vistoria de caminhão',
        fields: [],
      ),
    );
  }

  @override
  Future<String> createYardRun({
    required String processId,
    required String clientActionId,
  }) async {
    createdProcesses.add(processId);
    if (createOffline) throw const ApiTimeoutError();
    return createdId ?? 'server-yard-run';
  }
}

class _FixedNetwork extends NetworkStatusNotifier {
  _FixedNetwork(this._status);
  final NetworkStatus _status;
  @override
  NetworkStatus build() => _status;
}

ChecklistRepository _repo(_YardListRemote remote, {EvidenceBlobStore? blobs}) =>
    ChecklistRepository(
      session: devBootstrapSession,
      syncQueue: InMemorySyncQueueRepository(),
      actionFactory: SyncActionFactory(),
      localStore: InMemoryChecklistLocalStore(),
      remoteApi: remote,
      blobStore: blobs,
    );

Future<GoRouter> _pumpList(
  WidgetTester tester, {
  required ChecklistRepository repo,
  NetworkStatus network = NetworkStatus.online,
  BootstrapSession? session,
  ThemeData? theme,
}) async {
  final router = GoRouter(
    initialLocation: '/yard-processes',
    routes: [
      GoRoute(
        path: '/',
        builder: (_, _) => const Scaffold(body: Text('início')),
      ),
      GoRoute(
        path: '/yard-processes',
        builder: (_, _) => const YardProcessesScreen(),
      ),
      GoRoute(
        path: '/checklists/:checklistId/run',
        builder: (_, _) => const Scaffold(body: Text('marcador da vistoria')),
      ),
      GoRoute(
        path: '/sync',
        builder: (_, _) => const Scaffold(body: Text('sync')),
      ),
    ],
  );
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        bootstrapSessionProvider.overrideWith(
          (_) async => session ?? _yardSession(),
        ),
        checklistRepositoryProvider.overrideWithValue(repo),
        networkStatusProvider.overrideWith(() => _FixedNetwork(network)),
      ],
      child: MaterialApp.router(theme: theme, routerConfig: router),
    ),
  );
  await tester.pumpAndSettle();
  return router;
}

void main() {
  // E-03c-NAV (M-32/M-33) — a entrada Pátios do menu usa o MESMO predicado da
  // rota GET /api/v1/mobile/yard-processes (impound:read). Sem a chave, a
  // entrada fica OCULTA (D-DONO-1312-SEM-PERMISSAO-NAO-APARECE); o atalho do
  // Início para os 9 papéis vive no T1 do bmobile_gate_chave_test.
  group('E-03c-NAV · o menu Pátios usa o predicado da rota (M-32/M-33)', () {
    Map<String, dynamic> bootstrapComPatios(List<String> permissions) => {
      'data': {
        'tenant': {'id': 't-nav', 'name': 'Organização Teste'},
        'user': {'id': 'u-nav', 'email': 'field_technician@exemplo.test'},
        'roles': ['field_technician'],
        'permissions': permissions,
        'modules': [
          {'key': 'patios', 'enabled': true},
        ],
        'feature_flags': <String, dynamic>{},
      },
    };

    test('o parser entrega patios com título, rota e impound:read', () {
      final sessao = bootstrapSessionFromJson(
        bootstrapComPatios(['impound:read']),
      );
      expect(
        sessao.enabledModules,
        contains(
          const EnabledModule(
            id: 'patios',
            title: 'Pátios',
            route: '/yard-processes',
            requiredPermissions: ['impound:read'],
          ),
        ),
      );
    });

    test('sem impound:read a entrada Pátios fica OCULTA no menu', () {
      final sessao = bootstrapSessionFromJson(
        bootstrapComPatios(['checklist_runs:read']),
      );
      final visiveis = const ModuleResolver(
        PermissionResolver(),
      ).visibleModules(sessao);
      expect(visiveis.map((m) => m.id), isNot(contains('patios')));
    });

    test('para os 9 papéis da fixture, menu Pátios == veredito G6 da rota', () {
      final fixture =
          jsonDecode(
                File(
                  'test/fixtures/mobile_gate_matrix.json',
                ).readAsStringSync(),
              )
              as Map<String, dynamic>;
      final papeis = fixture['papeis'] as Map<String, dynamic>;
      for (final papel in papeis.keys) {
        final celula = papeis[papel] as Map<String, dynamic>;
        final sessao = bootstrapSessionFromJson({'data': celula['bootstrap']});
        final visiveis = const ModuleResolver(
          PermissionResolver(),
        ).visibleModules(sessao);
        final libera = (celula['libera'] as Map<String, dynamic>)['G6'] as bool;
        expect(
          visiveis.map((m) => m.id).contains('patios'),
          libera,
          reason: 'papel $papel',
        );
      }
    });
  });

  group('T-18 · a lista de pátio entrega os cartões e os estados', () {
    List<YardProcessItem> processes() => [
      _item(
        '1',
        plate: 'EXM3C67',
        type: 'MOTORCYCLE',
        yardName: 'Pátio Central',
        branchName: 'Setor M',
        uopName: 'UOP Norte',
      ),
      _item('2', plate: 'EXM9J90', type: 'CAR', status: 'in_progress'),
    ];

    testWidgets('os cartões mostram nomes e Sem cadastro', (tester) async {
      await _pumpList(tester, repo: _repo(_YardListRemote(processes())));
      expect(find.text('EXM3C67'), findsWidgets);
      expect(find.text('EXM9J90'), findsWidgets);
      expect(find.textContaining('Sem cadastro'), findsWidgets);
      expect(find.textContaining('Pátio Central'), findsWidgets);
    });

    // "aparência B mostra a linha mínima pela placa" e "aparência C abre o
    // detalhe da linha": substituídos por este arquivo:"os cartões mostram
    // nomes e Sem cadastro" (layout único, B-APP-TEMAS).

    testWidgets('loading mostra o esqueleto enquanto a página não chega', (
      tester,
    ) async {
      final slow = _YardListRemote(processes())..hold = Completer<void>();
      await _pumpList(tester, repo: _repo(slow));
      expect(find.byType(MobileSkeletonList), findsOneWidget);
      slow.hold!.complete();
      await tester.pumpAndSettle();
      expect(find.text('EXM3C67'), findsWidgets);
    });

    testWidgets('vazio mostra Nenhum veículo para vistoriar', (tester) async {
      await _pumpList(tester, repo: _repo(_YardListRemote([])));
      expect(find.text('Nenhum veículo para vistoriar'), findsOneWidget);
    });

    testWidgets('erro sem cache mostra a mensagem fixa e Tentar de novo', (
      tester,
    ) async {
      final erro = _YardListRemote(processes())..offline = true;
      await _pumpList(tester, repo: _repo(erro));
      expect(
        find.text(
          'Não conseguimos buscar as custódias do pátio. Verifique a conexão e tente de novo.',
        ),
        findsOneWidget,
      );
      expect(find.text('Tentar de novo'), findsOneWidget);
    });

    testWidgets('sem G6 mostra Acesso não permitido', (tester) async {
      await _pumpList(
        tester,
        repo: _repo(_YardListRemote(processes())),
        session: _yardSession(read: false),
      );
      expect(find.byType(PermissionBlockedState), findsOneWidget);
      expect(find.text('Acesso não permitido'), findsOneWidget);
    });

    testWidgets(
      'offline sem cache mostra estado offline e atalho do aparelho',
      (tester) async {
        final remote = _YardListRemote(processes())..offline = true;
        await _pumpList(
          tester,
          repo: _repo(remote),
          network: NetworkStatus.offline,
        );
        expect(find.byType(OfflineState), findsOneWidget);
        expect(find.text('Ver vistorias no aparelho'), findsOneWidget);
      },
    );

    testWidgets('desatualizado mantém a última página com a faixa', (
      tester,
    ) async {
      final staleRemote = _YardListRemote(processes());
      await _pumpList(tester, repo: _repo(staleRemote));
      expect(find.text('EXM3C67'), findsWidgets);
      staleRemote.offline = true;
      await tester.tap(find.byTooltip('Atualizar'));
      await tester.pumpAndSettle();
      expect(find.text('EXM3C67'), findsWidgets);
      expect(find.byType(StaleDataBanner), findsOneWidget);
    });

    testWidgets('o cartão tem alvo de toque de 44 px', (tester) async {
      await _pumpList(tester, repo: _repo(_YardListRemote(processes())));
      final size = tester.getSize(find.byKey(const Key('yard-card-1')));
      expect(size.height, greaterThanOrEqualTo(44));
    });
  });

  // B-APP-TEMAS (T-08) — os estados obrigatórios da Vistoria sem OS nos três
  // temas: esqueleto, vazio, erro, acesso não permitido, offline e
  // desatualizado, pela chave/semântica e pelo texto.
  for (final mode in AppThemeMode.values) {
    testWidgets('T-08 · ${mode.label}: os estados da lista de pátio', (
      tester,
    ) async {
      final tema = switch (mode) {
        AppThemeMode.light => ErpMobileTheme.light(),
        AppThemeMode.dark => ErpMobileTheme.dark(),
        AppThemeMode.highContrast => ErpMobileTheme.highContrast(),
      };
      List<YardProcessItem> processes() => [_item('1', plate: 'EXM3C67')];
      Future<void> limpar() => tester.pumpWidget(const SizedBox.shrink());

      final slow = _YardListRemote(processes())..hold = Completer<void>();
      await _pumpList(tester, repo: _repo(slow), theme: tema);
      expect(find.byType(MobileSkeletonList), findsOneWidget);
      slow.hold!.complete();
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('yard-card-1')), findsOneWidget);

      await limpar();
      await _pumpList(tester, repo: _repo(_YardListRemote([])), theme: tema);
      expect(find.text('Nenhum veículo para vistoriar'), findsOneWidget);

      await limpar();
      await _pumpList(
        tester,
        repo: _repo(_YardListRemote(processes())..offline = true),
        theme: tema,
      );
      expect(find.text('Tentar de novo'), findsOneWidget);

      await limpar();
      await _pumpList(
        tester,
        repo: _repo(_YardListRemote(processes())),
        session: _yardSession(read: false),
        theme: tema,
      );
      expect(find.byType(PermissionBlockedState), findsOneWidget);
      expect(find.text('Acesso não permitido'), findsOneWidget);

      await limpar();
      await _pumpList(
        tester,
        repo: _repo(_YardListRemote(processes())..offline = true),
        network: NetworkStatus.offline,
        theme: tema,
      );
      expect(find.byType(OfflineState), findsOneWidget);

      await limpar();
      final stale = _YardListRemote(processes());
      await _pumpList(tester, repo: _repo(stale), theme: tema);
      stale.offline = true;
      await tester.tap(find.byTooltip('Atualizar'));
      await tester.pumpAndSettle();
      expect(find.byType(StaleDataBanner), findsOneWidget);
      expect(find.byKey(const Key('yard-card-1')), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('T-18 · sem localização a lista cai no portão de localização', (
    tester,
  ) async {
    final world = GateWorld();
    world.signIn();
    final container = await pumpGateApp(tester, world);
    await gateGo(tester, container, '/yard-processes');
    expect(gateRoute(container), '/location-gate');
  });

  test('T-19 · o cliente chama a lista certa e lê os campos novos', () async {
    final adapter = _ListAdapter();
    final dio = Dio()..httpClientAdapter = adapter;
    final api = DioChecklistRemoteApi(dio);
    final page = await api.fetchYardProcesses(
      status: kYardListProcessStatus,
      entryInspectionStatuses: ['none'],
      search: 'EXM',
      limit: 20,
      offset: 0,
    );
    expect(adapter.path, '/api/v1/mobile/yard-processes');
    expect(adapter.query['status'], 'ACTIVE_CUSTODY');
    expect(adapter.query['entry_inspection_status'], 'none');
    expect(adapter.query['search'], 'EXM');
    expect(adapter.query['limit'], '20');
    expect(adapter.query['offset'], '0');
    expect(page.total, 1);
    final item = page.items.single;
    expect(item.processId, 'p-1');
    expect(item.yardName, 'Pátio Central');
    expect(item.branchLabel, 'Setor M');
    expect(item.uopLabel, 'UOP Norte');
    expect(item.entryInspectionStatus, 'none');
    // Campo null não quebra: o segundo item vem sem nomes e sem situação.
    final nullItem = YardProcessItem.fromJson({
      'process_id': 'p-2',
      'vehicle_plate': null,
      'yard_name': null,
      'branch_name': null,
      'uop_name': null,
      'entry_inspection_status': null,
    });
    expect(nullItem.yardLabel, 'Sem cadastro');
    expect(nullItem.branchLabel, 'Sem cadastro');
    expect(nullItem.situation, YardEntrySituation.aVistoriar);
  });

  test(
    'T-20 · aguardando envio vale acima do servidor e a atualização não perde nada',
    () async {
      final tenant = devBootstrapSession.activeTenant.tenantId;
      final remote = _YardListRemote([_item('p-1'), _item('p-2')]);
      final store = InMemoryChecklistLocalStore();
      final queue = InMemorySyncQueueRepository();
      final repo = ChecklistRepository(
        session: devBootstrapSession,
        syncQueue: queue,
        actionFactory: SyncActionFactory(),
        localStore: store,
        remoteApi: remote,
      );
      // p-1 tem run local com criação pendente; p-2 não.
      await repo.prepareYardEntryRun('p-1');
      final page = await repo.listYardProcesses(status: kYardListProcessStatus);
      final p1 = page.items.firstWhere((i) => i.processId == 'p-1');
      final p2 = page.items.firstWhere((i) => i.processId == 'p-2');
      expect(p1.awaitingSend, isTrue);
      expect(p1.situationLabel, kYardAwaitingSendLabel);
      expect(p2.awaitingSend, isFalse);
      expect(page.localPendingProcessCount, 1);

      final runsBefore = await store.loadRunsForWorkOrder('p-1');
      final queueBefore = await queue.actionsForTenant(tenant);
      // Atualizar de novo não apaga run nem fila.
      await repo.listYardProcesses(status: kYardListProcessStatus);
      expect(await store.loadRunsForWorkOrder('p-1'), runsBefore);
      expect((await queue.actionsForTenant(tenant)).length, queueBefore.length);

      // Outro ator (userId diferente) não vê a marca do dono.
      final otherSession = BootstrapSession(
        activeTenant: devBootstrapSession.activeTenant,
        user: const AuthenticatedUser(
          userId: 'outro-usuario',
          email: 'outro@tenant.demo',
          tenantRole: 'field_technician',
          tenantRoles: ['field_technician'],
          scope: 'tenant',
        ),
        enabledModules: devBootstrapSession.enabledModules,
        permissions: devBootstrapSession.permissions,
      );
      final otherRepo = ChecklistRepository(
        session: otherSession,
        syncQueue: queue,
        actionFactory: SyncActionFactory(),
        localStore: store,
        remoteApi: remote,
      );
      final otherPage = await otherRepo.listYardProcesses(
        status: kYardListProcessStatus,
      );
      expect(
        otherPage.items.every((i) => !i.awaitingSend),
        isTrue,
        reason: 'a marca é do ator/organização, não de todos',
      );
    },
  );

  // "T-21 · os blocos da opção C seguem a Q-03C-SITUACAO": os blocos de
  // totais eram só da opção C e saíram com ela (B-APP-TEMAS). Substituído por
  // este caso, que mantém a Q-03C-STATUS (um pedido ACTIVE_CUSTODY) e a
  // Q-03C-SITUACAO (pending_acknowledgement é Concluída; cancelled, Cancelada).
  testWidgets('T-21 · a lista pede ACTIVE_CUSTODY e segue a Q-03C-SITUACAO', (
    tester,
  ) async {
    final processes = [
      _item('a', plate: 'EXM0A01'),
      _item('b', plate: 'EXM0B02', status: 'in_progress'),
      _item('c', plate: 'EXM0C03', status: 'completed'),
      _item('d', plate: 'EXM0D04', status: 'completed_with_divergence'),
      _item('e', plate: 'EXM0E05', status: 'pending_acknowledgement'),
      _item('f', plate: 'EXM0F06', status: 'cancelled'),
    ];
    final remote = _YardListRemote(processes);
    await _pumpList(tester, repo: _repo(remote));

    expect(remote.calls, isNotEmpty);
    for (final call in remote.calls) {
      expect(call.status, kYardListProcessStatus);
    }
    expect(remote.calls[0].entry, isNull);

    expect(find.text('Concluída'), findsWidgets);
    // O cartão da cancelada fica abaixo da dobra (lista preguiçosa); a regra
    // é conferida no modelo que o cartão desenha.
    expect(situationFromStatus('cancelled'), YardEntrySituation.cancelada);
    expect(YardEntrySituation.cancelada.label, 'Cancelada');
    expect(
      situationFromStatus('pending_acknowledgement'),
      YardEntrySituation.concluida,
    );
    expect(entryInspectionFilterFor(YardEntrySituation.concluida), [
      'completed',
      'completed_with_divergence',
      'pending_acknowledgement',
    ]);
  });

  testWidgets('T-24 · a criação é persistida na fila ANTES de navegar', (
    tester,
  ) async {
    final tenant = devBootstrapSession.activeTenant.tenantId;
    final remote = _YardListRemote([_item('p-1', plate: 'EXM3C67')]);
    final queue = InMemorySyncQueueRepository();
    final repo = ChecklistRepository(
      session: devBootstrapSession,
      syncQueue: queue,
      actionFactory: SyncActionFactory(),
      localStore: InMemoryChecklistLocalStore(),
      remoteApi: remote,
    );
    final router = await _pumpList(tester, repo: repo);
    // Toca o cartão (vistoriar).
    await tester.tap(find.byKey(const Key('yard-card-p-1')));
    await tester.pumpAndSettle();

    // A ação de criação existe e a navegação foi para a run yardEntry.
    final actions = await queue.actionsForTenant(tenant);
    final create = actions.where((a) => a.type == 'checklist.yard_run_create');
    expect(create, isNotEmpty, reason: 'criação antes de navegar');
    expect(create.first.payload['process_id'], 'p-1');
    expect(create.first.payload['phase'], 'entry');
    expect(
      router.routerDelegate.currentConfiguration.uri.toString(),
      checklistRunLocation(
        checklistId: 'truck-template',
        workOrderId: 'p-1',
        kind: MobileChecklistRunKind.yardEntry,
      ),
    );
  });

  test(
    'T-24 · fluxo completo: criar, responder, foto, concluir, replay e stored',
    () async {
      final tenant = devBootstrapSession.activeTenant.tenantId;
      final remote = _YardListRemote([_item('p-1')]);
      final store = InMemoryChecklistLocalStore();
      final queue = InMemorySyncQueueRepository();
      final blobs = InMemoryEvidenceBlobStore();
      final repo = ChecklistRepository(
        session: devBootstrapSession,
        syncQueue: queue,
        actionFactory: SyncActionFactory(),
        localStore: store,
        remoteApi: remote,
        blobStore: blobs,
      );
      final run = await repo.prepareYardEntryRun('p-1');
      expect(run.kind, MobileChecklistRunKind.yardEntry);
      expect(run.workOrderId, 'p-1');
      expect(run.serverId, isNull);
      await repo.saveAnswer(
        runId: run.localId,
        answer: MobileChecklistAnswer(
          fieldId: 'km',
          numberValue: 12345,
          answeredAt: DateTime.utc(2026, 12, 12),
        ),
      );
      final att = await repo.addAttachment(
        runId: run.localId,
        fieldId: 'photo-1',
        fileName: 'foto.jpg',
        mimeType: 'image/jpeg',
        bytes: Uint8List.fromList([1, 2, 3]),
      );
      final blobRef = att.localBlobRef!;
      const schema = MobileChecklistSchema(
        id: 'truck-template',
        checklistId: 'truck-template',
        version: '2',
        title: 'Vistoria de caminhão',
        fields: [],
      );
      await repo.completeRun(runId: run.localId, schema: schema);

      // A criação vai primeiro e carimba o serverId nas dependentes.
      await repo.downloadPendingRuns();
      final saved = (await store.loadRun(run.localId))!;
      expect(saved.serverId, 'server-yard-run');
      expect(remote.createdProcesses, ['p-1']);

      // O replay entrega resposta/foto/complete com o codec real.
      final batch = CaptureChecklistBatchApi(
        (actions) => [
          for (final a in actions)
            SyncActionResult(
              clientActionId: a.clientActionId,
              status: 'processed',
              resultRef: 'srv-${a.type}',
            ),
        ],
      );
      final replay = ChecklistSyncReplayService(
        queue: queue,
        api: batch,
        supportedActionTypes: backendChecklistActionTypes,
        extraEligibility: checklistActionReadyForBackend,
      );
      await replay.replayTenant(tenant);
      final sentTypes = (batch.captured ?? []).map((a) => a.type).toSet();
      expect(sentTypes, contains(ChecklistSyncActionTypes.answerUpsert));
      expect(sentTypes, contains(ChecklistSyncActionTypes.runComplete));

      // O blob só sai em stored.
      final uploadApi = _UploadApi();
      final uploader = ChecklistAttachmentUploadService(
        store: store,
        blobStore: blobs,
        api: uploadApi,
      );
      uploadApi.status = 'pending_review';
      await uploader.uploadTenant(tenant);
      expect(await blobs.load(blobRef), isNotNull);
      uploadApi.status = 'stored';
      await uploader.uploadTenant(tenant);
      expect(await blobs.load(blobRef), isNull);
      expect(await queue.pendingForTenant(tenant), isEmpty);
    },
  );

  test(
    'T-24 · offline com cache enfileira sem GET; sem cache não cria run',
    () async {
      final tenant = devBootstrapSession.activeTenant.tenantId;
      // Com cache válido: prepara offline (sem GET), enfileira a criação e devolve
      // a run (a tela navega depois do await).
      final remote = _YardListRemote([_item('p-1')]);
      final queue = InMemorySyncQueueRepository();
      final repo = ChecklistRepository(
        session: devBootstrapSession,
        syncQueue: queue,
        actionFactory: SyncActionFactory(),
        localStore: InMemoryChecklistLocalStore(),
        remoteApi: remote,
      );
      final cached = await repo.cacheYardAvailability('p-1');
      remote.offline = true;
      final run = await repo.prepareYardEntryRun('p-1');
      expect(
        run.localId,
        cached.localId,
        reason: 'offline usa a run já gravada',
      );
      expect(run.workOrderId, 'p-1');
      expect(
        (await queue.actionsForTenant(
          tenant,
        )).where((a) => a.type == 'checklist.yard_run_create'),
        isNotEmpty,
      );

      // Sem cache: não cria run vazia nem enfileira; lança erro de rede.
      final remote2 = _YardListRemote([_item('p-9')]);
      final queue2 = InMemorySyncQueueRepository();
      final repo2 = ChecklistRepository(
        session: devBootstrapSession,
        syncQueue: queue2,
        actionFactory: SyncActionFactory(),
        localStore: InMemoryChecklistLocalStore(),
        remoteApi: remote2,
      );
      remote2.offline = true;
      await expectLater(
        repo2.prepareYardEntryRun('p-9'),
        throwsA(isA<ApiError>()),
      );
      expect(await queue2.actionsForTenant(tenant), isEmpty);
    },
  );

  test('T-25 · run concluída órfã recupera a criação sem duplicar', () async {
    final tenant = devBootstrapSession.activeTenant.tenantId;
    final remote = _YardListRemote([_item('p-1')]);
    final store = InMemoryChecklistLocalStore();
    final queue = InMemorySyncQueueRepository();
    final blobs = InMemoryEvidenceBlobStore();
    final repo = ChecklistRepository(
      session: devBootstrapSession,
      syncQueue: queue,
      actionFactory: SyncActionFactory(),
      localStore: store,
      remoteApi: remote,
      blobStore: blobs,
    );
    // Semeia a órfã: cache → resposta → foto → complete, SEM yard_run_create.
    final run = await repo.cacheYardAvailability('p-1');
    await repo.saveAnswer(
      runId: run.localId,
      answer: MobileChecklistAnswer(
        fieldId: 'km',
        numberValue: 999,
        answeredAt: DateTime.utc(2026, 12, 12),
      ),
    );
    final att = await repo.addAttachment(
      runId: run.localId,
      fieldId: 'photo-1',
      fileName: 'foto.jpg',
      mimeType: 'image/jpeg',
      bytes: Uint8List.fromList([9, 9]),
    );
    const schema = MobileChecklistSchema(
      id: 'truck-template',
      checklistId: 'truck-template',
      version: '2',
      title: 'Vistoria de caminhão',
      fields: [],
    );
    await repo.completeRun(runId: run.localId, schema: schema);
    expect(
      (await queue.actionsForTenant(
        tenant,
      )).where((a) => a.type == 'checklist.yard_run_create'),
      isEmpty,
      reason: 'a órfã não tem criação',
    );
    final blobRef = att.localBlobRef!;

    // Preparar de novo recupera a criação com o MESMO local_run_id.
    final again = await repo.prepareYardEntryRun('p-1');
    expect(again.localId, run.localId);
    expect(again.status, MobileChecklistRunStatus.completed);
    final creates = (await queue.actionsForTenant(
      tenant,
    )).where((a) => a.type == 'checklist.yard_run_create');
    expect(creates.length, 1);
    expect(creates.first.payload['local_run_id'], run.localId);
    // Não duplicou run/resposta/foto.
    expect((await store.loadRunsForWorkOrder('p-1')).length, 1);
    expect((await store.loadRun(run.localId))!.answers.length, 1);
    expect(await blobs.load(blobRef), isNotNull);

    // A criação baixa o serverId e o replay entrega as dependentes.
    await repo.downloadPendingRuns();
    expect((await store.loadRun(run.localId))!.serverId, 'server-yard-run');
    final batch = CaptureChecklistBatchApi(
      (actions) => [
        for (final a in actions)
          SyncActionResult(
            clientActionId: a.clientActionId,
            status: 'processed',
          ),
      ],
    );
    await ChecklistSyncReplayService(
      queue: queue,
      api: batch,
      supportedActionTypes: backendChecklistActionTypes,
      extraEligibility: checklistActionReadyForBackend,
    ).replayTenant(tenant);
    final uploadApi = _UploadApi()..status = 'stored';
    await ChecklistAttachmentUploadService(
      store: store,
      blobStore: blobs,
      api: uploadApi,
    ).uploadTenant(tenant);
    expect(await blobs.load(blobRef), isNull);
    expect(await queue.pendingForTenant(tenant), isEmpty);

    // Segunda tentativa não duplica a criação.
    await repo.prepareYardEntryRun('p-1');
    expect(
      (await queue.actionsForTenant(
        tenant,
      )).where((a) => a.type == 'checklist.yard_run_create').length,
      1,
    );
  });
}

class _UploadApi implements ChecklistAttachmentUploadApi {
  String status = 'pending_review';
  @override
  Future<ChecklistAttachmentUploadResponse> upload(
    ChecklistAttachmentUploadRequest request,
  ) async => ChecklistAttachmentUploadResponse(
    attachmentId: 'attachment-1',
    status: status,
  );
}

class _ListAdapter implements HttpClientAdapter {
  String path = '';
  Map<String, String> query = {};

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    path = options.path;
    query = options.queryParameters.map((k, v) => MapEntry(k, '$v'));
    return ResponseBody.fromString(
      jsonEncode({
        'data': {
          'items': [
            {
              'process_id': 'p-1',
              'status': 'ACTIVE_CUSTODY',
              'vehicle_plate': 'EXM3C67',
              'vehicle_inspection_type': 'TRUCK',
              'yard_name': 'Pátio Central',
              'branch_name': 'Setor M',
              'uop_name': 'UOP Norte',
              'entry_inspection_status': 'none',
              'entered_at': '2026-12-12T08:42:00.000Z',
            },
          ],
          'pagination': {'limit': 20, 'offset': 0, 'total': 1},
        },
      }),
      200,
      headers: {
        Headers.contentTypeHeader: ['application/json; charset=utf-8'],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}
