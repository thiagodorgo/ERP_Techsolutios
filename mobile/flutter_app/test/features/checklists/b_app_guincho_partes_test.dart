// B-APP-GUINCHO-ENXUTO F2 — a vistoria de coleta e de entrega em 4 partes.
// T2-1 (agrupador), T2-2 (ir e voltar), T2-3 (obrigatória faltando), T2-4
// (pátio continua em lista), mais veículo da OS, os 3 temas, letra a 200% e
// alvo de toque. A captura no fim só grava com `ERP_CAPTURAS_DIR`.
import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/checklist_coleta_tela.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_partes.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_run_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../../capturas/captura_helper.dart';
import '../../support/location_gate_test_support.dart';

const _tenant = 'tenant-partes';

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

/// Um campo de cada tipo, fora de ordem de parte de propósito.
final _todosOsTipos = [
  for (final (i, t) in MobileChecklistFieldType.values.indexed)
    _campo('f-${t.name}', t, 'Campo ${t.name}', i),
];

final _campos = [
  _campo('f-km', MobileChecklistFieldType.text, 'Quilometragem', 1),
  _campo('f-mapa', MobileChecklistFieldType.damageMap, 'Mapa de avarias', 2),
  _campo(
    'f-foto',
    MobileChecklistFieldType.photoUpload,
    'Foto da frente',
    3,
    obrigatorio: true,
  ),
  _campo(
    'f-assina',
    MobileChecklistFieldType.signature,
    'Assinatura do cliente',
    4,
  ),
];

MobileChecklistSchema _schema(List<MobileChecklistField> campos) =>
    MobileChecklistSchema(
      id: 'schema-partes',
      checklistId: 'cl-partes',
      version: 'v1',
      title: 'Checklist de coleta',
      fields: campos,
    );

const _template = MobileChecklistTemplate(
  id: 'cl-partes',
  tenantId: _tenant,
  title: 'Checklist de coleta',
  isRequired: true,
  schemaVersion: 'v1',
  status: 'active',
);

WorkOrder _os({String? placa, String? modelo, String? cor}) => WorkOrder(
  localId: 'wo-partes',
  tenantId: _tenant,
  code: 'OS-2891',
  title: 'Remoção de veículo',
  customerName: 'Seguradora Alfa',
  serviceAddress: 'Rua das Flores, 10',
  status: WorkOrderStatus.scheduled,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2026, 12, 25),
  serviceType: WorkOrderServiceType.tow,
  attendedVehiclePlateMasked: placa,
  attendedVehicleModel: modelo,
  attendedVehicleColor: cor,
);

Widget _app({
  List<MobileChecklistField>? campos,
  MobileChecklistRunKind kind = MobileChecklistRunKind.collection,
  WorkOrder? os,
  ThemeData? tema,
  double escala = 1,
  InMemorySyncActionStore? fila,
  List<MobileChecklistField>? camposAlternativos,
  Map<String, MobileChecklistAnswer> respostas = const {},
}) {
  final store = InMemoryChecklistLocalStore(
    templates: [
      _template,
      if (camposAlternativos != null)
        const MobileChecklistTemplate(
          id: 'cl-alternativo',
          tenantId: _tenant,
          title: 'Modelo alternativo',
          isRequired: true,
          schemaVersion: 'v1',
          status: 'active',
        ),
    ],
    schemas: [
      _schema(campos ?? _campos),
      if (camposAlternativos != null)
        MobileChecklistSchema(
          id: 'schema-alternativo',
          checklistId: 'cl-alternativo',
          version: 'v1',
          title: 'Modelo alternativo',
          fields: camposAlternativos,
        ),
    ],
  );
  // Sem sinal, a entrega só abre quando a vistoria já está no aparelho.
  if (kind == MobileChecklistRunKind.delivery || respostas.isNotEmpty) {
    store.saveRun(
      MobileChecklistRun(
        localId: 'clrun-e_partes',
        serverId: 'srv-e-partes',
        tenantId: _tenant,
        checklistId: 'cl-partes',
        workOrderId: 'wo-partes',
        schemaVersion: 'v1',
        status: MobileChecklistRunStatus.inProgress,
        kind: kind,
        executedByUserId: _session.user.userId,
        startedAt: DateTime.utc(2026, 12, 25),
        syncStatus: SyncStatus.synced,
        answers: respostas,
      ),
    );
  }
  final router = GoRouter(
    initialLocation: '/run',
    routes: [
      GoRoute(
        path: '/run',
        builder: (_, state) => ChecklistRunScreen(
          checklistId: state.uri.queryParameters['modelo'] ?? 'cl-partes',
          workOrderId: 'wo-partes',
          kind: kind,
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
        InMemoryWorkOrderLocalStore([os ?? _os()]),
      ),
    ],
    child: RepaintBoundary(
      key: capturaKey,
      child: MaterialApp.router(
        debugShowCheckedModeBanner: false,
        theme: tema,
        themeAnimationDuration: Duration.zero,
        routerConfig: router,
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(
            context,
          ).copyWith(textScaler: TextScaler.linear(escala)),
          child: child!,
        ),
      ),
    ),
  );
}

