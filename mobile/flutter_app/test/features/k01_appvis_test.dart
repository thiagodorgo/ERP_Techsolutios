// k01-appvis — os defeitos visuais do app de campo vistos nas capturas de
// 01/01/2027: cada conserto tem um teste que falha no código de antes.
import 'dart:async';

import 'package:erp_techsolutions_mobile/app/app.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/auth/session_renewal.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/auto_sync_coordinator.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/auth/ui/web_only_screen.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_comparison_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_conclusion.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_stepper.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_vehicle_fields.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/home_screen.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/evidencia_assinatura_telas.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/prestador_telas.dart';
import 'package:erp_techsolutions_mobile/features/commissions/data/commissions_by_patio.dart';
import 'package:erp_techsolutions_mobile/features/commissions/state/commissions_controller.dart';
import 'package:erp_techsolutions_mobile/features/commissions/ui/commissions_screen.dart'
    hide CommissionPatioBlock;
import 'package:erp_techsolutions_mobile/shared/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../capturas/captura_helper.dart';
import '../support/location_gate_test_support.dart';

class _Auth extends AuthNotifier {
  @override
  Future<AuthState> build() async => gateAuthState();
}

class _SemEnvio extends AutoSyncCoordinator {
  @override
  AutoSyncState build() => const AutoSyncState();
  @override
  Future<void> triggerManual() async {}
}

/// O servidor do bootstrap: falha, espera ou responde, como o teste mandar.
class _Servidor implements MobileBootstrapRepository {
  bool falha = true;
  bool guardaQuebrada = false;
  Completer<void>? espera;
  int pedidos = 0;

  @override
  Future<BootstrapSession> fetch(AuthSession? session) async {
    pedidos++;
    await espera?.future;
    if (falha) throw const ApiNetworkError();
    final s = gateSession();
    return BootstrapSession(
      activeTenant: s.activeTenant,
      enabledModules: s.enabledModules,
      permissions: s.permissions,
      user: s.user,
      mobileAppAllowed: true,
      screenAccess: s.screenAccess,
    ).withOwnerKey(sessionKeyOf(session!));
  }

  @override
  Future<BootstrapSession?> restoreCached() async => null;
  @override
  Future<void> cache(BootstrapSession session) async {}
  @override
  Future<void> clearCache() async {
    if (guardaQuebrada) throw StateError('guarda do aparelho');
  }
}

ProviderContainer _container(_Servidor servidor) {
  final c = ProviderContainer(
    overrides: [
      authStateProvider.overrideWith(_Auth.new),
      mobileBootstrapRepositoryProvider.overrideWithValue(servidor),
      autoSyncCoordinatorProvider.overrideWith(_SemEnvio.new),
      webOnlyPendingProvider.overrideWith(
        (_) async => (actions: const <SyncAction>[], photos: 0),
      ),
    ],
  );
  addTearDown(c.dispose);
  return c;
}

Widget _app(ProviderContainer c, Widget tela) => UncontrolledProviderScope(
  container: c,
  child: RepaintBoundary(
    key: capturaKey,
    child: MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: ErpMobileTheme.light(),
      home: tela,
    ),
  ),
);

Future<void> _passar(WidgetTester t, [int quadros = 6]) async {
  for (var i = 0; i < quadros; i++) {
    await t.pump(const Duration(milliseconds: 50));
  }
}

void _tela(WidgetTester t, double largura, double letra) {
  t.view.physicalSize = Size(largura, 844);
  t.view.devicePixelRatio = 1;
  t.platformDispatcher.textScaleFactorTestValue = letra;
  addTearDown(t.view.reset);
  addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
}

/// Toda palavra de cada texto sob [raiz] fica inteira numa linha só.
void _palavrasInteiras(WidgetTester t, Finder raiz) {
  final textos = t.renderObjectList<RenderParagraph>(
    find.descendant(of: raiz, matching: find.byType(RichText)),
  );
  expect(textos, isNotEmpty);
  for (final p in textos) {
    for (final m in RegExp(
      r'[A-Za-zÀ-ÿ]{2,}',
    ).allMatches(p.text.toPlainText())) {
      final caixas = p.getBoxesForSelection(
        TextSelection(baseOffset: m.start, extentOffset: m.end),
      );
      expect(
        {for (final c in caixas) c.top.round()}.length,
        lessThanOrEqualTo(1),
        reason: 'palavra partida: ${m[0]}',
      );
    }
  }
}

