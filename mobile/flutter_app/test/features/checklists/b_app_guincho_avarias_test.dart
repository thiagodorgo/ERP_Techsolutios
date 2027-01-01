import 'dart:convert';
import 'dart:io';
// B-APP-GUINCHO-ENXUTO F3 (avarias e diferença coleta × entrega) e a emenda da
// maquete: passos no alto, OS e cliente, título e botão pela fase, "Tirar foto".
// A captura no fim só grava com `ERP_CAPTURAS_DIR`.
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_damage_map_screen.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_comparison_screen.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_available_screen.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/evidencia_assinatura_telas.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_signature_answer.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_partes.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_run_screen.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/entrega_diferencas_card.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_cores.dart';
import 'package:erp_techsolutions_mobile/shared/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../../capturas/captura_helper.dart';

const _tenant = 'tenant-avarias';

const _session = BootstrapSession(
  activeTenant: TenantContext(tenantId: _tenant, displayName: 'Pátio Sul'),
  enabledModules: [
    EnabledModule(
      id: 'tenant_checklist',
      title: 'Checklists',
      route: '/checklists',
    ),
  ],
  permissions: PermissionSet({
    'work_orders:read',
    'work_orders:status',
    'checklist_runs:read',
    'checklist_runs:update',
  }),
);

MobileChecklistField _campo(
  String id,
  MobileChecklistFieldType tipo,
  String rotulo,
  int ordem, {
  bool obrigatorio = false,
}) => MobileChecklistField(
  id: id,
  type: tipo,
  label: rotulo,
  required: obrigatorio,
  order: ordem,
);

final _campos = [
  _campo(
    'f-km',
    MobileChecklistFieldType.text,
    'Quilometragem',
    1,
    obrigatorio: true,
  ),
  _campo('f-mapa', MobileChecklistFieldType.damageMap, 'Mapa de avarias', 2),
  _campo('f-foto', MobileChecklistFieldType.photoUpload, 'Foto da frente', 3),
  _campo('f-assina', MobileChecklistFieldType.signature, 'Assinatura', 4),
];

WorkOrder _os({
  WorkOrderServiceType tipo = WorkOrderServiceType.tow,
  WorkOrderStatus situacao = WorkOrderStatus.inService,
}) => WorkOrder(
  localId: 'wo-av',
  tenantId: _tenant,
  code: 'OS-2891',
  title: 'Remoção de veículo',
  customerName: 'Seguradora Alfa',
  serviceAddress: 'Rua das Flores, 10',
  status: situacao,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2026, 12, 25),
  serviceType: tipo,
  attendedVehiclePlateMasked: 'ABC1D**',
  attendedVehicleModel: 'Nivus',
  attendedVehicleColor: 'prata',
);

MobileChecklistRun _run(
  MobileChecklistRunKind fase, {
  Map<String, String> respostas = const {},
  MobileChecklistRunStatus situacao = MobileChecklistRunStatus.completed,
  String modelo = 'cl-av',
}) => MobileChecklistRun(
  localId: 'clrun-${fase.name}',
  serverId: 'srv-${fase.name}',
  tenantId: _tenant,
  checklistId: modelo,
  workOrderId: 'wo-av',
  schemaVersion: 'v1',
  status: fase == MobileChecklistRunKind.delivery
      ? MobileChecklistRunStatus.inProgress
      : situacao,
  kind: fase,
  executedByUserId: _session.user.userId,
  startedAt: DateTime.utc(2026, 12, 25),
  syncStatus: SyncStatus.synced,
  answers: {
    for (final e in respostas.entries)
      e.key: MobileChecklistAnswer(
        fieldId: e.key,
        textValue: e.value,
        answeredAt: DateTime.utc(2026, 12, 25),
      ),
  },
);

MobileChecklistMarker _marca(
  MobileChecklistRunKind fase,
  String tipo,
  String lado,
) => MobileChecklistMarker(
  localId: 'm-${fase.name}-$tipo',
  runId: 'clrun-${fase.name}',
  type: 'damage',
  label: tipo,
  description: '$tipo, $lado',
  syncStatus: SyncStatus.pending,
);