/// A OS precisa estar carregada no repositório, como fica depois da tela da OS.
Future<void> _carregarOs(WidgetTester tester) async {
  final container = ProviderScope.containerOf(
    tester.element(find.byType(MaterialApp)),
  );
  await container.read(workOrderRepositoryProvider).load();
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

/// Sem `os`, a OS atendida é de guincho: só ela ganha as partes.
Future<void> _abrir(WidgetTester tester, Widget app) async {
  await tester.pumpWidget(app);
  await _carregarOs(tester);
  await tester.pumpAndSettle();
}

Future<void> _avancar(WidgetTester tester) async {
  await tester.tap(find.byKey(const Key('vistoria-avancar')));
  await tester.pumpAndSettle();
}

Finder get _rolagem => find
    .descendant(
      of: find.byKey(const ValueKey('vistoria-parte-0')),
      matching: find.byType(Scrollable),
    )
    .first;

FilledButton _concluir(WidgetTester tester) => tester.widget<FilledButton>(
  find.widgetWithText(FilledButton, 'Concluir a coleta'),
);

void main() {
  group('T2-1 — agrupador', () {
    test('todo campo aparece em exatamente uma parte', () {
      final grupos = agruparPartes(_todosOsTipos);
      final ids = [
        for (final g in grupos)
          for (final c in g.campos) c.id,
      ];
      expect(ids, hasLength(_todosOsTipos.length));
      expect(ids.toSet(), _todosOsTipos.map((c) => c.id).toSet());
    });

    test('cada tipo cai na parte certa, na ordem das partes', () {
      final grupos = agruparPartes(_todosOsTipos);
      expect(grupos.map((g) => g.parte), ParteVistoria.values);
      expect(grupos[1].campos.single.type, MobileChecklistFieldType.damageMap);
      expect(grupos[2].campos.map((c) => c.type), [
        MobileChecklistFieldType.photoUpload,
        MobileChecklistFieldType.beforeAfter,
      ]);
      expect(grupos[3].campos.single.type, MobileChecklistFieldType.signature);
    });

    test('parte sem campo some', () {
      final grupos = agruparPartes([_campos.first, _campos.last]);
      expect(grupos.map((g) => g.parte), [
        ParteVistoria.veiculo,
        ParteVistoria.assinatura,
      ]);
    });

    test('só coleta e entrega usam partes', () {
      expect(MobileChecklistRunKind.values.where(vistoriaUsaPartes), [
        MobileChecklistRunKind.collection,
        MobileChecklistRunKind.delivery,
      ]);
    });
  });

  testWidgets('MB-4f: a rota de produção abre a vistoria de coleta aprovada', (
    tester,
  ) async {
    final world = GateWorld(accepted: true);
    world.auth.complete(gateAuthState());
    world.bootstrap.complete(_session);
    final container = ProviderContainer(
      overrides: [
        ...world.overrides,
        ...locationGateOpenOverrides,
        appEntryKnownProvider.overrideWithValue(true),
        appWebOnlyProvider.overrideWithValue(false),
        mobileScreenAccessProvider.overrideWithValue(
          MobileScreenAccess.fromFields(
            towAllowed: true,
            home: 'mobile.workOrders',
            screens: ['mobile.workOrders', 'mobile.towInspection'],
          ),
        ),
        checklistLocalStoreProvider.overrideWithValue(
          InMemoryChecklistLocalStore(
            templates: [_template],
            schemas: [_schema(_campos)],
          ),
        ),
        workOrderRepositoryProvider.overrideWithValue(
          WorkOrderRepository(
            session: _session,
            syncQueue: world.queue,
            actionFactory: SyncActionFactory(),
            localStore: InMemoryWorkOrderLocalStore([_os()]),
          ),
        ),
      ],
    );
    addTearDown(container.dispose);
    await container.read(authStateProvider.future);
    await container.read(bootstrapSessionProvider.future);
    final router = container.read(appRouterProvider);
    router.go('/checklists/cl-partes/run?workOrderId=wo-partes');
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp.router(
          routerConfig: router,
          theme: ErpMobileTheme.light(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byType(ChecklistColetaTela), findsOneWidget);
    // O campo do modelo aparece uma vez só, no cartão das leituras.
    expect(find.text('Km no hodômetro'), findsOneWidget);
    expect(find.text('Quilometragem'), findsNothing);
    expect(find.textContaining('OS-2891'), findsOneWidget);
  });

  group('tela em partes', () {
    for (final kind in [
      MobileChecklistRunKind.collection,
      MobileChecklistRunKind.delivery,
    ]) {
      testWidgets(
        '${kind.name}: contador, uma parte por vez e botão seguinte',
        (tester) async {
          await _abrir(tester, _app(kind: kind));

          expect(find.text('1 de 4 · Veículo'), findsOneWidget);
          final coleta = kind == MobileChecklistRunKind.collection;
          expect(
            find.text('Km no hodômetro'),
            coleta ? findsOneWidget : findsNothing,
          );
          expect(
            find.text('Quilometragem'),
            coleta ? findsNothing : findsOneWidget,
          );
          expect(find.text('Foto da frente'), findsNothing);
          expect(find.textContaining('Concluir a '), findsNothing);
          expect(find.text('Marcar avarias'), findsOneWidget);

          await _avancar(tester);
          expect(find.text('2 de 4 · Avarias'), findsOneWidget);
          expect(find.text('Marcar avaria'), findsOneWidget);
          expect(find.text('Tirar as fotos'), findsOneWidget);

          await _avancar(tester);
          expect(find.text('3 de 4 · Fotos'), findsOneWidget);
          expect(find.text('Colher a assinatura'), findsOneWidget);

          await _avancar(tester);
          expect(find.text('4 de 4 · Assinatura'), findsOneWidget);
          expect(find.byKey(const Key('vistoria-avancar')), findsNothing);
          expect(
            find.text(
              kind == MobileChecklistRunKind.delivery
                  ? 'Concluir a entrega'
                  : 'Concluir a coleta',
            ),
            findsOneWidget,
          );
        },
      );
    }

    testWidgets('T2-2 ir e voltar mantém respostas e ações pendentes', (
      tester,
    ) async {
      final fila = InMemorySyncActionStore([]);
      await _abrir(
        tester,
        _app(
          fila: fila,
          campos: [
            ..._campos,
            _campo('f-liga', MobileChecklistFieldType.boolean, 'Liga?', 5),
          ],
        ),
      );
      await tester.enterText(find.byType(TextField), '58421');
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(
        find.byType(Switch),
        200,
        scrollable: _rolagem,
      );
      await tester.ensureVisible(find.byType(Switch));
      await tester.pumpAndSettle();
      await tester.tap(find.byType(Switch));
      await tester.pumpAndSettle();
      final pendentes = (await fila.load())
          .where((acao) => acao.type == ChecklistSyncActionTypes.answerUpsert)
          .toList();
      expect(pendentes, hasLength(2));

      await _avancar(tester);
      await _avancar(tester);
      await tester.tap(find.byTooltip('Voltar'));
      await tester.pumpAndSettle();
      expect(find.text('2 de 4 · Avarias'), findsOneWidget);

      // O "voltar" do aparelho também volta uma parte.
      await tester.binding.handlePopRoute();
      await tester.pumpAndSettle();
      expect(find.text('1 de 4 · Veículo'), findsOneWidget);
      expect(find.text('58421'), findsOneWidget);
      // O interruptor é desenhado a partir da resposta guardada.
      await tester.scrollUntilVisible(
        find.byType(Switch),
        200,
        scrollable: _rolagem,
      );
      expect(tester.widget<Switch>(find.byType(Switch)).value, isTrue);
      expect(find.byType(ChecklistRunScreen), findsOneWidget);
      expect(
        (await fila.load()).where(
          (acao) => acao.type == ChecklistSyncActionTypes.answerUpsert,
        ),
        pendentes,
      );
    });

    testWidgets('trocar o modelo mantém a resposta na vistoria de origem', (
      tester,
    ) async {
      final fila = InMemorySyncActionStore([]);
      await _abrir(
        tester,
        _app(
          fila: fila,
          camposAlternativos: [
            _campo('f-km', MobileChecklistFieldType.text, 'Lacre', 1),
          ],
        ),
      );
      expect(find.text('Lacre'), findsNothing);
      await tester.enterText(find.byType(TextField), '58421');
      await tester.pumpAndSettle();
      final antes = await fila.load();
      expect(antes.single.payload['field_id'], 'f-km');
      expect(antes.single.payload['text_value'], '58421');

      final router = GoRouter.of(
        tester.element(find.byType(ChecklistRunScreen)),
      );
      router.go('/run?modelo=cl-alternativo');
      await tester.pumpAndSettle();
      expect(find.text('Lacre'), findsOneWidget);
      expect(find.text('58421'), findsNothing);
      expect(await fila.load(), antes);

      router.go('/run');
      await tester.pumpAndSettle();
      expect(find.text('Lacre'), findsNothing);
      expect(find.text('Km no hodômetro'), findsOneWidget);
      expect(find.text('58421'), findsOneWidget);
      expect(await fila.load(), antes);
    });

    testWidgets('T2-3 obrigatória faltando não conclui e diz o que falta', (
      tester,
    ) async {
      await _abrir(tester, _app());
      await _avancar(tester);
      await _avancar(tester);
      expect(find.textContaining('Falta preencher'), findsNothing);
      await _avancar(tester);

      expect(_concluir(tester).onPressed, isNull);
      expect(
        find.text('Falta preencher: Foto da frente (Fotos)'),
        findsOneWidget,
      );
    });

    testWidgets('as fotos são as do modelo, sem número fixo', (tester) async {
      final fotos = [
        for (var i = 1; i <= 10; i++)
          _campo(
            'f-foto$i',
            MobileChecklistFieldType.photoUpload,
            'Foto $i',
            i + 1,
            obrigatorio: i != 10,
          ),
      ];
      final campos = [_campos.first, ...fotos];
      expect(agruparPartes(campos).last.campos, hasLength(10));

      await _abrir(tester, _app(campos: campos));
      expect(find.byType(ChecklistColetaTela), findsOneWidget);
      await _avancar(tester);
      await tester.scrollUntilVisible(
        find.text('Foto 10'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      // Falta o que o modelo marca como obrigatório, e só isso.
      final falta = [for (var i = 1; i <= 9; i++) 'Foto $i (Fotos)'].join(', ');
      expect(find.text('Falta preencher: $falta'), findsOneWidget);
      expect(_concluir(tester).onPressed, isNull);
    });

    testWidgets('respondida a obrigatória, a última parte conclui', (
      tester,
    ) async {
      fixarTela(tester, const Size(390, 812));
      await _abrir(
        tester,
        _app(
          campos: [
            _campo(
              'f-lacre',
              MobileChecklistFieldType.text,
              'Lacre',
              1,
              obrigatorio: true,
            ),
            _campos.last,
          ],
        ),
      );
      expect(
        find.bySemanticsLabel(RegExp('0 de 1 obrigatórios')),
        findsOneWidget,
      );
      final lacre = find.descendant(
        of: find.ancestor(of: find.text('Lacre'), matching: find.byType(Card)),
        matching: find.byType(TextField),
      );
      await tester.enterText(lacre, '10');
      await tester.pumpAndSettle();
      // O foco rola a lista até o campo; o contador fica acima da dobra.
      expect(
        find.bySemanticsLabel(RegExp('1 de 1 obrigatórios')),
        findsOneWidget,
      );
      await _avancar(tester);

      expect(find.text('2 de 2 · Assinatura'), findsOneWidget);
      expect(_concluir(tester).onPressed, isNotNull);
      expect(find.textContaining('Falta preencher'), findsNothing);
    });

    testWidgets('modelo com uma parte só fica na lista, com o que falta', (
      tester,
    ) async {
      await _abrir(
        tester,
        _app(
          campos: [
            _campo(
              'f-lacre',
              MobileChecklistFieldType.text,
              'Lacre',
              1,
              obrigatorio: true,
            ),
          ],
        ),
      );

      expect(find.textContaining(' de 1 · '), findsNothing);
      expect(find.byKey(const Key('vistoria-avancar')), findsNothing);
      expect(_concluir(tester).onPressed, isNull);
      expect(find.text('Falta preencher: Lacre (Veículo)'), findsOneWidget);
    });

    testWidgets('leitura já guardada como observação aparece no cartão', (
      tester,
    ) async {
      final fila = InMemorySyncActionStore([]);
      await _abrir(
        tester,
        _app(
          fila: fila,
          campos: [
            _campo(
              'f-km',
              MobileChecklistFieldType.observation,
              'Quilometragem',
              1,
            ),
            _campos[2],
          ],
          respostas: {
            'f-km': MobileChecklistAnswer(
              fieldId: 'f-km',
              observationText: '58421',
              answeredAt: DateTime.utc(2026, 12, 29),
            ),
          },
        ),
      );
      // A parte Veículo continua, mesmo só com as leituras.
      expect(find.text('1 de 2 · Veículo'), findsOneWidget);
      expect(find.text('58421'), findsOneWidget);
      expect(await fila.load(), isEmpty);

      await tester.enterText(find.byType(TextField), '58422');
      await tester.pumpAndSettle();
      final payload = (await fila.load()).single.payload;
      expect(payload['field_id'], 'f-km');
      expect(payload['observation_text'], '58422');
    });

    testWidgets('segundo campo parecido segue como pergunta do modelo', (
      tester,
    ) async {
      fixarTela(tester, const Size(390, 812));
      await _abrir(
        tester,
        _app(
          campos: [
            _campos.first,
            _campo(
              'f-km2',
              MobileChecklistFieldType.text,
              'Odômetro',
              2,
              obrigatorio: true,
            ),
          ],
        ),
      );
      expect(find.text('Km no hodômetro'), findsOneWidget);
      expect(find.text('Quilometragem'), findsNothing);
      expect(find.text('Odômetro'), findsOneWidget);
      expect(find.text('0 de 1'), findsOneWidget);
    });

    // D-DONO-2912-CHECKLISTS-UMA-TELA: a ordem montada na web vai em orderIndex.
    final montagem = [
      _campo('f-km', MobileChecklistFieldType.text, 'Quilometragem', 2),
      _campo(
        'f-foto',
        MobileChecklistFieldType.photoUpload,
        'Foto da frente',
        1,
      ),
      _campo(
        'f-assina',
        MobileChecklistFieldType.signature,
        'Assinatura do cliente',
        0,
      ),
    ];

    testWidgets('em lista, a tela segue o orderIndex (assinatura primeiro)', (
      tester,
    ) async {
      await _abrir(
        tester,
        _app(campos: montagem, kind: MobileChecklistRunKind.yardEntry),
      );

      double topo(String rotulo) =>
          tester.getTopLeft(find.textContaining(rotulo).first).dy;
      expect(topo('Assinatura do cliente'), lessThan(topo('Foto da frente')));
      expect(topo('Foto da frente'), lessThan(topo('Quilometragem')));
    });

    // Comportamento ATUAL do guincho (B-APP-GUINCHO-ENXUTO): as partes fixas vêm antes da ordem da Montagem.
    test('no guincho as partes fixas prevalecem sobre o orderIndex', () {
      final grupos = agruparPartes(_schema(montagem).sortedFields);
      expect(
        [for (final g in grupos) g.parte],
        [ParteVistoria.veiculo, ParteVistoria.fotos, ParteVistoria.assinatura],
      );
    });

    testWidgets('T2-4 vistoria de pátio continua em lista', (tester) async {
      await _abrir(tester, _app(kind: MobileChecklistRunKind.yardEntry));

      expect(find.textContaining(' de 4 · '), findsNothing);
      expect(find.byKey(const Key('vistoria-avancar')), findsNothing);
      expect(find.text('Quilometragem'), findsOneWidget);
      expect(find.text('Mapa de avarias'), findsOneWidget);
    });

    testWidgets('veículo: mostra placa mascarada, modelo e cor da OS', (
      tester,
    ) async {
      await _abrir(
        tester,
        _app(
          os: _os(placa: 'ABC1D**', modelo: 'Nivus', cor: 'prata'),
        ),
      );

      expect(find.text('Placa'), findsOneWidget);
      expect(find.text('ABC1D**'), findsOneWidget);
      expect(find.text('Modelo e cor'), findsOneWidget);
      expect(find.text('Nivus, prata'), findsOneWidget);
    });

    testWidgets('veículo: OS sem esses dados não mostra o cartão', (
      tester,
    ) async {
      await _abrir(tester, _app(os: _os()));

      expect(find.byType(VistoriaVeiculoCard), findsNothing);
      expect(find.text('Placa'), findsNothing);
    });

    testWidgets('veículo: só o que a OS traz', (tester) async {
      await _abrir(tester, _app(os: _os(modelo: 'Nivus')));

      expect(find.text('Modelo'), findsOneWidget);
      expect(find.text('Placa'), findsNothing);
      expect(find.text('Modelo e cor'), findsNothing);
    });

    for (final tema in <String, ThemeData Function()>{
      'claro': ErpMobileTheme.light,
      'escuro': ErpMobileTheme.dark,
      'alto contraste': ErpMobileTheme.highContrast,
    }.entries) {
      testWidgets('${tema.key}: letra a 200% não estoura e o alvo tem 48', (
        tester,
      ) async {
        fixarTela(tester, const Size(390, 812));
        await _abrir(
          tester,
          _app(
            tema: tema.value(),
            escala: 2,
            os: _os(placa: 'ABC1D**', modelo: 'Nivus', cor: 'prata'),
          ),
        );

        for (var i = 0; i < 3; i++) {
          expect(tester.takeException(), isNull);
          expect(
            tester.getSize(find.byKey(const Key('vistoria-avancar'))).height,
            greaterThanOrEqualTo(48),
          );
          await _avancar(tester);
        }
        expect(tester.takeException(), isNull);
        expect(
          tester
              .getSize(find.widgetWithText(FilledButton, 'Concluir a coleta'))
              .height,
          greaterThanOrEqualTo(48),
        );
      });
    }
  });

  group('capturas', () {
    final skip = capturasDir == null;
    setUpAll(() async {
      if (skip) return;
      await loadRoboto();
      await loadMaterialIcons();
    });

    for (final tema in AppThemeMode.values) {
      for (final (size, escala) in [
        (const Size(390, 812), 1.0),
        (const Size(360, 800), 2.0),
      ]) {
        testWidgets('coleta-${tema.name}-${size.width.toInt()}', skip: skip, (
          tester,
        ) async {
          fixarTela(tester, size);
          await _abrir(
            tester,
            _app(
              tema: _comRoboto(temaDe(tema)),
              escala: escala,
              os: _os(placa: 'ABC1D**', modelo: 'Nivus', cor: 'prata'),
            ),
          );
          final partes = ['veiculo', 'avarias', 'fotos', 'assinatura'];
          const soAssinatura = bool.fromEnvironment(
            'ERP_CAPTURA_COLETA_ASSINATURA',
          );
          for (var i = 0; i < partes.length; i++) {
            if (!soAssinatura || partes[i] == 'assinatura') {
              await capturar(
                tester,
                'eapadrao-2812-coleta-${partes[i]}-${tema.name}-${size.width.toInt()}',
                pixelRatio: 1,
              );
            }
            expect(tester.takeException(), isNull);
            if (i < partes.length - 1) await _avancar(tester);
          }
        });
      }

      testWidgets('entrega-${tema.name}', skip: skip, (tester) async {
        fixarTela(tester, const Size(390, 812));
        await _abrir(
          tester,
          _app(
            kind: MobileChecklistRunKind.delivery,
            tema: _comRoboto(temaDe(tema)),
            os: _os(placa: 'ABC1D**', modelo: 'Nivus', cor: 'prata'),
          ),
        );
        final partes = ['veiculo', 'avarias', 'fotos', 'assinatura'];
        for (var i = 0; i < partes.length; i++) {
          await capturar(
            tester,
            'vistoria-entrega-${i + 1}-${partes[i]}-${tema.name}-390',
          );
          if (i < partes.length - 1) await _avancar(tester);
        }
      });
    }
  });
}
