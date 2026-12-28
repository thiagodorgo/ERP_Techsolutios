// B-FECHA-VISTORIA-FOTOS (F3b) — "Fotos da entrada": o caminho da vistoria do
// pátio até as fotos, os estados da tela, o portão G10 e as capturas nos 3 temas
// (fora do repositório, só com `ERP_CAPTURAS_DIR`).
import 'dart:typed_data';

import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/mobile_gates.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/auto_sync_coordinator.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_entry_photo_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_entry_photo_upload.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_entry_photo.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_process_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_run_screen.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/yard_entry_photos_screen.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/yard_processes_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../../capturas/captura_helper.dart';

const _processo = 'processo-1';
final _dono = (
  tenantId: devBootstrapSession.activeTenant.tenantId,
  userId: devBootstrapSession.user.userId,
);

const _nomes = [
  'Frente do veículo',
  'Traseira do veículo',
  'Lateral esquerda',
  'Lateral direita',
  'Teto',
  'Painel',
  'Compartimento do motor',
  'Identificação do chassi',
  'Hodômetro',
  'Objetos no interior',
  'Avarias',
  'Foto adicional 1',
  'Foto adicional 2',
  'Foto adicional 3',
  'Foto adicional 4',
  'Foto adicional 5',
  'Foto adicional 6',
  'Foto adicional 7',
];

/// 18 posições; as 4 primeiras são obrigatórias.
final _posicoes = [
  for (final (i, nome) in _nomes.indexed)
    YardPhotoRequirement(
      position: 'P$i',
      label: nome,
      howTo:
          'Enquadre ${nome.toLowerCase()} com o veículo visível e boa iluminação.',
      required: i < 4,
    ),
];

BootstrapSession _sessao(Set<String> chaves) => BootstrapSession(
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
    'impound:read',
    'impound:yard_checklist_create',
    'checklist_runs:read',
    'checklist_runs:update',
    ...chaves,
  }),
);

const _comFotos = {'impound:record_entry_inspection'};

class _Remoto extends PendingBackendChecklistRemoteApi
    implements YardChecklistRemoteApi {
  List<YardPhotoRequirement> posicoes = _posicoes;
  bool falha = false;

  @override
  Future<YardProcessPage> fetchYardProcesses({
    String? status,
    List<String>? entryInspectionStatuses,
    String? search,
    int limit = 20,
    int offset = 0,
  }) async => YardProcessPage(
    items: [
      YardProcessItem(
        processId: _processo,
        status: 'ACTIVE_CUSTODY',
        vehiclePlate: 'EXM1A23',
        vehicleInspectionType: 'CAR',
        enteredAt: DateTime.utc(2026, 12, 12, 8, 42),
      ),
    ],
    total: 1,
    limit: limit,
    offset: offset,
  );

  @override
  Future<YardChecklistAvailability> fetchYardAvailability(
    String processId,
  ) async {
    if (falha) throw const ApiNetworkError();
    return YardChecklistAvailability(
      processId: processId,
      template: const MobileChecklistTemplate(
        id: 'modelo',
        tenantId: '',
        title: 'Vistoria de carro',
        isRequired: false,
        schemaVersion: '1',
        status: 'active',
      ),
      schema: const MobileChecklistSchema(
        id: 'modelo',
        checklistId: 'modelo',
        version: '1',
        title: 'Vistoria de carro',
        fields: [],
      ),
      photoRequirements: posicoes,
    );
  }

  @override
  Future<String> createYardRun({
    required String processId,
    required String clientActionId,
  }) async => 'vistoria-remota';
}

class _Envio implements YardEntryPhotoApi {
  Set<String> noServidor = {};
  String situacao = 'stored';
  Object? recusa;
  final enviadas = <YardEntryPhotoDraft>[];

  @override
  Future<YardInspectionPhotos> fetchInspection(String processId) async =>
      (exists: true, storedPositions: noServidor);

  @override
  Future<void> openInspection(String processId, DateTime inspectedAt) async {}

  @override
  Future<String> upload(YardEntryPhotoDraft draft, Uint8List bytes) async {
    enviadas.add(draft);
    if (recusa case final Object erro) throw erro;
    return situacao;
  }
}