InMemoryChecklistLocalStore _store({
  List<MobileChecklistField>? campos,
  List<MobileChecklistRun> runs = const [],
  List<MobileChecklistMarker> marcas = const [],
  bool falhaAoConcluir = false,
}) {
  final store = _CompletionStore(
    falhaAoConcluir: falhaAoConcluir,
    templates: const [
      MobileChecklistTemplate(
        id: 'cl-av',
        tenantId: _tenant,
        title: 'Modelo do pátio',
        isRequired: true,
        schemaVersion: 'v1',
        status: 'active',
      ),
    ],
    schemas: [
      MobileChecklistSchema(
        id: 'schema-av',
        checklistId: 'cl-av',
        version: 'v1',
        title: 'Modelo do pátio',
        fields: campos ?? _campos,
      ),
    ],
  );
  runs.forEach(store.saveRun);
  marcas.forEach(store.saveMarker);
  return store;
}

class _CompletionStore extends InMemoryChecklistLocalStore {
  _CompletionStore({
    required this.falhaAoConcluir,
    super.templates,
    super.schemas,
  });
  final bool falhaAoConcluir;

  @override
  Future<void> saveRun(MobileChecklistRun run) async {
    if (falhaAoConcluir && run.status == MobileChecklistRunStatus.completed) {
      throw StateError('falha-interna-privada');
    }
    await super.saveRun(run);
  }
}

Widget _app(
  InMemoryChecklistLocalStore store, {
  MobileChecklistRunKind kind = MobileChecklistRunKind.collection,
  WorkOrder? os,
  InMemorySyncActionStore? fila,
  String? mapa,
  ThemeData? tema,
  double escala = 1,
  bool empilhada = false,
  Widget? tela,
}) {
  final router = GoRouter(
    initialLocation: mapa ?? (empilhada ? '/base/run' : '/run'),
    routes: [
      GoRoute(
        path: '/base',
        builder: (_, _) => const Scaffold(body: Text('Concluída')),
        routes: [
          GoRoute(
            path: 'run',
            builder: (_, _) => ChecklistRunScreen(
              checklistId: 'cl-av',
              workOrderId: 'wo-av',
              kind: kind,
            ),
          ),
        ],
      ),
      GoRoute(
        path: '/run',
        builder: (_, _) =>
            tela ??
            ChecklistRunScreen(
              checklistId: 'cl-av',
              workOrderId: 'wo-av',
              kind: kind,
            ),
      ),
      GoRoute(
        path: '/checklists/:checklistId/run/damage-map',
        builder: (_, state) => ChecklistDamageMapScreen(
          checklistId: 'cl-av',
          runId: state.uri.queryParameters['runId'] ?? '',
          componentId: state.uri.queryParameters['componentId'],
        ),
      ),
    ],
  );
  return ProviderScope(
    overrides: [
      bootstrapSessionProvider.overrideWith((_) async => _session),
      checklistLocalStoreProvider.overrideWithValue(store),
      syncActionStoreProvider.overrideWithValue(
        fila ?? InMemorySyncActionStore([]),
      ),
      workOrderLocalStoreProvider.overrideWithValue(
        InMemoryWorkOrderLocalStore([?os]),
      ),
    ],
    child: RepaintBoundary(
      key: capturaKey,
      child: MaterialApp.router(
        debugShowCheckedModeBanner: false,
        theme: tema,
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(
            context,
          ).copyWith(textScaler: TextScaler.linear(escala)),
          child: child!,
        ),
        themeAnimationDuration: Duration.zero,
        routerConfig: router,
      ),
    ),
  );
}

/// Só para a captura: o texto dos botões do tema não declara família e, no
/// teste, sairia em quadradinhos (no aparelho é a Roboto do sistema).
ThemeData _comRoboto(ThemeData t) {
  ButtonStyle? fonte(ButtonStyle? s) => s?.copyWith(
    textStyle: WidgetStateProperty.resolveWith(
      (e) => s.textStyle?.resolve(e)?.copyWith(fontFamily: 'Roboto'),
    ),
  );
  return t.copyWith(
    filledButtonTheme: FilledButtonThemeData(
      style: fonte(t.filledButtonTheme.style),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: fonte(t.outlinedButtonTheme.style),
    ),
    textButtonTheme: TextButtonThemeData(style: fonte(t.textButtonTheme.style)),
  );
}

Future<void> _abrir(WidgetTester tester, Widget app, {bool os = false}) async {
  fixarTela(tester, const Size(390, 812));
  await tester.pumpWidget(app);
  if (os) {
    await ProviderScope.containerOf(
      tester.element(find.byType(MaterialApp)),
    ).read(workOrderRepositoryProvider).load();
  }
  await tester.pumpAndSettle();
}

Future<void> _avancar(WidgetTester tester) async {
  await tester.tap(find.byKey(const Key('vistoria-avancar')));
  await tester.pumpAndSettle();
}

