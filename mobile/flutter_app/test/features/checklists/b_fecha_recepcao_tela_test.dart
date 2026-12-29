// B-FECHA-RECEPCAO-TELA (F4) — "Dados da recepção" no app: toque, fila local,
// conflito resolvido pela pessoa, sugestões do checklist e a porta de concluir.
// Capturas nos 3 temas só com `ERP_CAPTURAS_DIR` (fora do repositório).
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/mobile_gates.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/auto_sync_coordinator.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_entry_photo_upload.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_reception_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_reception_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_entry_photo.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_reception_draft.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_reception_suggestion.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/yard_reception_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../../capturas/captura_helper.dart';

const _processo = 'processo-1';
final _tenant = devBootstrapSession.activeTenant.tenantId;
final _usuario = devBootstrapSession.user.userId;

BootstrapSession _sessao(Set<String> chaves) => BootstrapSession(
  activeTenant: devBootstrapSession.activeTenant,
  user: devBootstrapSession.user,
  enabledModules: const [
    EnabledModule(id: 'patios', title: 'Pátios', route: '/yard-processes'),
  ],
  permissions: PermissionSet({'impound:read', ...chaves}),
);

const _tudo = {'impound:inspect'};

/// A vistoria do servidor, respondida pelo mesmo contrato do app.
class _Servidor {
  int revisao = 1;
  final campos = <String, String?>{};
  String? concluidaEm;
  bool falha = false;
  int conclusoes = 0;
  int recusaConclusao = 0;
  final gravacoes = <Map<String, dynamic>>[];

  static const _chaves = {
    'bodywork_state': 'bodyworkState',
    'paint_state': 'paintState',
    'tires_state': 'tiresState',
    'internal_objects': 'internalObjects',
    'missing_equipment': 'missingEquipment',
  };

  void preencher() {
    for (final nome in _chaves.values) {
      campos[nome] = 'Conferido';
    }
  }

  Map<String, dynamic> get _vistoria => {
    'processId': _processo,
    'completedAt': concluidaEm,
    ...campos,
  };

  Dio get cliente => Dio()
    ..interceptors.add(
      InterceptorsWrapper(
        onRequest: (pedido, handler) {
          void recusar(int? status, [String? motivo]) => handler.reject(
            DioException(
              requestOptions: pedido,
              type: status == null
                  ? DioExceptionType.connectionError
                  : DioExceptionType.badResponse,
              response: status == null
                  ? null
                  : Response(
                      requestOptions: pedido,
                      statusCode: status,
                      data: {
                        'error': {'reason': motivo},
                      },
                    ),
            ),
          );
          void responder(Object dados) =>
              handler.resolve(Response(requestOptions: pedido, data: dados));
          if (falha) return recusar(null);
          if (pedido.method == 'GET') {
            return responder({
              'inspection': _vistoria,
              'draftRevision': 'r$revisao',
            });
          }
          if (pedido.method == 'POST') {
            if (recusaConclusao != 0) return recusar(recusaConclusao);
            conclusoes++;
            concluidaEm = '2026-12-29T12:00:00Z';
            return responder({'data': _vistoria});
          }
          final corpo = Map<String, dynamic>.from(pedido.data as Map);
          if (corpo['expected_draft_revision'] != 'r$revisao') {
            return recusar(409, 'entry_draft_conflict');
          }
          gravacoes.add(corpo);
          for (final entrada in _chaves.entries) {
            if (corpo.containsKey(entrada.key)) {
              campos[entrada.value] = corpo[entrada.key] as String?;
            }
          }
          revisao++;
          responder({
            'data': {..._vistoria, 'draftRevision': 'r$revisao'},
          });
        },
      ),
    );
}

class _SemFotos implements YardEntryPhotoApi {
  @override
  Future<YardInspectionPhotos> fetchInspection(String processId) async =>
      (exists: true, storedPositions: <String>{});

  @override
  Future<void> openInspection(String processId, DateTime inspectedAt) async {}

