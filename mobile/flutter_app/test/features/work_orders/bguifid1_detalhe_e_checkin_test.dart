// B-GUI-FID1 — o detalhe da OS e o check-in fiéis ao desenho aprovado
// (plano-APP-GUINCHO-emenda1 §5.5, F1 a F7; mutações MF1 a MF6). Desde o
// B-APP-TEMAS o layout é um só (A); os casos que corriam as 3 aparências viraram
// um caso cada.
//
// Maquetes aprovadas: `os-detalhe-app-3opcoes.reference.html` e
// `checkin-app-3opcoes.reference.html` (docs/claude-code-handoff/screen-refs/).
//
// F4 e F5 repetem, pelo caminho novo, os valores que a F0 gravou na tela de
// antes (`git show <F0>:…/bguifid1_f0_caracterizacao_test.dart`).
//
// O grupo "capturas" grava os PNGs quando a variável
// `ERP_CAPTURAS_DIR` existe (fora do repositório); sem ela, é pulado.
import 'dart:async';

import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/location/gps_service.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_conflict_resolution_service.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/detalhe_os_view.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_detail_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_execute_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/erp_components.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../../capturas/captura_helper.dart'
    show
        GuinchoChecklistRepository,
        GuinchoRemote,
        GuinchoRemoteApi,
        capturaKey,
        capturar,
        capturasDir,
        fixarTela,
        loadMaterialIcons,
        loadRoboto;
import '../../support/mobile_access_test_support.dart';

const _tenant = 'tenant-fid1';
const _user = 'user-fid1';
const _wo = 'wo-fid1';
const _org = 'Org FID1';
const _modelo = 'cl-modelo-fid1-7f3a';

const _todas = [
  'work_orders:read',
  'work_orders:status',
  'work_orders:update',
  'work_orders:assign',
];

BootstrapSession _session(List<String> perms) => BootstrapSession(
  activeTenant: const TenantContext(tenantId: _tenant, displayName: _org),
  enabledModules: const [],
  permissions: PermissionSet(perms.toSet()),
  user: const AuthenticatedUser(
    userId: _user,
    email: 'guincheiro@fid1.demo',
    tenantRole: 'field_technician',
    tenantRoles: ['field_technician'],
    scope: 'tenant',
  ),
);

WorkOrder _order(
  WorkOrderStatus status, {
  CheckinMode mode = CheckinMode.plate,
  String? tail = '23',
  WorkOrderServiceType? type = WorkOrderServiceType.tow,
  String? phone,
  String? checklistId,
  SyncStatus sync = SyncStatus.synced,
  DateTime? scheduledAt,
  DateTime? arrivedAt,
  WorkOrderPriority priority = WorkOrderPriority.high,
}) => WorkOrder(
  localId: _wo,
  serverId: 'srv-fid1',
  tenantId: _tenant,
  code: 'OS-2891',
  title: 'Reboque leve',
  customerName: 'Indústria Alfa',
  customerPhone: phone,
  serviceAddress: 'Av. Afonso Pena, 2000 — Centro, Belo Horizonte',
  status: status,
  priority: priority,
  syncStatus: sync,
  createdAt: DateTime.utc(2026, 11, 17),
  assignedUserId: _user,
  serviceType: type,
  checkinMode: mode,
  checkinPlateTail: tail,
  checklistId: checklistId,
  scheduledAt: scheduledAt,
  arrivedAt: arrivedAt,
);

/// O que a F0 gravou (a ação de hoje, sem o horário).
Map<String, Object?> _statusAcao(String from, String to, String message) => {
  'type': 'work_order.status_update',
  'local_id': _wo,
  'server_id': 'srv-fid1',
  'new_status': to,
  'previous_status': from,
  'message': message,
};

const _f0NaoFoiPossivel = {
  'type': 'work_order.unable_to_start',
  'local_id': _wo,
  'server_id': 'srv-fid1',
  'reason': 'Cliente ausente no local',
  'note': 'Portão fechado',
  'reported_by_user_id': _user,
};

class _StaleRepo extends WorkOrderRepository {
  _StaleRepo({
    required super.session,
    required super.syncQueue,
    required super.actionFactory,
    required super.localStore,
    super.seedWorkOrders,
  });

  @override
  String? get lastPullError => 'Falha ao atualizar.';
}

class _Offline extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.offline;
}

class _FailStartStore extends InMemoryWorkOrderLocalStore {
  _FailStartStore(super.orders);
  @override
  Future<void> saveWorkOrder(WorkOrder order) async {
    if (order.status == WorkOrderStatus.inService) {
      throw StateError('Não foi possível iniciar · tente novamente');
    }
    return super.saveWorkOrder(order);
  }
}

class _Mundo {
  _Mundo(
    this.wo, {
    this.gps = true,
    this.perms = _todas,
    this.offline = false,
    this.stale = false,
    this.missing = false,
    this.sessionLoading = false,
    this.inspect = true,
    this.failStart = false,
    List<SyncAction> fila = const [],
  }) : queue = InMemorySyncQueueRepository(),
       store = failStart
           ? _FailStartStore([wo])
           : InMemoryWorkOrderLocalStore(missing ? const [] : [wo]) {
    final session = _session(perms);
    repo = stale
        ? _StaleRepo(
            session: session,
            syncQueue: queue,
            actionFactory: SyncActionFactory(),
            localStore: store,
            seedWorkOrders: missing ? const [] : [wo],
          )
        : WorkOrderRepository(
            session: session,
            syncQueue: queue,
            actionFactory: SyncActionFactory(),
            localStore: store,
            seedWorkOrders: missing ? const [] : [wo],
            allowSeedOrders: false,
          );
    for (final a in fila) {
      queue.enqueue(a);
    }
  }

  final WorkOrder wo;
  final bool gps;
  final List<String> perms;
  final bool offline;
  final bool stale;
  final bool missing;
  final bool sessionLoading;
  final bool inspect;
  final bool failStart;
  final InMemorySyncQueueRepository queue;
  final InMemoryWorkOrderLocalStore store;
  late final WorkOrderRepository repo;
  final visited = <String>[];