const _naoComparou = 'Não foi possível comparar agora';
const _confira = 'Avarias não conferidas';
const _aberta = MobileChecklistRunStatus.inProgress;

class _StoreContado extends InMemoryChecklistLocalStore {
  _StoreContado()
    : super(
        templates: const [
          MobileChecklistTemplate(
            id: 'cl-av',
            tenantId: _tenant,
            title: 'Modelo do pátio',
            isRequired: true,
            schemaVersion: 'v1',
            status: 'active',
          ),
        ],
        schemas: const [],
      );

  final Map<String, int> buscas = {};

  @override
  Future<MobileChecklistSchema?> loadSchema(String checklistId) {
    buscas[checklistId] = (buscas[checklistId] ?? 0) + 1;
    return super.loadSchema(checklistId);
  }
}

/// A linha numerada da avaria que tem esta descrição.
Finder _linha(String descricao) =>
    find.ancestor(of: find.text(descricao), matching: find.byType(Row)).first;

void main() {
  testWidgets('L3-06 tipo tem um rótulo e continua gravando a escolha', (
    tester,
  ) async {
    final store = _store(
      campos: [
        _campo(
          'f-tipo',
          MobileChecklistFieldType.vehicleSelector,
          'Tipo de veículo',
          0,
        ),
        ..._campos,
      ],
      runs: [_run(MobileChecklistRunKind.collection, situacao: _aberta)],
    );
    final fila = InMemorySyncActionStore([]);
    await _abrir(tester, _app(store, os: _os(), fila: fila), os: true);
    await tester.scrollUntilVisible(
      find.text('Tipo de veículo'),
      160,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.pumpAndSettle();
    expect(find.text('Tipo de veículo'), findsOneWidget);
    expect(
      find.byWidgetPredicate(
        (w) => w is Semantics && w.properties.label == 'Tipo de veículo',
      ),
      findsOneWidget,
    );
    expect(find.text('Vista do veículo'), findsNothing);
    expect(find.byType(Image), findsNothing);
    expect(await fila.load(), isEmpty);
    await tester.tap(find.byType(DropdownButton<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Sedan').last);
    await tester.pumpAndSettle();
    expect(
      (await store.loadRun('clrun-collection'))!.answers['f-tipo']!.choiceValue,
      'sedan',
    );
  });

  testWidgets('L3-10 última avaria fica acima do botão fixo de 56', (
    tester,
  ) async {
    await _abrir(
      tester,
      _app(
        _store(
          marcas: [
            for (var i = 0; i < 20; i++)
              _marca(MobileChecklistRunKind.collection, 'Avaria $i', 'frente'),
          ],
        ),
        mapa:
            '/checklists/cl-av/run/damage-map?runId=clrun-collection&componentId=f-mapa',
      ),
    );
    final botao = find.widgetWithText(FilledButton, 'Marcar avaria');
    expect(tester.getSize(botao).height, 56);
    expect(find.byType(FloatingActionButton), findsNothing);
    await tester.scrollUntilVisible(find.text('Avaria 19'), 200);
    await Scrollable.ensureVisible(
      tester.element(find.text('Avaria 19')),
      alignment: 0.5,
    );
    await tester.pumpAndSettle();
    expect(
      tester.getBottomLeft(find.text('Avaria 19')).dy,
      lessThanOrEqualTo(tester.getTopLeft(botao).dy),
    );
    expect(find.byTooltip('Voltar'), findsOneWidget);
  });

  testWidgets('L3-ENVIO vistoria completa mantém as ações e respostas', (
    tester,
  ) async {
    const fase = MobileChecklistRunKind.collection;
    final respostas = {
      'f-km': '58421',
      'f-mapa': 'marcador-local',
      'f-foto': 'anexo-foto',
      'f-assina': const MobileChecklistSignatureAnswer(
        status: 'signed',
        role: 'owner',
        name: 'Cliente',
        attachmentId: 'anexo-assinatura',
      ).encode(),
    };
    final store = _store(
      runs: [_run(fase, situacao: _aberta, respostas: respostas)],
    );
    final fila = InMemorySyncActionStore([]);
    await _abrir(
      tester,
      _app(store, os: _os(), fila: fila, empilhada: true),
      os: true,
    );
    for (var i = 0; i < 3; i++) {
      await _avancar(tester);
    }
    await tester.tap(find.text('Concluir a coleta'));
    await tester.pumpAndSettle();
    expect(find.text('Concluída'), findsOneWidget);
    final run = await store.loadRun('clrun-collection');
    expect(run!.status, MobileChecklistRunStatus.completed);
    expect({
      for (final e in run.answers.entries) e.key: e.value.textValue,
    }, respostas);
    final actions = await fila.load();
    expect(
      actions.where((a) => a.type == ChecklistSyncActionTypes.answerUpsert),
      hasLength(4),
    );
    expect(
      actions.where((a) => a.type == ChecklistSyncActionTypes.runComplete),
      hasLength(1),
    );
    final normalizadas = [
      for (final a in actions)
        {
          'type': a.type,
          'payload': Map<String, dynamic>.from(a.payload)
            ..remove('answered_at')
            ..remove('completed_at'),
        },
    ];
    final dir = capturasDir;
    if (dir != null) {
      await tester.runAsync(() async {
        await Directory(dir).create(recursive: true);
        await File(
          '$dir/acoes-vistoria.json',
        ).writeAsString(jsonEncode(normalizadas));
      });
    }
  });

  testWidgets(
    'L3-01 falha ao concluir preserva respostas e oculta erro interno',
    (tester) async {
      final store = _store(
        campos: [_campo('f-texto', MobileChecklistFieldType.text, 'Lacre', 1)],
        runs: [_run(MobileChecklistRunKind.collection, situacao: _aberta)],
        falhaAoConcluir: true,
      );
      await _abrir(tester, _app(store));
      await tester.enterText(find.byType(TextField), 'LACRE-123');
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('Concluir vistoria'));
      await tester.tap(find.text('Concluir vistoria'));
      await tester.pumpAndSettle();
      expect(find.textContaining('falha-interna-privada'), findsNothing);
      expect(
        find.text(
          'Não foi possível concluir. As respostas continuam no aparelho. Tente de novo.',
        ),
        findsOneWidget,
      );
      final run = await store.loadRun('clrun-collection');
      expect(run!.answers['f-texto']!.textValue, 'LACRE-123');
      expect(run.status, MobileChecklistRunStatus.inProgress);
    },
  );

  group('marcar avaria', () {
    const mapa = '/checklists/cl-av/run/damage-map?runId=clrun-collection';

    testWidgets('T3-1 tipo e lado vão na descrição', (tester) async {
      final fila = InMemorySyncActionStore([]);
      await _abrir(
        tester,
        _app(_store(), fila: fila, mapa: '$mapa&componentId=f-mapa'),
      );
      for (final (vista, tipo, detalhe) in [
        ('Esquerda', 'Amassado', ''),
        ('Traseira', 'Risco', 'no para-choque'),
      ]) {
        await tester.tap(find.text(vista).first);
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(FilledButton, 'Marcar avaria'));
        await tester.pumpAndSettle();
        expect(find.text('Avaria'), findsOneWidget);
        expect(find.text('Quebrado'), findsOneWidget);
        await tester.enterText(find.byType(TextField), detalhe);
        await tester.tap(find.widgetWithText(FilledButton, tipo));
        await tester.pumpAndSettle();
      }

      final enviados = [
        for (final a in await fila.load())
          if (a.type == ChecklistSyncActionTypes.markerCreate) a.payload,
      ];
      expect(enviados.map((p) => p['description']), [
        'Amassado, lado esquerdo',
        'Risco, traseira: no para-choque',
      ]);
      expect(enviados.map((p) => p['type']).toSet(), {'damage'});
      expect(enviados.first['field_id'], 'f-mapa');
    });

    testWidgets('T3-2 sem o campo do mapa não grava e avisa', (tester) async {
      final fila = InMemorySyncActionStore([]);
      await _abrir(tester, _app(_store(), fila: fila, mapa: mapa));
      await tester.tap(find.widgetWithText(FilledButton, 'Marcar avaria'));
      await tester.pumpAndSettle();

      expect(
        find.textContaining('Abra as avarias pela vistoria.'),
        findsOneWidget,
      );
      expect(find.text('Avaria'), findsNothing);
      expect(await fila.load(), isEmpty);
    });

    testWidgets('a parte Avarias lista o marcado ao voltar do mapa', (
      tester,
    ) async {
      await _abrir(tester, _app(_store(), os: _os()), os: true);
      await _avancar(tester);
      expect(find.byType(ListaAvarias), findsOneWidget);
      expect(find.text('Quebrado'), findsNothing);

      await tester.tap(find.text('Marcar avaria'));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, 'Marcar avaria'));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, 'Quebrado'));
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('Voltar'));
      await tester.pumpAndSettle();

      expect(find.text('2 de 4 · Avarias'), findsOneWidget);
      expect(find.text('Quebrado, lado esquerdo'), findsOneWidget);
    });
  });

  group('diferença na entrega', () {
    const coleta = MobileChecklistRunKind.collection;
    const entrega = MobileChecklistRunKind.delivery;

    testWidgets('T3-3 a nova é a da entrega, não a da coleta', (tester) async {
      await _abrir(
        tester,
        _app(
          _store(
            runs: [
              _run(coleta, respostas: {'f-km': '100'}),
              _run(entrega, respostas: {'f-km': '120'}),
            ],
            marcas: [
              _marca(coleta, 'Amassado', 'lado esquerdo'),
              _marca(entrega, 'Risco', 'frente'),
            ],
          ),
          kind: entrega,
          os: _os(),
        ),
        os: true,
      );

      expect(find.text('1 avaria nova depois da coleta'), findsOneWidget);
      expect(find.text('Concluir a entrega'), findsNothing);
      expect(find.text('Marcadas na entrega'), findsNothing);
      await tester.tap(find.byKey(const Key('vistoria-resumo-avarias')));
      await tester.pumpAndSettle();
      expect(find.text('2 de 4 · Avarias'), findsOneWidget);
      expect(find.text('1 avaria nova depois da coleta'), findsOneWidget);
      expect(find.text('Nova'), findsOneWidget);
      expect(
        find.descendant(
          of: _linha('Risco, frente'),
          matching: find.text('Nova'),
        ),
        findsOneWidget,
      );
      expect(find.text('Amassado, lado esquerdo'), findsOneWidget);
      expect(find.text('Quilometragem: antes 100, agora 120'), findsOneWidget);

      // Na parte Avarias não há lista repetida no campo.
      expect(find.text('Risco, frente'), findsOneWidget);
      expect(find.text('Marcar avaria'), findsOneWidget);
    });

    testWidgets('coleta sem avaria e entrega sem avaria: nenhuma nova', (
      tester,
    ) async {
      await _abrir(
        tester,
        _app(
          _store(
            runs: [
              _run(coleta, respostas: {'f-km': '100'}),
              _run(entrega, respostas: {'f-km': '100'}),
            ],
          ),
          kind: entrega,
          os: _os(),
        ),
        os: true,
      );

      // Só o resumo, sem afirmar a conferência antes de abrir Avarias.
      expect(find.text('0 avarias novas'), findsOneWidget);
      expect(find.text(_confira), findsNothing);
      expect(find.text('Nenhuma avaria nova depois da coleta'), findsNothing);
      await _avancar(tester);
      expect(find.text('Nenhuma avaria nova depois da coleta'), findsOneWidget);
      expect(find.text(_confira), findsNothing);
      expect(find.text('Respostas que mudaram'), findsNothing);
      expect(find.text(_naoComparou), findsNothing);
      // Lista vazia não trava a conclusão.
      for (var i = 0; i < 2; i++) {
        await _avancar(tester);
      }
      expect(
        tester
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Concluir a entrega'),
            )
            .onPressed,
        isNotNull,
      );
    });

    for (final (nome, runs) in [
      ('sem a coleta no aparelho', [_run(entrega)]),
      (
        'coleta vazia (feita em outro aparelho)',
        [_run(coleta, situacao: _aberta), _run(entrega)],
      ),
      (
        'coleta respondida, sem marca, de outro aparelho',
        [
          _run(coleta, respostas: {'f-km': '100'}, situacao: _aberta),
          _run(entrega),
        ],
      ),
    ]) {
      testWidgets('T3-4 $nome: não afirma nada', (tester) async {
        await _abrir(
          tester,
          _app(
            _store(runs: runs, marcas: [_marca(entrega, 'Risco', 'frente')]),
            kind: entrega,
            os: _os(),
          ),
          os: true,
        );

        expect(find.text('Avarias: comparação indisponível'), findsOneWidget);
        await _avancar(tester);
        expect(find.text(_naoComparou), findsOneWidget);
        expect(find.textContaining('avaria nova'), findsNothing);
        expect(find.text('Nova'), findsNothing);
        expect(find.text('Risco, frente'), findsOneWidget);
        expect(find.byKey(const Key('vistoria-avancar')), findsOneWidget);
      });
    }

    testWidgets('coleta com marca e não concluída: nunca diz "nenhuma"', (
      tester,
    ) async {
      await _abrir(
        tester,
        _app(
          _store(
            runs: [
              _run(coleta, situacao: _aberta),
              _run(entrega),
            ],
            marcas: [_marca(coleta, 'Amassado', 'lado esquerdo')],
          ),
          kind: entrega,
          os: _os(),
        ),
        os: true,
      );
      await _avancar(tester);
      expect(find.text(_confira), findsOneWidget);
      expect(find.textContaining('avaria nova'), findsNothing);
    });

    testWidgets('modelo da coleta sem mapa: não compara as avarias', (
      tester,
    ) async {
      final store = _store(
        runs: [
          _run(coleta, respostas: {'f-km': '100'}, modelo: 'cl-col'),
          _run(entrega),
        ],
      );
      await store.saveSchema(
        MobileChecklistSchema(
          id: 'schema-col',
          checklistId: 'cl-col',
          version: 'v1',
          title: 'Coleta sem mapa',
          fields: [_campos.first],
        ),
      );
      await _abrir(tester, _app(store, kind: entrega, os: _os()), os: true);
      await _avancar(tester);
      expect(find.text(_naoComparou), findsOneWidget);
      expect(find.textContaining('avaria nova'), findsNothing);
      expect(find.text(_confira), findsNothing);
    });

    testWidgets('o modelo da coleta é buscado uma vez só', (tester) async {
      final store = _StoreContado();
      await store.saveSchema(
        MobileChecklistSchema(
          id: 'schema-av',
          checklistId: 'cl-av',
          version: 'v1',
          title: 'Modelo do pátio',
          fields: _campos,
        ),
      );
      await store.saveSchema(
        MobileChecklistSchema(
          id: 'schema-col',
          checklistId: 'cl-col',
          version: 'v1',
          title: 'Coleta',
          fields: _campos,
        ),
      );
      await store.saveRun(
        _run(coleta, respostas: {'f-km': '100'}, modelo: 'cl-col'),
      );
      await store.saveRun(_run(entrega));
      await _abrir(tester, _app(store, kind: entrega, os: _os()), os: true);
      // Cada redesenho: partes, resposta digitada e volta.
      await tester.enterText(find.byType(TextField).first, '1');
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).first, '12');
      await tester.pumpAndSettle();
      await _avancar(tester);
      await tester.binding.handlePopRoute();
      await tester.pumpAndSettle();
      expect(store.buscas['cl-col'], 1);
    });

    testWidgets('a coleta não mostra o quadro', (tester) async {
      await _abrir(tester, _app(_store(), os: _os()), os: true);
      expect(find.byType(EntregaDiferencasCard), findsNothing);
    });
  });

  group('emenda da maquete', () {
    test('o passo aceso segue a regra dos passos da OS', () {
      const c = MobileChecklistRunKind.collection;
      const e = MobileChecklistRunKind.delivery;
      for (final s in WorkOrderStatus.values) {
        expect(
          passoDoGuinchoNaVistoria(s, c),
          s.isFinal ? 4 : 0,
          reason: s.name,
        );
        expect(
          passoDoGuinchoNaVistoria(s, e),
          s.isFinal ? 4 : 2,
          reason: s.name,
        );
      }
    });

    for (final (kind, titulo, passo, botao) in [
      (
        MobileChecklistRunKind.collection,
        'Vistoria de coleta',
        0,
        'Concluir a coleta',
      ),
      (
        MobileChecklistRunKind.delivery,
        'Vistoria de entrega',
        2,
        'Concluir a entrega',
      ),
    ]) {
      testWidgets('${kind.name}: passos, OS, cliente, título e botão', (
        tester,
      ) async {
        await _abrir(
          tester,
          _app(
            _store(
              runs: [_run(kind)],
              // Na coleta o km é leitura opcional; a obrigatória é o lacre.
              campos: [
                ..._campos,
                if (kind == MobileChecklistRunKind.collection)
                  _campo(
                    'f-lacre',
                    MobileChecklistFieldType.text,
                    'Lacre',
                    5,
                    obrigatorio: true,
                  ),
              ],
            ),
            kind: kind,
            os: _os(),
          ),
          os: true,
        );

        expect(find.text(titulo), findsOneWidget);
        expect(find.text('Modelo do pátio'), findsNothing);
        expect(find.text('OS-2891 · Seguradora Alfa'), findsOneWidget);
        expect(find.text('Obrigatórios: 0/1'), findsNothing);
        expect(find.byType(VistoriaParteIndicador), findsOneWidget);
        expect(find.byType(LinearProgressIndicator), findsNothing);
        final tira = tester.widget<CampoPassos>(find.byType(CampoPassos));
        expect(tira.nomes, CampoPassos.guincho);
        expect(tira.atual, passo + 2);
        expect(find.byType(MobileBottomNav), findsNothing);
        for (var i = 0; i < 3; i++) {
          await _avancar(tester);
        }
        expect(find.text(botao), findsOneWidget);
      });
    }

    for (final kind in [
      MobileChecklistRunKind.collection,
      MobileChecklistRunKind.delivery,
    ]) {
      testWidgets('prestador (${kind.name}): a tela de sempre', (tester) async {
        await _abrir(
          tester,
          _app(
            _store(runs: [_run(kind)]),
            kind: kind,
            os: _os(tipo: WorkOrderServiceType.provider),
          ),
          os: true,
        );
        expect(find.byType(MobileShortSteps), findsNothing);
        expect(find.byType(VistoriaParteIndicador), findsNothing);
        expect(find.byType(EntregaDiferencasCard), findsNothing);
        expect(find.text('Km no hodômetro'), findsNothing);
        expect(find.byKey(const Key('vistoria-avancar')), findsNothing);
        expect(find.text('Modelo do pátio'), findsOneWidget);
        expect(find.text('OS-2891 · Seguradora Alfa'), findsNothing);
        expect(find.text('0 de 1'), findsOneWidget);
        expect(find.byType(MobilePill), findsOneWidget);
        await tester.scrollUntilVisible(
          find.text('Concluir vistoria'),
          200,
          scrollable: find.byType(Scrollable).first,
        );
        expect(find.textContaining('Concluir a'), findsNothing);
      });
    }

    testWidgets('sem a OS no aparelho: a tela de sempre', (tester) async {
      await _abrir(tester, _app(_store()));
      expect(find.byType(MobileShortSteps), findsNothing);
      expect(find.byType(VistoriaParteIndicador), findsNothing);
      expect(find.text('0 de 1'), findsOneWidget);
      expect(find.text('Modelo do pátio'), findsOneWidget);
    });

    testWidgets('foto: o botão diz "Tirar foto"', (tester) async {
      await _abrir(tester, _app(_store(), os: _os()), os: true);
      await _avancar(tester);
      await _avancar(tester);
      expect(find.text('Tirar foto'), findsOneWidget);
      expect(find.textContaining('evidencia'), findsNothing);
    });
  });

  group('desenho do veículo', () {
    for (final tema in AppThemeMode.values) {
      testWidgets('tem fundo claro no tema ${tema.name}', (tester) async {
        await _abrir(
          tester,
          _app(
            _store(),
            mapa:
                '/checklists/cl-av/run/damage-map?runId=clrun-collection'
                '&componentId=f-mapa',
            tema: temaDe(tema),
          ),
        );
        final imagens = find.byType(Image);
        expect(imagens, findsNWidgets(5));
        for (final e in imagens.evaluate()) {
          expect(
            find.ancestor(
              of: find.byWidget(e.widget),
              matching: find.byWidgetPredicate(
                (w) => w is ColoredBox && w.color == PsCores.claro.superficie,
              ),
            ),
            findsOneWidget,
          );
        }
      });
    }
  });

  group('capturas', () {
    final skip = capturasDir == null;
    setUpAll(() async {
      if (skip) return;
      await loadRoboto();
      await (FontLoader(
        'MaterialIcons',
      )..addFont(rootBundle.load('fonts/MaterialIcons-Regular.otf'))).load();
    });

    for (final tema in AppThemeMode.values) {
      for (final escala in [1.0, 1.5]) {
        for (final kind in [
          MobileChecklistRunKind.collection,
          MobileChecklistRunKind.delivery,
        ]) {
          final nome = kind == MobileChecklistRunKind.delivery
              ? 'entrega'
              : 'coleta';
          testWidgets('$nome-${tema.name}-fonte-$escala', skip: skip, (
            tester,
          ) async {
            const c = MobileChecklistRunKind.collection;
            await _abrir(
              tester,
              _app(
                _store(
                  campos: [
                    _campo(
                      'f-tipo',
                      MobileChecklistFieldType.vehicleSelector,
                      'Tipo de veículo',
                      0,
                    ),
                    ..._campos,
                  ],
                  runs: [
                    _run(c, respostas: {'f-km': '58421'}),
                    if (kind != c) _run(kind, respostas: {'f-km': '58433'}),
                  ],
                  marcas: [
                    _marca(c, 'Amassado', 'lado esquerdo'),
                    if (kind != c) _marca(kind, 'Risco', 'lado esquerdo'),
                  ],
                ),
                kind: kind,
                os: _os(),
                tema: _comRoboto(temaDe(tema)),
                escala: escala,
              ),
              os: true,
            );
            final partes = ['veiculo', 'avarias', 'fotos', 'assinatura'];
            for (var i = 0; i < partes.length; i++) {
              await capturar(
                tester,
                '$nome-${i + 1}-${partes[i]}-${tema.name}-390-fonte-$escala',
                pixelRatio: 1,
              );
              if (i < partes.length - 1) await _avancar(tester);
            }
          });
        }

        for (final n in [0, 1, 2]) {
          testWidgets('comparacao-$n-${tema.name}-fonte-$escala', skip: skip, (
            tester,
          ) async {
            final campos = [
              _campo('f-a', MobileChecklistFieldType.text, 'Lacre', 0),
              _campo('f-b', MobileChecklistFieldType.text, 'Condição', 1),
            ];
            await _abrir(
              tester,
              _app(
                _store(
                  campos: campos,
                  runs: [
                    _run(
                      MobileChecklistRunKind.collection,
                      respostas: {'f-a': '123', 'f-b': 'Sem avarias'},
                    ),
                    _run(
                      MobileChecklistRunKind.delivery,
                      respostas: {
                        'f-a': n > 0 ? '456' : '123',
                        'f-b': n > 1 ? 'Com risco' : 'Sem avarias',
                      },
                    ),
                  ],
                ),
                tema: _comRoboto(temaDe(tema)),
                escala: escala,
                tela: const ChecklistComparisonScreen(
                  checklistId: 'cl-av',
                  workOrderId: 'wo-av',
                ),
              ),
            );
            await capturar(
              tester,
              'comparacao-$n-${tema.name}-390-fonte-$escala',
              pixelRatio: 1,
            );
          });
        }
        testWidgets('lista-${tema.name}-fonte-$escala', skip: skip, (
          tester,
        ) async {
          await _abrir(
            tester,
            _app(
              _store(),
              tema: _comRoboto(temaDe(tema)),
              escala: escala,
              tela: const ChecklistAvailableScreen(workOrderId: 'wo-av'),
            ),
          );
          await capturar(
            tester,
            'lista-${tema.name}-390-fonte-$escala',
            pixelRatio: 1,
          );
        });
        for (final vazio in [true, false]) {
          testWidgets('anexos-$vazio-${tema.name}-fonte-$escala', skip: skip, (
            tester,
          ) async {
            await _abrir(
              tester,
              _app(
                _store(),
                tema: _comRoboto(temaDe(tema)),
                escala: escala,
                tela: RegistroEvidenciaTela(
                  codigoOs: 'OS-2891',
                  minutosDesdeAtualizacao: 2,
                  arquivos: vazio
                      ? const []
                      : const [
                          ArquivoEvidencia(
                            id: 'foto',
                            titulo: 'Foto da placa',
                            descricao: 'Placa na coleta',
                            envio: EnvioEvidencia.falha,
                          ),
                          ArquivoEvidencia(
                            id: 'termo',
                            titulo: 'Documento.pdf',
                            documento: true,
                            envio: EnvioEvidencia.armazenado,
                          ),
                        ],
                  onAnexar: () {},
                  onReenviar: (_) {},
                  onVoltar: () {},
                ),
              ),
            );
            await capturar(
              tester,
              'anexos-$vazio-${tema.name}-390-fonte-$escala',
              pixelRatio: 1,
            );
          });
        }
        testWidgets('marcar-${tema.name}-fonte-$escala', skip: skip, (
          tester,
        ) async {
          // No teste a sombra sai como um anel preto; no aparelho é sombra.
          debugDisableShadows = false;
          await _abrir(
            tester,
            _app(
              _store(),
              mapa:
                  '/checklists/cl-av/run/damage-map?runId=clrun-collection'
                  '&componentId=f-mapa',
              tema: _comRoboto(temaDe(tema)),
              escala: escala,
            ),
          );
          // Sem isto o desenho do carro pode sair em branco na foto.
          await tester.runAsync(() async {
            for (final e in find.byType(Image).evaluate()) {
              await precacheImage((e.widget as Image).image, e);
            }
          });
          await tester.pumpAndSettle();
          await capturar(
            tester,
            'mapa-${tema.name}-390-fonte-$escala',
            pixelRatio: 1,
          );
          await tester.tap(
            find.byType(FloatingActionButton).evaluate().isNotEmpty
                ? find.byType(FloatingActionButton)
                : find.widgetWithText(FilledButton, 'Marcar avaria'),
          );
          await tester.pumpAndSettle();
          await capturar(
            tester,
            'que-avaria-${tema.name}-390-fonte-$escala',
            pixelRatio: 1,
          );
          debugDisableShadows = true;
        });
      }
    }
  });
}