class _Camera implements EvidencePickerService {
  @override
  Future<EvidencePickerResult?> pickImage(EvidenceCaptureSource source) async =>
      EvidencePickerResult(
        fileName: 'foto.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 1,
        sha256: 'resumo',
        captureSource: source,
        bytes: Uint8List.fromList([1]),
      );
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
  final remoto = _Remoto();
  final envio = _Envio();
  final fotos = InMemoryYardEntryPhotoStore();
  final blobs = InMemoryEvidenceBlobStore();
  late final GoRouter router;

  Future<void> guardar(
    int posicao,
    YardEntryPhotoStatus status, {
    DateTime? em,
  }) async => fotos.add(
    YardEntryPhotoDraft(
      owner: _dono,
      processId: _processo,
      clientActionId: 'foto-$posicao-${status.name}',
      position: 'P$posicao',
      fileName: 'foto.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 1,
      sha256: 'resumo',
      capturedAt: em ?? DateTime.utc(2026, 12, 28),
      localBlobRef: await blobs.save(
        Uint8List.fromList([1]),
        contentType: 'image/jpeg',
      ),
      status: status,
    ),
  );

  Future<void> abrir(
    WidgetTester t, {
    String em = '/yard-processes',
    Set<String> chaves = _comFotos,
    bool offline = false,
    ThemeData? tema,
  }) async {
    router = GoRouter(
      initialLocation: em,
      routes: [
        GoRoute(
          path: '/yard-processes',
          builder: (_, _) => const YardProcessesScreen(),
        ),
        GoRoute(
          path: '/yard-processes/:processId/entry-photos',
          builder: (_, state) => YardEntryPhotosScreen(
            processId: state.pathParameters['processId']!,
          ),
        ),
        GoRoute(
          path: '/checklists/:checklistId/run',
          builder: (_, state) => ChecklistRunScreen(
            checklistId: state.pathParameters['checklistId']!,
            workOrderId: state.uri.queryParameters['workOrderId']!,
            kind: MobileChecklistRunKind.yardEntry,
          ),
        ),
      ],
    );
    addTearDown(router.dispose);
    await t.pumpWidget(
      ProviderScope(
        overrides: [
          bootstrapSessionProvider.overrideWith((_) async => _sessao(chaves)),
          networkStatusProvider.overrideWith(
            () => _Rede(offline ? NetworkStatus.offline : NetworkStatus.online),
          ),
          autoSyncCoordinatorProvider.overrideWith(_SemPassada.new),
          evidencePickerProvider.overrideWithValue(_Camera()),
          checklistRepositoryProvider.overrideWithValue(
            ChecklistRepository(
              session: devBootstrapSession,
              syncQueue: InMemorySyncQueueRepository(),
              actionFactory: SyncActionFactory(),
              localStore: InMemoryChecklistLocalStore(),
              remoteApi: remoto,
              entryPhotoStore: fotos,
            ),
          ),
          yardEntryPhotoServiceProvider.overrideWithValue(
            YardEntryPhotoService(
              store: fotos,
              blobStore: blobs,
              api: envio,
              checklistApi: remoto,
              owner: _dono,
              isCurrentSession: () => true,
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

  String get local => router.routerDelegate.currentConfiguration.uri.path;
}

const _telaDeFotos = '/yard-processes/$_processo/entry-photos';

Future<void> _concluirVistoria(WidgetTester t) async {
  await t.tap(find.byKey(const Key('yard-card-$_processo')));
  await t.pumpAndSettle();
  await t.tap(find.text('Concluir checklist'));
  await t.pumpAndSettle();
}

Future<void> _fotografar(WidgetTester t, String posicao) async {
  await t.tap(find.byKey(Key('foto-posicao-$posicao')));
  await t.pumpAndSettle();
  await t.tap(find.text('Câmera'));
  await t.pumpAndSettle();
}

void main() {
  testWidgets(
    'T-FVF-05 concluir a vistoria de entrada abre Fotos da entrada com as 18 '
    'posições e obrigatórias em destaque',
    (t) async {
      fixarTela(t, const Size(390, 3200));
      final semantica = t.ensureSemantics();
      final mundo = _Mundo();
      await mundo.abrir(t);
      await _concluirVistoria(t);

      expect(mundo.local, _telaDeFotos);
      expect(find.text('Fotos da entrada'), findsOneWidget);
      for (final nome in _nomes) {
        expect(find.text(nome), findsOneWidget, reason: nome);
      }
      expect(find.text('Obrigatória'), findsNWidgets(4));
      expect(find.byIcon(Icons.error_outline), findsNWidgets(4));
      expect(find.text('Obrigatórias: 0 de 4'), findsOneWidget);
      expect(
        find.bySemanticsLabel('Frente do veículo, obrigatória, pendente'),
        findsOneWidget,
      );
      for (final alvo in [
        find.byKey(const Key('foto-posicao-P0')),
        find.byKey(const Key('fotos-entrada-concluir')),
      ]) {
        expect(t.getSize(alvo).height, greaterThanOrEqualTo(48));
      }

      await _fotografar(t, 'P0');
      expect(mundo.envio.enviadas.single.position, 'P0');
      expect(find.text('Obrigatórias: 1 de 4'), findsOneWidget);
      expect(find.text('Enviada'), findsOneWidget);
      expect(find.byIcon(Icons.error_outline), findsNWidgets(3));

      // Sair com falta pergunta, e o que já existe continua guardado.
      await t.tap(find.text('Concluir'));
      await t.pumpAndSettle();
      expect(
        find.text('Faltam 3 fotos obrigatórias. Sair mesmo assim?'),
        findsOneWidget,
      );
      await t.tap(find.text('Continuar aqui'));
      await t.pumpAndSettle();
      expect(mundo.local, _telaDeFotos);
      await t.tap(find.text('Concluir'));
      await t.pumpAndSettle();
      await t.tap(find.text('Sair'));
      await t.pumpAndSettle();
      expect(mundo.local, '/yard-processes');
      expect(await mundo.fotos.loadForProcess(_dono, _processo), hasLength(1));

      await t.tap(find.byKey(const Key('yard-expand-$_processo')));
      await t.pumpAndSettle();
      await t.tap(find.text('Fotos'));
      await t.pumpAndSettle();
      expect(find.text('Obrigatórias: 1 de 4'), findsOneWidget);
      semantica.dispose();
    },
  );

  testWidgets(
    'T-FVF-06 sem o portão G10 a conclusão volta à lista e o card não mostra '
    'Fotos',
    (t) async {
      final mundo = _Mundo();
      await mundo.abrir(t, chaves: const {'screen:patios:processo:fotos'});
      await _concluirVistoria(t);

      expect(t.takeException(), isNull);
      expect(mundo.local, '/yard-processes');
      expect(find.text('Checklist concluído com sucesso.'), findsOneWidget);
      await t.tap(find.byKey(const Key('yard-expand-$_processo')));
      await t.pumpAndSettle();
      expect(find.text('Vistoriar'), findsOneWidget);
      expect(find.text('Fotos'), findsNothing);

      mundo.router.go(_telaDeFotos);
      await t.pumpAndSettle();
      expect(find.text('Acesso não permitido'), findsOneWidget);
    },
  );

  test('G10 segue a porta do servidor para a etapa de entrada', () {
    for (final (chaves, abre) in <(Set<String>, bool)>[
      ({}, false),
      ({'screen:patios:processo:fotos'}, false),
      ({'impound:inspect'}, false),
      ({'screen:patios:processo:fotos', 'impound:inspect'}, true),
      ({'impound:record_entry_inspection'}, true),
    ]) {
      expect(canOpenYardEntryPhotos(_sessao(chaves)), abre, reason: '$chaves');
    }
    expect(canOpenYardEntryPhotos(null), isFalse);
  });

  testWidgets('sem conexão a foto fica guardada e a tela avisa', (t) async {
    fixarTela(t, const Size(390, 3200));
    final mundo = _Mundo();
    await mundo.fotos.savePlan(
      _dono,
      _processo,
      YardEntryPhotoPlan(
        requirements: _posicoes,
        fetchedAt: DateTime.now().subtract(const Duration(minutes: 20)),
      ),
    );
    await mundo.abrir(t, em: _telaDeFotos, offline: true);
    expect(find.textContaining('Sem conexão: as fotos ficam'), findsOneWidget);
    expect(find.text('Atualizado há 20 min'), findsOneWidget);
    await _fotografar(t, 'P0');
    expect(find.text('Aguardando envio'), findsOneWidget);
    expect(find.text('Obrigatórias: 1 de 4'), findsOneWidget);
    expect(mundo.envio.enviadas, isEmpty);
    expect(await mundo.fotos.loadWithFile(_dono), hasLength(1));
  });

  testWidgets('foto sem permissão não conta e sai com "Tentar de novo"', (
    t,
  ) async {
    fixarTela(t, const Size(390, 3200));
    final mundo = _Mundo()..envio.recusa = const ApiForbiddenError();
    await mundo.abrir(t, em: _telaDeFotos);
    await _fotografar(t, 'P0');
    expect(find.text('Sem permissão para enviar'), findsOneWidget);
    expect(find.text('Obrigatórias: 0 de 4'), findsOneWidget);

    mundo.envio.recusa = null;
    await t.tap(find.text('Tentar de novo'));
    await t.pumpAndSettle();
    expect(find.text('Enviada'), findsOneWidget);
    expect(
      mundo.envio.enviadas.map((foto) => foto.clientActionId).toSet(),
      hasLength(1),
    );
  });

  testWidgets('sem as posições no aparelho: erro com nova tentativa; processo '
      'sem exigência: vazio', (t) async {
    final mundo = _Mundo()..remoto.falha = true;
    await mundo.abrir(t, em: _telaDeFotos);
    expect(find.text('Não foi possível carregar'), findsOneWidget);
    mundo.remoto
      ..falha = false
      ..posicoes = const [];
    await t.tap(find.text('Tentar de novo'));
    await t.pumpAndSettle();
    expect(
      find.text('Este processo não exige fotos de entrada'),
      findsOneWidget,
    );
  });

  group('capturas', () {
    final skip = capturasDir == null
        ? 'sem ERP_CAPTURAS_DIR: captura só sob pedido, fora do repositório'
        : null;
    setUpAll(() async {
      if (skip != null) return;
      await loadRoboto();
      await loadMaterialIcons();
    });
    for (final (modo, nome) in const [
      (AppThemeMode.light, 'claro'),
      (AppThemeMode.dark, 'escuro'),
      (AppThemeMode.highContrast, 'alto-contraste'),
    ]) {
      testWidgets('tema $nome', (t) async {
        fixarTela(t, const Size(390, 844));
        // Os botões do tema não nomeiam a fonte: no aparelho vale a do sistema.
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
          filledButtonTheme: FilledButtonThemeData(
            style: letra.merge(base.filledButtonTheme.style),
          ),
          outlinedButtonTheme: OutlinedButtonThemeData(
            style: letra.merge(base.outlinedButtonTheme.style),
          ),
        );
        final mundo = _Mundo()..envio.noServidor = {'P0'};
        await mundo.guardar(1, YardEntryPhotoStatus.conflict);
        await mundo.guardar(2, YardEntryPhotoStatus.forbidden);
        await mundo.guardar(4, YardEntryPhotoStatus.pending);
        mundo.envio.recusa = const ApiNetworkError();
        await mundo.abrir(t, em: _telaDeFotos, tema: tema);
        await capturar(t, 'clvistoriafotos-2812-fotos-$nome');
        await t.drag(find.byType(ListView), const Offset(0, -420));
        await t.pumpAndSettle();
        await capturar(t, 'clvistoriafotos-2812-fotos-rolada-$nome');
        await t.tap(find.text('Concluir'));
        await t.pumpAndSettle();
        await capturar(t, 'clvistoriafotos-2812-sair-$nome');
        await t.tap(find.text('Sair'));
        await t.pumpAndSettle();
        await t.tap(find.byKey(const Key('yard-expand-$_processo')));
        await t.pumpAndSettle();
        await capturar(t, 'clvistoriafotos-2812-lista-$nome');
      }, skip: skip != null);
    }
  });
}