  Future<List<Map<String, Object?>>> acoes() async => [
    for (final a in await queue.actionsForTenant(_tenant))
      if (a.status != SyncStatus.conflict)
        {'type': a.type, ...Map.of(a.payload)..remove('occurred_at')},
  ];

  Widget app({String? initial, DateTime Function()? clock, ThemeData? theme}) {
    Widget marca(String nome, GoRouterState s) {
      visited.add(s.uri.toString());
      return Scaffold(body: Text(nome));
    }

    final router = GoRouter(
      initialLocation: initial ?? '/work-orders/$_wo',
      routes: [
        GoRoute(path: '/work-orders', builder: (_, s) => marca('Lista', s)),
        GoRoute(
          path: '/work-orders/:id',
          builder: (_, s) {
            visited.add(s.uri.toString());
            return WorkOrderDetailScreen(
              workOrderId: s.pathParameters['id']!,
              clock: clock,
            );
          },
        ),
        GoRoute(
          path: '/work-orders/:id/execute',
          builder: (_, s) {
            visited.add(s.uri.toString());
            return WorkOrderExecuteScreen(workOrderId: s.pathParameters['id']!);
          },
        ),
        GoRoute(
          path: '/work-orders/:id/approval-request',
          builder: (_, s) => marca('Pedido de aprovação', s),
        ),
        GoRoute(
          path: '/work-orders/:id/service',
          builder: (_, s) => marca('Diagnóstico', s),
        ),
        GoRoute(
          path: '/work-orders/:id/checklists',
          builder: (_, s) => marca('Vistorias', s),
        ),
        GoRoute(path: '/field-map', builder: (_, s) => marca('Mapa', s)),
        GoRoute(
          path: '/checklists/:checklistId/run',
          builder: (_, s) => marca('Vistoria', s),
        ),
      ],
    );
    final checklists = GuinchoChecklistRepository(
      localStore: InMemoryChecklistLocalStore(),
      remoteApi: GuinchoRemoteApi(GuinchoRemote.ok),
    );
    return ProviderScope(
      overrides: [
        if (inspect)
          towMobileScreenOverride
        else
          mobileScreenAccessProvider.overrideWithValue(
            const MobileScreenAccess.closed(),
          ),
        bootstrapSessionProvider.overrideWith(
          (_) => sessionLoading
              ? Completer<BootstrapSession>().future
              : Future.value(_session(perms)),
        ),
        workOrderLocalStoreProvider.overrideWithValue(store),
        syncActionStoreProvider.overrideWithValue(InMemorySyncActionStore([])),
        workOrderRepositoryProvider.overrideWithValue(repo),
        workOrderConflictResolutionServiceProvider.overrideWithValue(
          WorkOrderConflictResolutionService(queue: queue, store: store),
        ),
        checklistRepositoryProvider.overrideWithValue(checklists),
        gpsAvailableProvider.overrideWith((_) async => gps),
        if (offline) networkStatusProvider.overrideWith(_Offline.new),
      ],
      child: RepaintBoundary(
        key: capturaKey,
        child: MaterialApp.router(
          debugShowCheckedModeBanner: false,
          theme: theme ?? ErpMobileTheme.light(),
          routerConfig: router,
        ),
      ),
    );
  }
}

/// Uma tela alta: todo o conteúdo da lista é montado (sem rolar).
void _telaAlta(WidgetTester t) => fixarTela(t, const Size(390, 1800));

Future<void> _tocar(WidgetTester t, Finder f) async {
  await t.ensureVisible(f);
  await t.pumpAndSettle();
  await t.tap(f);
  await t.pumpAndSettle();
}

/// Todos os textos na tela.
List<String> _textos(WidgetTester t) => [
  for (final w in t.widgetList<Text>(find.byType(Text)))
    w.data ?? w.textSpan?.toPlainText() ?? '',
  for (final w in t.widgetList<RichText>(find.byType(RichText)))
    w.text.toPlainText(),
];

/// Palavras que só aparecem sem acento quando o texto está errado (§11.3).
final _semAcento = RegExp(
  r'\b(nao|voce|servico|historico|situacao|acao|acoes|aprovacao|concluida|'
  r'concluido|endereco|tecnico|atribuida|atribuido|sincronizacao|alteracoes|'
  r'excecao|critica|localizacao|possivel|veiculo|operacao|revisao|decisao|'
  r'resolucao|explicacao|condicoes|seguranca|inacessivel)\b',
  caseSensitive: false,
);

/// O detalhe pela vista, com o dado que o B-GUI-D1 traz (veículo e prazo).
Widget _vista({
  ThemeData? theme,
  double scale = 1,
  DetalheOsVeiculo? vehicle,
  DateTime? sla,
  String? phone = '(31) 90000-0000',
  WorkOrderStatus status = WorkOrderStatus.dispatched,
}) {
  final now = DateTime(2026, 11, 17, 10, 12);
  final p = DetalheOsViewProps(
    wo: _order(
      status,
      tail: '7Z',
      phone: phone,
      scheduledAt: DateTime(2026, 11, 17, 10),
    ),
    now: now,
    onBack: () {},

    acao: DetalheOsAcao.iniciar,
    onAcao: () {},
    historico: const [],
    localizacao: const SizedBox.shrink(),
    vehicle: vehicle,
    slaDueAt: sla,
  );
  return ProviderScope(
    overrides: [
      towMobileScreenOverride,
      bootstrapSessionProvider.overrideWith((_) async => _session(_todas)),
    ],
    child: MaterialApp.router(
      debugShowCheckedModeBanner: false,
      theme: theme ?? ErpMobileTheme.light(),
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(
          context,
        ).copyWith(textScaler: TextScaler.linear(scale)),
        child: child!,
      ),
      routerConfig: GoRouter(
        initialLocation: '/work-orders/$_wo',
        routes: [
          GoRoute(
            path: '/work-orders/:id',
            builder: (_, _) => DetalheOsView(props: p),
          ),
        ],
      ),
    ),
  );
}