void main() {
  setUpAll(() async {
    await loadRoboto();
    await loadMaterialIcons();
  });

  group('8 — o app não fica preso no carregando', () {
    testWidgets('Início: a falha aparece na hora, com Tentar novamente', (
      t,
    ) async {
      _tela(t, 390, 1);
      final servidor = _Servidor()..guardaQuebrada = true;
      await t.pumpWidget(_app(_container(servidor), const HomeScreen()));
      await _passar(t);
      expect(find.byType(CircularProgressIndicator), findsNothing);
      expect(find.text('Tentar novamente'), findsOneWidget);
      expect(t.getCenter(find.text('Tentar novamente')).dx, closeTo(195, 30));
      await capturar(t, '08-inicio-erro');

      // Tentar de novo mostra que está tentando, mesmo com a guarda do
      // aparelho falhando, e volta à falha se não der.
      final antes = servidor.pedidos;
      servidor.espera = Completer<void>();
      await t.tap(find.text('Tentar novamente'));
      await _passar(t);
      expect(servidor.pedidos, antes + 1);
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      servidor.espera!.complete();
      await _passar(t);
      expect(find.text('Tentar novamente'), findsOneWidget);
    });

    testWidgets('as outras telas e a abertura recebem a falha na hora', (
      t,
    ) async {
      final servidor = _Servidor();
      final c = _container(servidor);
      Object? erro;
      unawaited(
        c
            .read(bootstrapSessionProvider.future)
            .then<void>((_) {}, onError: (Object e) => erro = e),
      );
      await _passar(t);
      expect(erro, isA<ApiNetworkError>());
      expect(servidor.pedidos, 1);
    });

    testWidgets('a internet voltou: lê de novo sozinho', (t) async {
      final servidor = _Servidor();
      final c = _container(servidor);
      c.read(networkStatusProvider.notifier).setOffline();
      c.listen(bootstrapSessionProvider, (_, _) {});
      await _passar(t);
      expect(c.read(bootstrapSessionProvider).hasError, isTrue);
      servidor.falha = false;
      c.read(networkStatusProvider.notifier).setOnline();
      await _passar(t);
      expect(c.read(bootstrapSessionProvider).hasValue, isTrue);
      expect(c.read(bootstrapSessionProvider).hasError, isFalse);
    });

    testWidgets('primeira entrada sem resposta: dá para tentar de novo e '
        'entrar', (t) async {
      _tela(t, 390, 1);
      final servidor = _Servidor();
      final c = _container(servidor);
      await t.pumpWidget(_app(c, const WebOnlyScreen()));
      await _passar(t, 10);
      expect(find.text('Seu perfil usa o sistema pela web'), findsNothing);
      final tentar = find.byKey(const Key('web-only-retry'));
      expect(tentar, findsOneWidget);
      expect(find.byKey(const Key('web-only-send')), findsNothing);
      await capturar(t, '08-primeira-entrada-sem-resposta');
      servidor.falha = false;
      await t.tap(tentar);
      await _passar(t, 10);
      expect(c.read(appEntryProvider).value?.allowed, isTrue);
      expect(c.read(appWebOnlyProvider), isFalse);
      expect(tentar, findsNothing);
    });
  });

  group('2 — a faixa de etapas não quebra palavra', () {
    for (final largura in const [360.0, 390.0]) {
      for (final letra in const [1.0, 1.3]) {
        testWidgets('$largura px, letra $letra', (t) async {
          _tela(t, largura, letra);
          await t.pumpWidget(
            MaterialApp(
              theme: ErpMobileTheme.light(),
              home: const Scaffold(
                body: Padding(
                  padding: EdgeInsets.all(28),
                  child: WorkOrderStepper(
                    serviceType: WorkOrderServiceType.tow,
                    status: WorkOrderStatus.inService,
                  ),
                ),
              ),
            ),
          );
          final umaLinha = t.getSize(find.text('Início')).height;
          for (final palavra in const ['Coleta', 'Entrega', 'Conclusão']) {
            expect(
              t.getSize(find.text(palavra)).height,
              umaLinha,
              reason: '$palavra em uma linha',
            );
          }
          expect(t.takeException(), isNull);
        });
      }
    }
  });

  group('5 — Sim e Não dentro da borda do campo', () {
    for (final letra in const [1.0, 1.3]) {
      testWidgets('letra $letra', (t) async {
        _tela(t, 360, letra);
        final placa = TextEditingController();
        addTearDown(placa.dispose);
        await t.pumpWidget(
          MaterialApp(
            theme: ErpMobileTheme.light(),
            home: Scaffold(
              body: Padding(
                padding: const EdgeInsets.all(28),
                child: WorkOrderVehicleFields(
                  isVehicle: null,
                  onAnswer: (_) {},
                  plateController: placa,
                ),
              ),
            ),
          ),
        );
        await t.pumpAndSettle();
        final campo = t.getRect(find.byType(InputDecorator).first);
        final rotulo = t.getRect(find.textContaining('É um serviço'));
        // A parte pintada da opção, sem a folga de toque.
        final sim = t.getRect(
          find
              .descendant(
                of: find.byKey(const Key('work-order-vehicle-yes')),
                matching: find.byType(Material),
              )
              .first,
        );
        expect(sim.left - campo.left, greaterThanOrEqualTo(8));
        expect(sim.top, greaterThanOrEqualTo(rotulo.bottom));
        expect(campo.bottom - sim.bottom, greaterThanOrEqualTo(4));
      });
    }
  });

  group('4 — a linha Veículo da conclusão', () {
    WorkOrder os({String? placa, String? modelo, String? cor}) => WorkOrder(
      localId: 'wo-k01',
      tenantId: 't1',
      code: 'OS-2891',
      title: 'Remoção',
      customerName: 'Cliente',
      serviceAddress: 'Rua Exemplo, 1',
      status: WorkOrderStatus.inService,
      priority: WorkOrderPriority.normal,
      syncStatus: SyncStatus.synced,
      createdAt: DateTime.utc(2027),
      serviceType: WorkOrderServiceType.tow,
      attendedVehiclePlateMasked: placa,
      attendedVehicleModel: modelo,
      attendedVehicleColor: cor,
    );

    test('mostra o veículo atendido, não o número da OS', () {
      final s = WorkOrderConclusionSummary.fromWorkOrder(
        os(placa: 'ABC1D**', modelo: 'Onix 1.0', cor: 'Prata'),
      );
      expect(s.assetLabel, 'Veículo');
      expect(s.assetValue, 'ABC1D** · Onix 1.0 · Prata');
    });

    test('sem dado do veículo, a linha não aparece', () {
      final s = WorkOrderConclusionSummary.fromWorkOrder(os(modelo: ' '));
      expect(s.assetLabel, isNull);
      expect(s.assetValue, isNull);
    });
  });

  testWidgets('3 — Coleta x Entrega mostra a quantidade de fotos e o rótulo '
      'da opção, na tela e no que é enviado', (t) async {
    _tela(t, 390, 1);
    final usuario = gateSession().user;
    final sessao = BootstrapSession(
      user: usuario,
      activeTenant: const TenantContext(
        tenantId: 't1',
        displayName: 'Pátio Sul',
      ),
      enabledModules: const [],
      permissions: const PermissionSet({
        'checklist_runs:read',
        'checklist_runs:update',
      }),
    );
    const modelo = MobileChecklistSchema(
      id: 's1',
      checklistId: 'cl-1',
      version: 'v1',
      title: 'Vistoria',
      fields: [
        MobileChecklistField(
          id: 'fotos',
          type: MobileChecklistFieldType.photoUpload,
          label: 'Fotos do veículo',
          required: false,
          order: 1,
        ),
        MobileChecklistField(
          id: 'painel',
          type: MobileChecklistFieldType.photoUpload,
          label: 'Foto do painel',
          required: false,
          order: 2,
        ),
        MobileChecklistField(
          id: 'estado',
          type: MobileChecklistFieldType.singleChoice,
          label: 'Estado geral',
          required: false,
          order: 3,
          options: [
            MobileChecklistFieldOption(value: 'ok', label: 'Sem avaria'),
            MobileChecklistFieldOption(value: 'damaged', label: 'Com avaria'),
          ],
        ),
      ],
    );
    final agora = DateTime.utc(2027);
    MobileChecklistAnswer foto(String campo, String id) =>
        MobileChecklistAnswer(fieldId: campo, textValue: id, answeredAt: agora);
    MobileChecklistRun vistoria(
      String id,
      MobileChecklistRunKind fase,
      String estado,
    ) => MobileChecklistRun(
      localId: id,
      tenantId: 't1',
      checklistId: 'cl-1',
      workOrderId: 'wo-1',
      schemaVersion: 'v1',
      status: MobileChecklistRunStatus.completed,
      kind: fase,
      executedByUserId: usuario.userId,
      startedAt: agora,
      syncStatus: SyncStatus.synced,
      answers: {
        'fotos': foto('fotos', 'clatt-local-$id'),
        'painel': foto('painel', 'clatt-local-painel-$id'),
        'estado': MobileChecklistAnswer(
          fieldId: 'estado',
          choiceValue: estado,
          answeredAt: agora,
        ),
      },
    );
    final guarda = InMemoryChecklistLocalStore(schemas: [modelo]);
    await guarda.saveRun(
      vistoria('c', MobileChecklistRunKind.collection, 'ok'),
    );
    await guarda.saveRun(
      vistoria('e', MobileChecklistRunKind.delivery, 'damaged'),
    );
    for (final (run, n) in const [('c', 3), ('e', 1)]) {
      for (var i = 0; i < n; i++) {
        await guarda.saveAttachment(
          MobileChecklistAttachmentMetadata(
            localId: 'clatt-local-$run$i',
            runId: run,
            fieldId: 'fotos',
            fileName: 'foto.jpg',
            mimeType: 'image/jpeg',
            sizeBytes: 3,
            syncStatus: SyncStatus.synced,
          ),
        );
      }
    }
    final fila = InMemorySyncQueueRepository();
    final repo = ChecklistRepository(
      session: sessao,
      syncQueue: fila,
      actionFactory: SyncActionFactory(),
      localStore: guarda,
      remoteApi: const PendingBackendChecklistRemoteApi(),
    );
    await t.pumpWidget(
      ProviderScope(
        overrides: [
          bootstrapSessionProvider.overrideWith((_) async => sessao),
          checklistRepositoryProvider.overrideWithValue(repo),
        ],
        child: RepaintBoundary(
          key: capturaKey,
          child: MaterialApp.router(
            debugShowCheckedModeBanner: false,
            theme: ErpMobileTheme.light(),
            routerConfig: GoRouter(
              routes: [
                GoRoute(
                  path: '/',
                  builder: (_, _) => const ChecklistComparisonScreen(
                    checklistId: 'cl-1',
                    workOrderId: 'wo-1',
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(find.textContaining('clatt-local'), findsNothing);
    expect(find.text('3 fotos'), findsOneWidget);
    expect(find.text('1 foto'), findsOneWidget);
    // Anexo que não está neste aparelho: há foto, sem quantidade inventada.
    expect(find.text('Com foto'), findsNWidgets(2));
    expect(find.text('Sem avaria'), findsOneWidget);
    expect(find.text('Com avaria'), findsOneWidget);
    await capturar(t, '03-coleta-x-entrega');

    await t.ensureVisible(find.byKey(const Key('record-divergences')));
    await t.tap(find.byKey(const Key('record-divergences')));
    await t.pumpAndSettle();
    final enviado = (await fila.actionsForTenant('t1')).single.payload;
    expect('${enviado['observation']}', isNot(contains('clatt-local')));
    expect('${enviado['observation']}', contains('coleta "3 fotos"'));
    expect(enviado['field_ids'], ['fotos', 'painel', 'estado']);
  });

  testWidgets('6 — o calendário do app abre em português', (t) async {
    _tela(t, 390, 1);
    final mundo = GateWorld(accepted: true, cacheBootstrap: true)..signIn();
    await t.pumpWidget(
      ProviderScope(
        overrides: mundo.overrides,
        child: const RepaintBoundary(key: capturaKey, child: ErpMobileApp()),
      ),
    );
    for (var i = 0; i < 24; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    await settleGate(t, frames: 30);
    unawaited(
      showDatePicker(
        context: t.element(find.byType(Scaffold).first),
        initialDate: DateTime(2027),
        firstDate: DateTime(2027),
        lastDate: DateTime(2027, 12, 31),
      ),
    );
    await _passar(t, 10);
    expect(find.text('janeiro de 2027'), findsOneWidget);
    expect(find.text('Cancelar'), findsOneWidget);
    expect(find.text('Select date'), findsNothing);
    await capturar(t, '06-calendario');
    await t.pumpWidget(const SizedBox.shrink());
    await t.pump(const Duration(minutes: 1));
  });

  // -- Retoques dos lotes de telas enxutas ---------------------------------

  for (final largura in const [360.0, 390.0]) {
    for (final letra in const [1.0, 1.3]) {
      testWidgets('atendimento: faixa de borda a borda sob o cabeçalho, sem '
          'quebrar palavra — $largura px, letra $letra', (t) async {
        _tela(t, largura, letra);
        await t.pumpWidget(await guinchoApp(GuinchoCenario.of('pronta')));
        await t.pumpAndSettle();
        expect(t.takeException(), isNull);
        final faixa = t.getRect(find.byType(CampoPassos));
        final topo = t.getRect(find.byType(MobileScreenHeader));
        expect(faixa.left, 0);
        expect(faixa.width, largura);
        expect(faixa.top, closeTo(topo.bottom, 1));
        Size etapa(String nome) => t.getSize(
          find.descendant(
            of: find.byType(CampoPassos),
            matching: find.text(nome),
          ),
        );
        expect(etapa('Conclusão').height, etapa('Início').height);
        // O serviço foi para o subtítulo.
        expect(find.text('Reboque leve'), findsNothing);
        expect(
          find.text('OS-2891 · Reboque leve · Indústria Alfa Ltda'),
          findsOneWidget,
        );
        // Sem endereço: só a frase, sem botão que não abre nada.
        expect(find.text('Pátio sem endereço informado'), findsOneWidget);
        expect(find.text('Abrir no GPS'), findsNothing);
        expect(find.text('Sem endereço para abrir no GPS'), findsNothing);
        // Concluir OS com a cor das outras ações principais.
        final concluir = t.widget<FilledButton>(
          find.widgetWithText(FilledButton, 'Concluir OS'),
        );
        expect(concluir.onPressed, isNotNull);
        expect(concluir.style?.backgroundColor, isNull);
        await capturar(t, 'atendimento-pronta-${largura.toInt()}-$letra');
      });
    }
  }

  testWidgets('vistoria com um item por responder diz "falta 1"', (t) async {
    _tela(t, 390, 1);
    await t.pumpWidget(await guinchoApp(GuinchoCenario.of('entrega')));
    await t.pumpAndSettle();
    await t.scrollUntilVisible(
      find.text('falta 1'),
      200,
      scrollable: find.byType(Scrollable).first,
    );
    expect(find.text('faltam 1'), findsNothing);
    await capturar(t, 'atendimento-falta-1');
  });

  testWidgets('sem anexo: o estado vazio padrão, longe do botão', (t) async {
    _tela(t, 390, 1);
    await t.pumpWidget(
      RepaintBoundary(
        key: capturaKey,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: ErpMobileTheme.light(),
          home: RegistroEvidenciaTela(
            codigoOs: 'OS-2891',
            arquivos: const [],
            onAnexar: () {},
          ),
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(find.widgetWithText(CampoVazio, 'Nada anexado'), findsOneWidget);
    expect(
      t.getTopLeft(find.text('Nada anexado')).dy -
          t.getBottomLeft(find.byType(CampoBotaoPrincipal)).dy,
      greaterThan(40),
    );
    await capturar(t, 'anexos-vazio');
  });

  for (final n in const [1, 2]) {
    testWidgets('comissões com $n mês(es): rótulo certo e barra só quando há o '
        'que comparar', (t) async {
      _tela(t, 390, 1);
      const patio = CommissionPatio(id: 't1', name: 'Pátio Central');
      await t.pumpWidget(
        ProviderScope(
          overrides: [
            bootstrapSessionProvider.overrideWith((_) async => gateSession()),
            commissionPatiosProvider.overrideWithValue(const [
              CommissionPatioEntry(patio: patio, isCurrent: true),
            ]),
            commissionsControllerProvider.overrideWith(
              () => _Comissoes(patio, n),
            ),
          ],
          child: RepaintBoundary(
            key: capturaKey,
            child: MaterialApp.router(
              debugShowCheckedModeBanner: false,
              theme: ErpMobileTheme.light(),
              routerConfig: GoRouter(
                routes: [
                  GoRoute(
                    path: '/',
                    builder: (_, _) => const CommissionsScreen(),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
      await _passar(t, 10);
      expect(find.textContaining('1 MESES'), findsNothing);
      expect(find.text('ESTE MÊS'), n == 1 ? findsOneWidget : findsNothing);
      expect(
        find.text('ÚLTIMOS 2 MESES'),
        n == 2 ? findsOneWidget : findsNothing,
      );
      expect(
        find.byWidgetPredicate((w) => '${w.runtimeType}' == '_MonthBars'),
        n == 1 ? findsNothing : findsOneWidget,
      );
      await capturar(t, 'comissoes-$n-mes');
    });
  }

  group('10 — nenhuma palavra partida', () {
    for (final (largura, letra) in const [
      (360.0, 1.0),
      (360.0, 1.5),
      (390.0, 1.5),
    ]) {
      final nome = '${largura.toInt()}-$letra';
      testWidgets('blocos do Seu dia · $nome', (t) async {
        _tela(t, largura, letra);
        await t.pumpWidget(
          MaterialApp(
            theme: ErpMobileTheme.light(),
            home: Scaffold(
              body: Padding(
                padding: const EdgeInsets.all(16),
                child: Row(
                  children: [
                    for (final rotulo in ['OS hoje', 'Andamento', 'A enviar'])
                      Expanded(
                        child: Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 5),
                          child: MobileStatTile(
                            value: '1',
                            label: rotulo,
                            color: Colors.black,
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ),
        );
        _palavrasInteiras(t, find.byType(Scaffold));
      });

      testWidgets('Privacidade · Localização · $nome', (t) async {
        _tela(t, largura, letra);
        final w = AparWorld(
          consent: FixedConsentStore(consentState('nao-decidiu')),
        );
        await t.pumpWidget(aparApp(w, send: true, gps: true));
        await t.pumpAndSettle();
        expect(find.byType(MobileStatusBlock), findsNWidgets(3));
        for (var i = 0; i < 3; i++) {
          _palavrasInteiras(t, find.byType(MobileStatusBlock).at(i));
        }
        final titulo = t.renderObject<RenderParagraph>(
          find.descendant(
            of: find.text('Privacidade · Localização'),
            matching: find.byType(RichText),
          ),
        );
        expect(titulo.didExceedMaxLines, isFalse);
        expect(t.takeException(), isNull);
        await capturar(t, '10-localizacao-$nome');
      });

      testWidgets('Estoque do técnico · $nome', (t) async {
        _tela(t, largura, letra);
        await t.pumpWidget(
          MaterialApp(
            theme: ErpMobileTheme.light(),
            builder: (_, child) =>
                RepaintBoundary(key: capturaKey, child: child),
            home: const EstoqueTecnicoTela(
              viatura: 'Unidade 03',
              responsavel: 'Técnico de plantão',
              pecas: [
                PecaEstoque(
                  nome: 'Disjuntor tripolar',
                  saldo: '6 un',
                  codigo: 'ELE-0102',
                  disponivel: 6,
                ),
              ],
            ),
          ),
        );
        await t.pumpAndSettle();
        await t.tap(find.textContaining('Disjuntor tripolar').first);
        await t.pumpAndSettle();
        expect(find.text('RESPONSÁVEL'), findsOneWidget);
        _palavrasInteiras(t, find.byType(EstoqueTecnicoTela));
        expect(t.takeException(), isNull);
        await capturar(t, '10-estoque-$nome');
      });
    }
  });
}

class _Comissoes extends CommissionsController {
  _Comissoes(this.patio, this.n);

  final CommissionPatio patio;
  final int n;

  @override
  Map<String, CommissionPatioState> build() => {
    patio.id: CommissionPatioState(
      loading: false,
      loadedAt: DateTime(2027, 1, 1, 14, 32),
      block: CommissionPatioBlock.loaded(
        patio,
        CommissionPatioData(
          totalCents: 12345,
          count: 1,
          calculations: const [],
          months: [
            for (final m in CommissionMonth.lastMonths(
              DateTime(2027),
              count: n,
            ))
              CommissionMonthSummary(month: m, totalCents: 12345, count: 1),
          ],
        ),
      ),
    ),
  };

  @override
  Future<void> open(List<CommissionPatio> patios) async {}
}