  @override
  Future<String> upload(YardEntryPhotoDraft draft, Uint8List bytes) async =>
      'stored';
}

class _Rede extends NetworkStatusNotifier {
  _Rede(this._status);
  final NetworkStatus _status;
  @override
  NetworkStatus build() => _status;
}

class _SemPassada extends AutoSyncCoordinator {
  @override
  AutoSyncState build() => const AutoSyncState();
}

class _Mundo {
  _Mundo() {
    addTearDown(db.close);
  }

  final servidor = _Servidor();
  final db = AppDatabase.openInMemory();
  final local = InMemoryChecklistLocalStore();
  late final api = YardReceptionApi(servidor.cliente);
  late final store = YardReceptionStore(
    db,
    api,
    tenantId: _tenant,
    userId: _usuario,
    isCurrentSession: () => true,
  );
  late GoRouter router;

  Future<void> enfileirar(String revisao, YardReceptionField campo, String v) =>
      store.enqueue(
        YardReceptionDraft.fromResponse(_processo, revisao, {
          'processId': _processo,
        }),
        {campo: v},
      );

  Future<void> checklistConcluido() async {
    MobileChecklistField campo(String id, String rotulo, int ordem) =>
        MobileChecklistField(
          id: id,
          type: MobileChecklistFieldType.singleChoice,
          label: rotulo,
          required: false,
          order: ordem,
        );
    await local.saveSchema(
      MobileChecklistSchema(
        id: 'modelo',
        checklistId: 'modelo',
        version: '1',
        title: 'Vistoria',
        fields: [
          campo('a', 'Estepe', 0),
          campo('b', 'Pneus t d', 1),
          campo('c', 'Paralama d', 2),
          campo('d', 'Macaco', 3),
        ],
      ),
    );
    await local.saveRun(
      MobileChecklistRun(
        localId: 'run-1',
        tenantId: _tenant,
        checklistId: 'modelo',
        workOrderId: _processo,
        schemaVersion: '1',
        status: MobileChecklistRunStatus.completed,
        executedByUserId: _usuario,
        startedAt: DateTime.utc(2026, 12, 29, 9),
        completedAt: DateTime.utc(2026, 12, 29, 10),
        syncStatus: SyncStatus.pending,
        kind: MobileChecklistRunKind.yardEntry,
        answers: {
          for (final (id, valor) in const [('a', 'N'), ('b', 'A'), ('c', 'A')])
            id: MobileChecklistAnswer(
              fieldId: id,
              choiceValue: valor,
              answeredAt: DateTime.utc(2026, 12, 29, 10),
            ),
        },
      ),
    );
  }

  Future<void> abrir(
    WidgetTester t, {
    Set<String> chaves = _tudo,
    bool offline = false,
    ThemeData? tema,
  }) async {
    router = GoRouter(
      initialLocation: yardReceptionLocation(_processo),
      routes: [
        GoRoute(
          path: '/yard-processes/:processId/reception',
          builder: (_, state) => YardReceptionScreen(
            processId: state.pathParameters['processId']!,
          ),
        ),
        GoRoute(
          path: '/yard-processes/:processId/entry-photos',
          builder: (_, _) => const Scaffold(body: Text('tela de fotos')),
        ),
      ],
    );
    addTearDown(router.dispose);
    await t.pumpWidget(
      ProviderScope(
        key: UniqueKey(),
        overrides: [
          bootstrapSessionProvider.overrideWith((_) async => _sessao(chaves)),
          networkStatusProvider.overrideWith(
            () => _Rede(offline ? NetworkStatus.offline : NetworkStatus.online),
          ),
          autoSyncCoordinatorProvider.overrideWith(_SemPassada.new),
          yardReceptionStoreProvider.overrideWithValue(store),
          yardReceptionApiProvider.overrideWithValue(api),
          yardEntryPhotoApiProvider.overrideWithValue(_SemFotos()),
          checklistRepositoryProvider.overrideWithValue(
            ChecklistRepository(
              session: devBootstrapSession,
              syncQueue: InMemorySyncQueueRepository(),
              actionFactory: SyncActionFactory(),
              localStore: local,
              remoteApi: PendingBackendChecklistRemoteApi(),
            ),
          ),
        ],
        child: RepaintBoundary(
          key: capturaKey,
          child: MaterialApp.router(
            debugShowCheckedModeBanner: false,
            theme: tema,
            routerConfig: router,
          ),
        ),
      ),
    );
    await t.pumpAndSettle();
  }
}