const _nivus = DetalheOsVeiculo(
  plate: 'ABC1D**',
  model: 'VW Nivus 2023',
  color: 'Prata',
);

double _topo(WidgetTester t, String key) =>
    t.getTopLeft(find.byKey(Key(key))).dy;

void main() {
  // -------------------------------------------------------------------------
  // F1 — a ordem da A e a placa sem o fim
  // -------------------------------------------------------------------------
  group('F1 a ordem da A', () {
    testWidgets('L1-18/21 código único e histórico vazio oculto', (t) async {
      _telaAlta(t);
      await t.pumpWidget(_vista());
      await t.pumpAndSettle();
      expect(
        find.text(_order(WorkOrderStatus.dispatched).code),
        findsOneWidget,
      );
      expect(find.text('Somente leitura'), findsNothing);
      expect(find.text('Normal'), findsNothing);
      expect(find.byKey(const Key('detalhe-os-linha-historico')), findsNothing);
      expect(find.text('Localização'), findsOneWidget);
    });
    testWidgets('L1-25 arrived continua sem mudar situação ao abrir', (
      t,
    ) async {
      _telaAlta(t);
      final m = _Mundo(
        _order(WorkOrderStatus.arrived, arrivedAt: DateTime(2026, 11, 17, 10)),
      );
      await t.pumpWidget(m.app());
      await t.pumpAndSettle();
      expect(find.text('Continuar atendimento'), findsOneWidget);
      await _tocar(t, find.byKey(const Key('checkin-continue')));
      expect(m.visited.last, '/work-orders/$_wo/execute');
      expect(await m.acoes(), isEmpty);
    });

    testWidgets(
      'topo com o selo do serviço → etapas → Local (onde e quando) → prazo → Contato → Veículo → barra',
      (t) async {
        _telaAlta(t);
        await t.pumpWidget(
          _vista(vehicle: _nivus, sla: DateTime(2026, 11, 17, 12)),
        );
        await t.pumpAndSettle();
        final ordem = [
          'detalhe-os-servico',
          'detalhe-os-etapas',
          'detalhe-os-local',
          'detalhe-os-prazo',
          'detalhe-os-veiculo',
          'detalhe-os-barra',
        ].map((k) => _topo(t, k)).toList();
        for (var i = 1; i < ordem.length; i++) {
          expect(ordem[i], greaterThan(ordem[i - 1]), reason: 'posição $i');
        }
        expect(find.text('Guincho · Reboque leve'), findsOneWidget);
        expect(find.text('Iniciar atendimento'), findsOneWidget);
        expect(
          find.descendant(
            of: find.byKey(const Key('detalhe-os-barra')),
            matching: find.text('Mapa'),
          ),
          findsNothing,
        );
        expect(find.text('Prazo 10:00–12:00 · falta 1h48'), findsOneWidget);
        expect(find.text('17/11 · 10:00–12:00'), findsNothing);
        expect(find.text('SLA'), findsNothing);
      },
    );

    testWidgets('a placa sem o fim; os 2 finais nunca', (t) async {
      _telaAlta(t);
      await t.pumpWidget(
        _vista(vehicle: _nivus, sla: DateTime(2026, 11, 17, 12)),
      );
      await t.pumpAndSettle();
      expect(
        t.widget<Text>(find.byKey(const Key('detalhe-os-placa'))).data,
        'ABC1D**',
      );
      expect(_textos(t).where((s) => s.contains('7Z')), isEmpty);
      expect(find.text('VW Nivus 2023'), findsWidgets);
      expect(find.text('Prata'), findsWidgets);
    });
  });

  // -------------------------------------------------------------------------
  // F2 — nada é inventado
  // -------------------------------------------------------------------------
  group('F2 nada é inventado', () {
    testWidgets('sem veículo, sem prazo, sem telefone', (t) async {
      _telaAlta(t);
      await t.pumpWidget(_vista(phone: null));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('detalhe-os-veiculo')), findsNothing);
      expect(find.byKey(const Key('detalhe-os-linha-veiculo')), findsNothing);
      expect(find.byKey(const Key('detalhe-os-bloco-veiculo')), findsNothing);
      expect(find.byKey(const Key('detalhe-os-prazo')), findsNothing);
      expect(find.byKey(const Key('detalhe-os-faixa-prazo')), findsNothing);
      expect(find.byKey(const Key('detalhe-os-bloco-janela')), findsNothing);
      expect(find.byKey(const Key('detalhe-os-contato')), findsNothing);
      expect(find.byKey(const Key('detalhe-os-linha-contato')), findsNothing);
      _semInvencao(t);
    });

    testWidgets('a tela de hoje (o app real) — sem veículo, '
        'sem prazo; com telefone, o contato aparece', (t) async {
      _telaAlta(t);
      final m = _Mundo(
        _order(
          WorkOrderStatus.dispatched,
          phone: '(31) 90000-0000',
          scheduledAt: DateTime(2026, 11, 17, 10),
        ),
      );
      await t.pumpWidget(m.app());
      await t.pumpAndSettle();
      expect(find.byKey(const Key('detalhe-os')), findsOneWidget);
      expect(find.byKey(const Key('detalhe-os-veiculo')), findsNothing);
      expect(find.byKey(const Key('detalhe-os-prazo')), findsNothing);
      expect(find.byKey(const Key('detalhe-os-contato')), findsNothing);
      expect(find.byKey(const Key('detalhe-os-telefone')), findsOneWidget);
      _semInvencao(t);
    });

    testWidgets('o check-in em rota — sem distância, sem '
        '"Ir para a coleta"', (t) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.enRoute));
      await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('checkin-chegada')), findsOneWidget);
      expect(find.textContaining('Ir para a coleta'), findsNothing);
      _semInvencao(t);
    });
  });

  // -------------------------------------------------------------------------
  // F3 — guarda de tela
  // -------------------------------------------------------------------------
  group('F3 guarda de tela', () {
    final estados = <String, WorkOrder>{
      'a iniciar': _order(
        WorkOrderStatus.dispatched,
        checklistId: _modelo,
        phone: '(31) 90000-0000',
        scheduledAt: DateTime(2026, 11, 17, 10),
      ),
      'em rota': _order(WorkOrderStatus.enRoute, checklistId: _modelo),
      'em atendimento': _order(WorkOrderStatus.inService, checklistId: _modelo),
      'concluída': _order(WorkOrderStatus.completed, checklistId: _modelo),
      'aguardando envio': _order(
        WorkOrderStatus.enRoute,
        checklistId: _modelo,
        sync: SyncStatus.pending,
        priority: WorkOrderPriority.critical,
      ),
    };
    for (final e in estados.entries) {
      testWidgets('${e.key}: sem id de modelo, sem cartão da '
          'organização, sem texto sem acento', (t) async {
        _telaAlta(t);
        final m = _Mundo(e.value);
        await t.pumpWidget(m.app());
        await t.pumpAndSettle();
        final textos = _textos(t);
        expect(textos, isNotEmpty);
        expect(
          textos.where((s) => s.contains(_modelo)),
          isEmpty,
          reason: 'id do modelo da vistoria',
        );
        expect(textos.where((s) => s.contains(_org)), isEmpty);
        expect(find.byType(TenantContextBar), findsNothing);
        expect(
          textos.where(_semAcento.hasMatch).toList(),
          isEmpty,
          reason: 'texto sem acento',
        );
      });
    }
  });

  // -------------------------------------------------------------------------
  // F4 — "Iniciar atendimento" e "Cheguei no local" geram as ações de hoje
  // -------------------------------------------------------------------------
  group('F4 as ações de hoje, pelo caminho novo', () {
    testWidgets('detalhe "Iniciar atendimento" → check-in → '
        '"Iniciar atendimento" (Despachada → Em rota)', (t) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.dispatched));
      await t.pumpWidget(m.app());
      await t.pumpAndSettle();
      await _tocar(t, find.byKey(const Key('detalhe-os-iniciar')));
      expect(await m.acoes(), isEmpty, reason: 'abrir o check-in não muda');
      expect(m.visited.last, '/work-orders/$_wo/execute');
      expect(find.byKey(const Key('checkin-chegada')), findsOneWidget);
      await _tocar(t, find.byKey(const Key('checkin-start-route')));
      expect(await m.acoes(), [
        _statusAcao('dispatched', 'enRoute', 'Mobile technician en route.'),
      ]);
      expect(m.repo.findById(_wo)!.status, WorkOrderStatus.enRoute);
      expect(find.byKey(const Key('checkin-arrived')), findsOneWidget);
    });

    testWidgets('"Cheguei no local" com a placa', (t) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.enRoute));
      await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
      await t.pumpAndSettle();
      await _tocar(t, find.byKey(const Key('checkin-arrived')));
      expect(find.byKey(const Key('plate-input')), findsOneWidget);
      await t.enterText(find.byKey(const Key('plate-input')), '23');
      await t.pump();
      await t.tap(find.byKey(const Key('plate-confirm')));
      await t.pumpAndSettle();
      expect(await m.acoes(), [
        {
          ..._statusAcao('enRoute', 'arrived', 'Mobile arrived on site.'),
          'checkin_confirmation': {'last_digits': '23'},
        },
      ]);
      expect(find.byKey(const Key('checkin-start-service')), findsOneWidget);
    });

    testWidgets(
      'C1b: "Iniciar atendimento" na OS Agendada é recusado, como hoje',
      (t) async {
        _telaAlta(t);
        final m = _Mundo(_order(WorkOrderStatus.scheduled));
        await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
        await t.pumpAndSettle();
        await _tocar(t, find.byKey(const Key('checkin-start-route')));
        expect(await m.acoes(), isEmpty);
        expect(find.text(workOrderTransitionRefusedMessage), findsOneWidget);
      },
    );

    testWidgets('C2b: dígitos que não conferem travam a confirmação', (
      t,
    ) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.enRoute));
      await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
      await t.pumpAndSettle();
      await _tocar(t, find.byKey(const Key('checkin-arrived')));
      await t.enterText(find.byKey(const Key('plate-input')), 'XX');
      await t.pump();
      expect(
        t
            .widget<FilledButton>(find.byKey(const Key('plate-confirm')))
            .onPressed,
        isNull,
      );
      expect(
        find.text('Placa não confere · confira os caracteres'),
        findsOneWidget,
      );
      expect(await m.acoes(), isEmpty);
    });

    testWidgets('C2a: sem dígitos a confirmação fica travada', (t) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.enRoute));
      await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
      await t.pumpAndSettle();
      await _tocar(t, find.byKey(const Key('checkin-arrived')));
      expect(
        t
            .widget<FilledButton>(find.byKey(const Key('plate-confirm')))
            .onPressed,
        isNull,
      );
      await t.enterText(find.byKey(const Key('plate-input')), '2');
      await t.pump();
      expect(
        t
            .widget<FilledButton>(find.byKey(const Key('plate-confirm')))
            .onPressed,
        isNull,
      );
      expect(await m.acoes(), isEmpty);
    });

    testWidgets('C2c: GPS desligado trava a confirmação', (t) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.enRoute), gps: false);
      await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
      await t.pumpAndSettle();
      await _tocar(t, find.byKey(const Key('checkin-arrived')));
      await t.enterText(find.byKey(const Key('plate-input')), '23');
      await t.pump();
      expect(
        t
            .widget<FilledButton>(find.byKey(const Key('plate-confirm')))
            .onPressed,
        isNull,
      );
    });

    testWidgets('C2d: serviço sem placa confirma sem dígitos', (t) async {
      _telaAlta(t);
      final m = _Mundo(
        _order(WorkOrderStatus.enRoute, mode: CheckinMode.exempt, tail: null),
      );
      await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
      await t.pumpAndSettle();
      await _tocar(t, find.byKey(const Key('checkin-arrived')));
      expect(find.byKey(const Key('plate-input')), findsNothing);
      await t.tap(find.byKey(const Key('plate-confirm')));
      await t.pumpAndSettle();
      expect(await m.acoes(), [
        _statusAcao('enRoute', 'arrived', 'Mobile arrived on site.'),
      ]);
    });

    testWidgets('C2e: OS sem placa cadastrada abre o aviso, nada na fila', (
      t,
    ) async {
      _telaAlta(t);
      final m = _Mundo(
        _order(
          WorkOrderStatus.enRoute,
          mode: CheckinMode.referenceMissing,
          tail: null,
        ),
      );
      await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
      await t.pumpAndSettle();
      await _tocar(t, find.byKey(const Key('checkin-arrived')));
      expect(
        find.byKey(const Key('checkin-reference-missing-notice')),
        findsOneWidget,
      );
      await t.tap(find.byKey(const Key('plate-missing-close')));
      await t.pumpAndSettle();
      expect(await m.acoes(), isEmpty);
    });

    testWidgets(
      'C3: "Começar o atendimento" (No local → Em atendimento) abre o '
      'atendimento',
      (t) async {
        _telaAlta(t);
        final m = _Mundo(
          _order(
            WorkOrderStatus.arrived,
            arrivedAt: DateTime(2026, 11, 17, 10, 31),
          ),
        );
        await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
        await t.pumpAndSettle();
        expect(find.text('Chegada registrada às 10:31'), findsOneWidget);
        await _tocar(t, find.byKey(const Key('checkin-start-service')));
        expect(await m.acoes(), [
          _statusAcao('arrived', 'inService', 'Mobile started work order.'),
        ]);
        expect(find.text('Atendimento'), findsOneWidget);
        expect(find.byKey(const Key('checkin-start-service')), findsNothing);
      },
    );
  });

  // -------------------------------------------------------------------------
  // F5 — continuam alcançáveis
  // -------------------------------------------------------------------------
  for (final inspect in [true, false]) {
    testWidgets('L2-10 coleta abre vistoria: permissão $inspect', (t) async {
      _telaAlta(t);
      final m = _Mundo(
        _order(WorkOrderStatus.arrived, checklistId: _modelo),
        inspect: inspect,
      );
      await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
      await t.pumpAndSettle();
      await _tocar(t, find.byKey(const Key('checkin-start-service')));
      expect(await m.acoes(), [
        _statusAcao('arrived', 'inService', 'Mobile started work order.'),
      ]);
      if (inspect) {
        expect(find.text('Vistoria'), findsOneWidget);
        expect(m.visited.any((uri) => uri.contains('kind=collection')), isTrue);
      } else {
        expect(find.text('Atendimento'), findsOneWidget);
      }
    });
  }

  testWidgets('L2-10 erro ao iniciar não abre a vistoria', (t) async {
    _telaAlta(t);
    final m = _Mundo(
      _order(WorkOrderStatus.arrived, checklistId: _modelo),
      failStart: true,
    );
    await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
    await t.pumpAndSettle();
    await _tocar(t, find.byKey(const Key('checkin-start-service')));
    expect(find.text('Vistoria'), findsNothing);
    expect(
      find.text('Não foi possível iniciar · tente novamente'),
      findsOneWidget,
    );
    expect(m.visited.last, '/work-orders/$_wo/execute');
  });

  for (final state in [
    (false, SyncStatus.synced),
    (false, SyncStatus.pending),
    (true, SyncStatus.pending),
  ]) {
    testWidgets('L2-12 faixa única rede ${state.$1} envio ${state.$2.name}', (
      t,
    ) async {
      _telaAlta(t);
      final m = _Mundo(
        _order(WorkOrderStatus.inService, sync: state.$2),
        offline: state.$1,
      );
      await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
      await t.pumpAndSettle();
      expect(
        find.text('Sem conexão · fica guardado no aparelho'),
        state.$1 ? findsOneWidget : findsNothing,
      );
      expect(
        find.text('Enviando o que falta'),
        !state.$1 && state.$2 == SyncStatus.pending
            ? findsOneWidget
            : findsNothing,
      );
      expect(
        find.text('Alterações locais aguardando sincronização com o servidor.'),
        findsNothing,
      );
    });
  }

  for (final locked in [true, false]) {
    testWidgets('L2-19 conclusão fixa sem rolar bloqueada $locked', (t) async {
      fixarTela(t, const Size(390, 812));
      final m = _Mundo(
        _order(WorkOrderStatus.inService, checklistId: locked ? _modelo : null),
      );
      await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
      await t.pumpAndSettle();
      final button = find.widgetWithText(FilledButton, 'Concluir OS');
      expect(button, findsOneWidget);
      final rect = t.getRect(button);
      expect(rect.top, greaterThanOrEqualTo(0));
      expect(rect.bottom, lessThanOrEqualTo(812));
      expect(
        t.widget<FilledButton>(button).onPressed,
        locked ? isNull : isNotNull,
      );
      if (locked) {
        expect(find.text('Vistoria de coleta pendente'), findsOneWidget);
      }
      expect(await m.acoes(), isEmpty);
    });
  }

  testWidgets('L2-16 pausar e retomar mantém a execução e a ação na fila', (
    t,
  ) async {
    _telaAlta(t);
    final m = _Mundo(_order(WorkOrderStatus.inService));
    await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
    await t.pumpAndSettle();
    await _tocar(t, find.text('Pausar atendimento'));
    expect(find.text('Atendimento'), findsOneWidget);
    expect(
      m.visited.every((uri) => uri == '/work-orders/$_wo/execute'),
      isTrue,
    );
    expect((await m.acoes()).single['new_status'], 'paused');
    await _tocar(t, find.text('Retomar atendimento'));
    expect(find.text('Atendimento'), findsOneWidget);
    expect((await m.acoes()).last['new_status'], 'inService');
  });

  testWidgets(
    'L2-26 intenção de chegada abre placa só uma vez sem registrar antes',
    (t) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.enRoute));
      await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute?chegada=1'));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('plate-input')), findsOneWidget);
      expect(await m.acoes(), isEmpty);
      await t.tap(find.byKey(const Key('plate-cancel')));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('plate-input')), findsNothing);
      expect(await m.acoes(), isEmpty);
    },
  );

  group('F5 continuam alcançáveis', () {
    Future<void> naoFoiPossivel(
      WidgetTester t,
      _Mundo m, {
      String motivo = 'Cliente ausente no local',
      String? rotulo,
    }) async {
      expect(find.byKey(const Key('checkin-mais-acoes')), findsNothing);
      final entrada = find.byKey(const Key('checkin-block'));
      expect(entrada, findsOneWidget, reason: '"Não foi possível iniciar"');
      await _tocar(t, entrada);
      // A chave é o VALOR enviado (a grafia de antes); o rótulo da tela tem acento.
      if (rotulo != null) {
        expect(find.text(rotulo), findsOneWidget, reason: 'o rótulo na tela');
        if (rotulo != motivo) {
          expect(find.text(motivo), findsNothing, reason: 'sem acento na tela');
        }
      }
      final linha = find.byKey(Key('block-reason-$motivo'));
      await t.ensureVisible(linha);
      await t.tap(linha);
      await t.pump();
      await t.enterText(find.byKey(const Key('block-note')), 'Portão fechado');
      await t.pump();
      await t.ensureVisible(find.byKey(const Key('block-submit')));
      await t.tap(find.byKey(const Key('block-submit')));
      await t.pumpAndSettle();
      expect(await m.acoes(), [
        {..._f0NaoFoiPossivel, 'reason': motivo},
      ]);
      expect(m.visited.last, '/work-orders');
    }

    // R1 da revisão do #595 — os 5 motivos, com o VALOR que o servidor e a telemetria já conhecem
    // (`UNABLE_TO_START_REASON_LABELS`, src/modules/work-orders/work-order.service.ts) e o rótulo acentuado na tela.
    const motivos = <(String, String)>[
      ('Cliente ausente no local', 'Cliente ausente no local'),
      ('Endereco nao localizado', 'Endereço não localizado'),
      (
        'Veiculo inacessivel / impedimento',
        'Veículo inacessível / impedimento',
      ),
      ('Condicoes de seguranca', 'Condições de segurança'),
      ('Outro motivo', 'Outro motivo'),
    ];
    for (final (valor, rotulo) in motivos) {
      testWidgets('motivo "$rotulo": a ação leva "$valor"', (t) async {
        _telaAlta(t);
        final m = _Mundo(_order(WorkOrderStatus.enRoute));
        await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
        await t.pumpAndSettle();
        await naoFoiPossivel(t, m, motivo: valor, rotulo: rotulo);
      });
    }

    testWidgets('"Não foi possível iniciar" no check-in', (t) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.enRoute));
      await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
      await t.pumpAndSettle();
      await naoFoiPossivel(t, m);
    });

    testWidgets('L1-24 ação fica no atendimento aberto pelo detalhe', (
      t,
    ) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.enRoute));
      await t.pumpWidget(m.app());
      await t.pumpAndSettle();
      expect(find.byKey(const Key('checkin-block')), findsNothing);
      await _tocar(t, find.byKey(const Key('checkin-continue')));
      await naoFoiPossivel(t, m);
    });

    testWidgets('"Solicitar aprovação" no detalhe', (t) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.inService));
      await t.pumpWidget(m.app());
      await t.pumpAndSettle();
      await _tocar(t, find.byKey(const Key('detalhe-os-aprovacao')));
      expect(m.visited.last, '/work-orders/$_wo/approval-request');
      expect(await m.acoes(), isEmpty);
    });

    testWidgets('o cartão de conflito com as 3 saídas', (t) async {
      _telaAlta(t);
      final m = _Mundo(
        _order(WorkOrderStatus.inService, sync: SyncStatus.conflict),
        fila: [
          SyncAction(
            clientActionId: 'ca-conflito',
            tenantId: _tenant,
            type: 'work_order.status_update',
            payload: const {'local_id': _wo, 'server_id': 'srv-fid1'},
            status: SyncStatus.conflict,
            createdAt: DateTime.utc(2026, 11, 17),
            lastSafeError: 'O servidor tem outra versão desta OS.',
          ),
        ],
      );
      await t.pumpWidget(m.app());
      await t.pumpAndSettle();
      for (final k in const [
        'work-order-conflict-keep-local',
        'work-order-conflict-accept-server',
        'work-order-conflict-manual-review',
      ]) {
        expect(find.byKey(Key(k)), findsOneWidget, reason: k);
      }
    });
  });

  // -------------------------------------------------------------------------
  // F6 — a porta "Diagnóstico e peças"
  // -------------------------------------------------------------------------
  group('F6 a porta do socorro', () {
    for (final (type, status, porta) in [
      (WorkOrderServiceType.provider, WorkOrderStatus.inService, true),
      (WorkOrderServiceType.provider, WorkOrderStatus.paused, true),
      (WorkOrderServiceType.provider, WorkOrderStatus.enRoute, false),
      (WorkOrderServiceType.provider, WorkOrderStatus.completed, false),
      (WorkOrderServiceType.tow, WorkOrderStatus.inService, false),
      (WorkOrderServiceType.tow, WorkOrderStatus.paused, false),
    ]) {
      testWidgets('${type.name} ${status.name} → '
          '${porta ? 'com' : 'sem'} a porta', (t) async {
        _telaAlta(t);
        final m = _Mundo(_order(status, type: type));
        await t.pumpWidget(m.app());
        await t.pumpAndSettle();
        expect(
          find.byKey(const Key('provider-service-door')),
          porta ? findsOneWidget : findsNothing,
        );
        if (porta) {
          await _tocar(t, find.byKey(const Key('provider-service-door')));
          expect(m.visited.last, '/work-orders/$_wo/service');
        }
      });
    }
  });

  // -------------------------------------------------------------------------
  // F7 — os 6 estados
  // -------------------------------------------------------------------------
  // B-APP-TEMAS (T-08) — os estados obrigatórios do Detalhe e do Check-in nos
  // três temas: esqueleto, erro, acesso não permitido, sem sinal, aguardando
  // envio e desatualizado, pela chave e pelo texto.
  group('T-08 os estados nos três temas', () {
    for (final mode in AppThemeMode.values) {
      testWidgets('${mode.label}: detalhe e check-in', (t) async {
        _telaAlta(t);
        final tema = switch (mode) {
          AppThemeMode.light => ErpMobileTheme.light(),
          AppThemeMode.dark => ErpMobileTheme.dark(),
          AppThemeMode.highContrast => ErpMobileTheme.highContrast(),
        };
        Future<void> montar(
          _Mundo m, {
          String? initial,
          bool settle = true,
        }) async {
          await t.pumpWidget(const SizedBox.shrink());
          await t.pumpWidget(m.app(initial: initial, theme: tema));
          if (settle) {
            await t.pumpAndSettle();
          } else {
            await t.pump();
          }
        }

        await montar(
          _Mundo(_order(WorkOrderStatus.dispatched), sessionLoading: true),
          settle: false,
        );
        expect(find.byKey(const Key('detalhe-os-carregando')), findsOneWidget);

        await montar(_Mundo(_order(WorkOrderStatus.dispatched), missing: true));
        expect(find.byKey(const Key('detalhe-os-erro')), findsOneWidget);
        expect(find.text('Não foi possível carregar'), findsOneWidget);

        await montar(
          _Mundo(_order(WorkOrderStatus.dispatched), perms: const []),
        );
        expect(find.text('Acesso não permitido'), findsOneWidget);

        final semSinal = _Mundo(_order(WorkOrderStatus.enRoute), offline: true);
        await montar(semSinal);
        expect(
          find.byKey(const ValueKey('detalhe-os-sem-conexao')),
          findsOneWidget,
        );
        await montar(semSinal, initial: '/work-orders/$_wo/execute');
        expect(
          find.byKey(const ValueKey('checkin-sem-conexao')),
          findsOneWidget,
        );

        await montar(
          _Mundo(_order(WorkOrderStatus.enRoute, sync: SyncStatus.pending)),
        );
        expect(
          find.byKey(const ValueKey('detalhe-os-pendente')),
          findsOneWidget,
        );

        await montar(_Mundo(_order(WorkOrderStatus.dispatched), stale: true));
        expect(
          find.byKey(const ValueKey('detalhe-os-desatualizada')),
          findsOneWidget,
        );
        expect(find.text('Atualizar'), findsOneWidget);
        expect(t.takeException(), isNull);
      });
    }
  });

  group('F7 os estados', () {
    testWidgets('o detalhe abre no layout único', (t) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.dispatched));
      await t.pumpWidget(m.app());
      await t.pumpAndSettle();
      expect(find.byKey(const Key('detalhe-os')), findsOneWidget);
    });

    testWidgets('o check-in do guincho abre a chegada', (t) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.dispatched));
      await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('checkin-chegada')), findsOneWidget);
      expect(find.text('Início'), findsWidgets);
    });

    testWidgets('o check-in de OS que não é guincho abre a mesma chegada', (
      t,
    ) async {
      _telaAlta(t);
      final m = _Mundo(
        _order(WorkOrderStatus.enRoute, type: WorkOrderServiceType.provider),
      );
      await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('checkin-chegada')), findsOneWidget);
    });

    testWidgets('sem sinal (detalhe e check-in)', (t) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.enRoute), offline: true);
      await t.pumpWidget(m.app());
      await t.pumpAndSettle();
      expect(
        find.byKey(const ValueKey('detalhe-os-sem-conexao')),
        findsOneWidget,
      );
      await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
      await t.pumpAndSettle();
      expect(find.byKey(const ValueKey('checkin-sem-conexao')), findsOneWidget);
    });

    testWidgets('alterações aguardando envio', (t) async {
      _telaAlta(t);
      final m = _Mundo(
        _order(WorkOrderStatus.enRoute, sync: SyncStatus.pending),
      );
      await t.pumpWidget(m.app());
      await t.pumpAndSettle();
      expect(find.byKey(const ValueKey('detalhe-os-pendente')), findsOneWidget);
    });

    testWidgets('dados desatualizados, com "Atualizar"', (t) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.dispatched), stale: true);
      await t.pumpWidget(m.app());
      await t.pumpAndSettle();
      expect(
        find.byKey(const ValueKey('detalhe-os-desatualizada')),
        findsOneWidget,
      );
      expect(find.text('Atualizar'), findsOneWidget);
    });

    testWidgets('carregando: o esqueleto', (t) async {
      _telaAlta(t);
      final m = _Mundo(
        _order(WorkOrderStatus.dispatched),
        sessionLoading: true,
      );
      await t.pumpWidget(m.app());
      await t.pump();
      expect(find.byKey(const Key('detalhe-os-carregando')), findsOneWidget);
    });

    testWidgets('erro: a OS não está no aparelho', (t) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.dispatched), missing: true);
      await t.pumpWidget(m.app());
      await t.pumpAndSettle();
      expect(find.byKey(const Key('detalhe-os-erro')), findsOneWidget);
      expect(find.text('Não foi possível carregar'), findsOneWidget);
      await _tocar(t, find.text('Voltar para a lista'));
      expect(m.visited.last, '/work-orders');
    });

    testWidgets('acesso não permitido (detalhe e check-in)', (t) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.dispatched), perms: const []);
      await t.pumpWidget(m.app());
      await t.pumpAndSettle();
      expect(find.text('Acesso não permitido'), findsOneWidget);
      final m2 = _Mundo(
        _order(WorkOrderStatus.dispatched),
        perms: const ['work_orders:read'],
      );
      await t.pumpWidget(m2.app(initial: '/work-orders/$_wo/execute'));
      await t.pumpAndSettle();
      expect(find.text('Ação não permitida'), findsOneWidget);
      expect(find.byKey(const Key('checkin-start-route')), findsNothing);
    });

    testWidgets('vazio: a OS só com o mínimo (sem horário, sem telefone)', (
      t,
    ) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.dispatched));
      await t.pumpWidget(m.app());
      await t.pumpAndSettle();
      expect(find.byKey(const Key('detalhe-os-janela')), findsNothing);
      expect(find.byKey(const Key('detalhe-os-contato')), findsNothing);
      expect(find.byKey(const Key('detalhe-os-local')), findsOneWidget);
    });

    testWidgets('L1-21 OS terminal sem histórico não mostra ação vazia', (
      t,
    ) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.completed));
      await t.pumpWidget(m.app());
      await t.pumpAndSettle();
      expect(find.byKey(const Key('detalhe-os-ver-historico')), findsNothing);
      expect(find.byKey(const Key('detalhe-os-iniciar')), findsNothing);
      expect(find.byKey(const Key('checkin-continue')), findsNothing);
      expect(find.text('Nenhum registro ainda.'), findsNothing);
      expect(await m.acoes(), isEmpty);
    });

    testWidgets('em atendimento: "Continuar atendimento" abre a execução', (
      t,
    ) async {
      _telaAlta(t);
      final m = _Mundo(_order(WorkOrderStatus.inService));
      await t.pumpWidget(m.app());
      await t.pumpAndSettle();
      await _tocar(t, find.byKey(const Key('checkin-continue')));
      expect(m.visited.last, '/work-orders/$_wo/execute');
    });

    // "o registro tem a chave do detalhe com as 3 opções": o registro de
    // aparências saiu (B-APP-TEMAS). Substituído por
    // test/features/bapp_temas_source_guard_test.dart:T-06.

    test('o prazo: restante, vencido e concluído', () {
      final wo = _order(
        WorkOrderStatus.enRoute,
        scheduledAt: DateTime(2026, 11, 17, 10),
      );
      final sla = DateTime(2026, 11, 17, 12);
      final a = detalheOsPrazo(
        wo,
        slaDueAt: sla,
        now: DateTime(2026, 11, 17, 11, 8),
      )!;
      expect(a.texto, 'Prazo 10:00–12:00 · falta 52 min');
      expect(a.tone, PillTone.warning);
      final b = detalheOsPrazo(
        wo,
        slaDueAt: sla,
        now: DateTime(2026, 11, 17, 12, 25),
      )!;
      expect(b.texto, 'Prazo vencido há 25 min');
      expect(b.vencido, isTrue);
      expect(detalheOsPrazo(wo, slaDueAt: null, now: DateTime(2026)), isNull);
    });
  });

  // -------------------------------------------------------------------------
  // As capturas (fora do repositório)
  // -------------------------------------------------------------------------
  group('capturas', () {
    final skip = capturasDir == null;
    const aparelho = Size(390, 812);

    // As fontes carregam fora do relógio falso do teste (ler arquivo dentro dele não termina).
    setUpAll(() async {
      if (skip) return;
      await loadRoboto();
      await loadMaterialIcons();
    });

    for (final entry in {
      'claro': ErpMobileTheme.light(),
      'escuro': ErpMobileTheme.dark(),
      'contraste': ErpMobileTheme.highContrast(),
    }.entries) {
      for (final scale in [1.0, 1.5]) {
        testWidgets('L1 captura detalhe ${entry.key} $scale', skip: skip, (
          t,
        ) async {
          fixarTela(t, const Size(390, 812));
          await t.pumpWidget(
            RepaintBoundary(
              key: capturaKey,
              child: _vista(
                vehicle: _nivus,
                sla: DateTime(2026, 11, 17, 12),
                theme: entry.value,
                scale: scale,
              ),
            ),
          );
          await t.pumpAndSettle();
          expect(t.takeException(), isNull);
          await capturar(
            t,
            'detalhe-${entry.key}-390-${(scale * 100).round()}',
            pixelRatio: 1,
          );
        });
      }
    }

    testWidgets('detalhe-os (o app de hoje)', skip: skip, (t) async {
      fixarTela(t, aparelho);
      final m = _Mundo(
        _order(
          WorkOrderStatus.dispatched,
          phone: '(31) 90000-0000',
          scheduledAt: DateTime(2026, 11, 17, 10),
          checklistId: _modelo,
        ),
      );
      await t.pumpWidget(m.app());
      await t.pumpAndSettle();
      await capturar(t, 'detalhe-os-hoje');
    });

    testWidgets('detalhe-os (com o dado do B-GUI-D1)', skip: skip, (t) async {
      fixarTela(t, aparelho);
      await t.pumpWidget(
        RepaintBoundary(
          key: capturaKey,
          child: _vista(vehicle: _nivus, sla: DateTime(2026, 11, 17, 12)),
        ),
      );
      await t.pumpAndSettle();
      await capturar(t, 'detalhe-os-com-d1');
    });

    for (final (nome, status) in [
      ('inicio', WorkOrderStatus.dispatched),
      ('rota', WorkOrderStatus.enRoute),
      ('local', WorkOrderStatus.arrived),
    ]) {
      testWidgets('checkin-$nome', skip: skip, (t) async {
        fixarTela(t, aparelho);
        final m = _Mundo(
          _order(
            status,
            phone: '(31) 90000-0000',
            scheduledAt: DateTime(2026, 11, 17, 10),
            arrivedAt: DateTime(2026, 11, 17, 10, 31),
          ),
        );
        await t.pumpWidget(m.app(initial: '/work-orders/$_wo/execute'));
        await t.pumpAndSettle();
        await capturar(t, 'checkin-$nome');
      });
    }
  });
}

/// Nenhum tipo do veículo, distância nem tempo inventados (F2).
void _semInvencao(WidgetTester t) {
  final textos = _textos(t);
  final km = RegExp(r'\d+(,\d+)?\s?km\b');
  expect(textos.where(km.hasMatch), isEmpty, reason: 'distância');
  expect(textos.where((s) => s.contains('Distância')), isEmpty);
  expect(textos.where((s) => s.contains('Tipo')), isEmpty);
  expect(textos.where((s) => s.contains('Abrir rota')), isEmpty);
  expect(textos.where((s) => s.contains('Carro de passeio')), isEmpty);
}