Finder _campo(YardReceptionField f) => find.byKey(Key('recepcao-${f.name}'));

String _texto(WidgetTester t, YardReceptionField f) =>
    t.widget<TextField>(_campo(f)).controller!.text;

Future<void> _digitar(
  WidgetTester t,
  YardReceptionField f,
  String valor,
) async {
  await t.ensureVisible(_campo(f));
  await t.enterText(_campo(f), valor);
  FocusManager.instance.primaryFocus?.unfocus();
  await t.pumpAndSettle();
}

Future<void> _tocar(WidgetTester t, Finder alvo) async {
  await t.ensureVisible(alvo);
  await t.pumpAndSettle();
  await t.tap(alvo);
  await t.pumpAndSettle();
}

const _lataria = YardReceptionField.bodyworkState;
const _pintura = YardReceptionField.paintState;
const _concluir = Key('recepcao-concluir');

void main() {
  testWidgets('sair do campo envia só o que mudou, com a revisão lida', (
    t,
  ) async {
    final m = _Mundo()..servidor.campos['paintState'] = 'Original';
    await m.abrir(t);
    expect(_texto(t, _pintura), 'Original');
    await _digitar(t, _lataria, 'Porta amassada');
    expect(m.servidor.gravacoes, [
      {'expected_draft_revision': 'r1', 'bodywork_state': 'Porta amassada'},
    ]);
    expect(await m.store.pending(_processo), isEmpty);
    await _digitar(t, _lataria, 'Porta amassada');
    expect(m.servidor.gravacoes, hasLength(1));
    // Apagar o campo manda texto vazio, que o servidor entende como limpar.
    await _digitar(t, _lataria, '');
    expect(m.servidor.gravacoes.last['bodywork_state'], '');
  });

  testWidgets('sem internet fica no aparelho, sobrevive a reabrir e não há '
      'Concluir', (t) async {
    final m = _Mundo();
    await m.abrir(t, offline: true);
    expect(find.textContaining('Sem internet:'), findsOneWidget);
    await _digitar(t, _lataria, 'Risco na porta');
    expect(
      find.text('Guardado no aparelho, aguardando envio.'),
      findsOneWidget,
    );
    expect(find.byKey(_concluir), findsNothing);
    expect(m.servidor.gravacoes, isEmpty);

    await m.abrir(t, offline: true);
    expect(_texto(t, _lataria), 'Risco na porta');

    // Com conexão e servidor sem nada no campo, envia sem perguntar.
    await m.abrir(t);
    expect(find.byKey(const Key('recepcao-conflito')), findsNothing);
    expect(m.servidor.campos['bodyworkState'], 'Risco na porta');
    expect(await m.store.pending(_processo), isEmpty);
  });

  testWidgets('conflito: nada vai ao servidor sem a escolha; "Enviar o meu" '
      'manda com a revisão nova', (t) async {
    final m = _Mundo()
      ..servidor.revisao = 2
      ..servidor.campos['bodyworkState'] = 'Sem avarias';
    await m.enfileirar('r1', _lataria, 'Porta amassada');
    await m.abrir(t);
    expect(find.byKey(const Key('recepcao-conflito')), findsOneWidget);
    expect(find.textContaining('No servidor: "Sem avarias"'), findsOneWidget);
    expect(_texto(t, _lataria), 'Porta amassada');
    expect(m.servidor.gravacoes, isEmpty);
    expect(find.byKey(_concluir), findsNothing);

    await _tocar(t, find.text('Enviar o meu'));
    expect(m.servidor.gravacoes, [
      {'expected_draft_revision': 'r2', 'bodywork_state': 'Porta amassada'},
    ]);
    expect(find.byKey(const Key('recepcao-conflito')), findsNothing);
    expect(await m.store.pending(_processo), isEmpty);
  });

  testWidgets('conflito: "Usar o do servidor" pede confirmação e descarta', (
    t,
  ) async {
    final m = _Mundo()
      ..servidor.revisao = 2
      ..servidor.campos['bodyworkState'] = 'Sem avarias';
    await m.enfileirar('r1', _lataria, 'Porta amassada');
    await m.abrir(t);
    await _tocar(t, find.text('Usar o do servidor'));
    await _tocar(t, find.text('Voltar'));
    expect(await m.store.pending(_processo), hasLength(1));
    await _tocar(t, find.text('Usar o do servidor'));
    await _tocar(t, find.text('Descartar'));
    expect(await m.store.pending(_processo), isEmpty);
    expect(_texto(t, _lataria), 'Sem avarias');
    expect(m.servidor.gravacoes, isEmpty);
  });

  testWidgets('resposta pronta só entra no toque e pergunta antes de trocar', (
    t,
  ) async {
    final m = _Mundo();
    await m.abrir(t);
    expect(_texto(t, _pintura), '');
    await _tocar(t, find.byKey(const Key('recepcao-pronta-paintState')));
    expect(m.servidor.campos['paintState'], 'Sem riscos aparentes');
    await _digitar(t, _pintura, 'Riscada');
    await _tocar(t, find.byKey(const Key('recepcao-pronta-paintState')));
    await _tocar(t, find.text('Voltar'));
    expect(_texto(t, _pintura), 'Riscada');
  });

  testWidgets('sugestões do checklist: só no toque, nunca para pintura e '
      'objetos internos', (t) async {
    final m = _Mundo();
    await m.checklistConcluido();
    await m.abrir(t);
    expect(find.text('Do checklist: Estepe'), findsOneWidget);
    expect(find.text('Do checklist: Pneus t d: Avariado'), findsOneWidget);
    expect(find.text('Do checklist: Paralama d: Avariado'), findsOneWidget);
    expect(find.byKey(const Key('recepcao-sugestao-paintState')), findsNothing);
    expect(
      find.byKey(const Key('recepcao-sugestao-internalObjects')),
      findsNothing,
    );
    expect(m.servidor.gravacoes, isEmpty);
    await _tocar(t, find.byKey(const Key('recepcao-sugestao-tiresState')));
    expect(m.servidor.campos['tiresState'], 'Pneus t d: Avariado');
  });

  testWidgets('concluir: aponta o que falta, confirma e trava os campos', (
    t,
  ) async {
    final m = _Mundo();
    await m.abrir(t);
    await _tocar(t, find.byKey(_concluir));
    expect(
      find.textContaining('Ainda falta: Lataria, Pintura, Pneus'),
      findsOneWidget,
    );
    expect(m.servidor.conclusoes, 0);

    m.servidor.preencher();
    await m.abrir(t);
    await _tocar(t, find.byKey(_concluir));
    await _tocar(t, find.text('Voltar'));
    expect(m.servidor.conclusoes, 0);
    await _tocar(t, find.byKey(_concluir));
    await _tocar(t, find.widgetWithText(TextButton, 'Concluir'));
    expect(m.servidor.conclusoes, 1);
    expect(find.textContaining('Vistoria concluída em'), findsOneWidget);
    expect(find.byKey(_concluir), findsNothing);
    expect(t.widget<TextField>(_campo(_lataria)).enabled, isFalse);
  });

  testWidgets('recusa do servidor ao concluir: mensagem, nada concluído', (
    t,
  ) async {
    final m = _Mundo()
      ..servidor.preencher()
      ..servidor.recusaConclusao = 409;
    await m.abrir(t);
    await _tocar(t, find.byKey(_concluir));
    await _tocar(t, find.widgetWithText(TextButton, 'Concluir'));
    expect(
      find.textContaining('Ainda falta algum dado ou foto'),
      findsOneWidget,
    );
    expect(find.byKey(_concluir), findsOneWidget);
  });

  testWidgets('permissão: sem chave bloqueia; só registrar entrada preenche '
      'e não conclui', (t) async {
    final m = _Mundo();
    await m.abrir(t, chaves: const {});
    expect(find.text('Acesso não permitido'), findsOneWidget);
    expect(find.byType(TextField), findsNothing);
    await m.abrir(t, chaves: const {'impound:record_entry_inspection'});
    expect(find.byType(TextField), findsWidgets);
    expect(find.byKey(_concluir), findsNothing);
    expect(canOpenYardReception(null), isFalse);
  });

  testWidgets('falha de leitura sem nada no aparelho mostra erro e nova '
      'tentativa; alvo de toque de 44', (t) async {
    final m = _Mundo()..servidor.falha = true;
    await m.abrir(t);
    expect(find.text('Não foi possível carregar'), findsOneWidget);
    m.servidor.falha = false;
    await _tocar(t, find.text('Tentar de novo'));
    expect(find.byType(TextField), findsWidgets);
    for (final alvo in [
      find.byKey(const Key('recepcao-pronta-bodyworkState')),
      find.byKey(_concluir),
    ]) {
      expect(t.getSize(alvo).height, greaterThanOrEqualTo(44));
    }
    await t.tap(find.byTooltip('Voltar'));
    await t.pumpAndSettle();
    expect(find.text('tela de fotos'), findsOneWidget);
  });

  test('sugestão: sem resposta ou "Sim" não vira afirmação', () {
    const schema = MobileChecklistSchema(
      id: 'm',
      checklistId: 'm',
      version: '1',
      title: 'm',
      fields: [
        MobileChecklistField(
          id: 'a',
          type: MobileChecklistFieldType.singleChoice,
          label: 'Estepe',
          required: false,
          order: 0,
        ),
      ],
    );
    expect(suggestReception(schema, const {}), isEmpty);
    expect(
      suggestReception(schema, {
        'a': MobileChecklistAnswer(
          fieldId: 'a',
          choiceValue: 'S',
          answeredAt: DateTime.utc(2026),
        ),
      }),
      isEmpty,
    );
  });

  group('capturas', () {
    final skip = capturasDir == null;
    setUpAll(() async {
      if (skip) return;
      await loadRoboto();
      await loadMaterialIcons();
    });
    for (final (modo, nome) in const [
      (AppThemeMode.light, 'claro'),
      (AppThemeMode.dark, 'escuro'),
      (AppThemeMode.highContrast, 'alto-contraste'),
    ]) {
      testWidgets('tema $nome', (t) async {
        fixarTela(t, const Size(390, 812));
        const letra = ButtonStyle(
          textStyle: WidgetStatePropertyAll(
            TextStyle(fontFamily: 'Roboto', fontWeight: FontWeight.w700),
          ),
        );
        final base = temaDe(modo);
        final tema = base.copyWith(
          textButtonTheme: TextButtonThemeData(
            style: letra.merge(base.textButtonTheme.style),
          ),
          outlinedButtonTheme: OutlinedButtonThemeData(
            style: letra.merge(base.outlinedButtonTheme.style),
          ),
          filledButtonTheme: FilledButtonThemeData(
            style: letra.merge(base.filledButtonTheme.style),
          ),
        );
        final m = _Mundo()..servidor.campos['internalObjects'] = 'Cadeirinha';
        await m.checklistConcluido();
        await m.abrir(t, tema: tema);
        await capturar(t, 'recepcao-$nome');
        await m.enfileirar('r0', _lataria, 'Porta traseira amassada');
        await m.abrir(t, tema: tema);
        await capturar(t, 'recepcao-conflito-$nome');
        await m.abrir(t, tema: tema, offline: true);
        await capturar(t, 'recepcao-sem-internet-$nome');
      }, skip: skip);
    }
  });
}
