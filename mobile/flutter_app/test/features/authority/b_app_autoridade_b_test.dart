import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_notifier.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_store.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_removal_queue.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_removal_store.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_repository.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_session_storage.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_removal.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_removals_controller.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_home_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_profile_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_request_removal_screen.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_componentes.dart';

const _caps = {'request_removal', 'my_requests', 'profile'};

AuthoritySession _sessao(String dono, {Set<String> caps = _caps}) =>
    AuthoritySession(
      token: 'jwe-$dono',
      authorityName: 'Órgão $dono',
      locationNoticeRequired: false,
      capabilities: caps,
      credentialKey: dono,
    );

/// O servidor de mentira: guarda por `client_action_id` e por token.
class _FalhaAposGravar extends InMemoryAuthorityRemovalStore {
  bool falhar = false;

  @override
  Future<void> saveQueue(List<SyncAction> actions) async {
    await super.saveQueue(actions);
    falhar = true;
  }

  @override
  Future<List<SyncAction>> loadQueue() async {
    if (falhar) {
      falhar = false;
      throw const FileSystemException('Falha na releitura');
    }
    return super.loadQueue();
  }
}

class _Servidor extends AuthorityRepository {
  _Servidor() : super(erpDio: Dio(), portalDio: Dio());

  AuthoritySendFailure? falha;

  /// Cada corpo que CHEGOU, com o token usado.
  final List<({String token, Map<String, Object?> body})> envios = [];
  final Map<String, List<AuthorityRequestItem>> itens = {};

  /// O servidor grava, mas a resposta se perde.
  bool perdeResposta = false;

  /// O servidor juntou o envio a um pedido em andamento.
  bool junta = false;

  @override
  Future<AuthorityRemovalReceipt> sendRemoval(
    String token,
    Map<String, Object?> body,
  ) async {
    if (falha != null) throw AuthoritySendError(falha!);
    envios.add((token: token, body: Map.of(body)));
    if (perdeResposta) {
      throw const AuthoritySendError(AuthoritySendFailure.transient);
    }
    final lista = itens.putIfAbsent(token, () => []);
    if (!lista.any((i) => i.clientActionId == body['client_action_id'])) {
      lista.add(
        AuthorityRequestItem(
          clientActionId: body['client_action_id'] as String,
          plate: body['plate'] as String?,
          situation: AuthorityRequestSituation.sent,
          requestedAt: DateTime.now().toUtc(),
        ),
      );
    }
    return AuthorityRemovalReceipt(joined: junta);
  }

  @override
  Future<List<AuthorityRequestItem>> myRequests(
    String token, {
    bool Function()? stillCurrent,
  }) async {
    if (falha != null) throw AuthoritySendError(falha!);
    return List.of(itens[token] ?? const []);
  }
}

class _Sessao extends AuthorityAuthNotifier {
  _Sessao(this.inicial);

  final AuthoritySession inicial;

  @override
  Future<AuthorityAuthState> build() async =>
      AuthorityAuthState.authenticated(inicial);

  void trocar(AuthoritySession? sessao) => state = AsyncValue.data(
    sessao == null
        ? const AuthorityAuthState.unauthenticated()
        : AuthorityAuthState.authenticated(sessao),
  );
}

ProviderContainer _container(
  _Servidor servidor,
  AuthorityRemovalStore store, {
  String dono = 'a',
}) {
  final container = ProviderContainer(
    overrides: [
      authorityAuthStateProvider.overrideWith(() => _Sessao(_sessao(dono))),
      authorityRepositoryProvider.overrideWithValue(servidor),
      authorityRemovalStoreProvider.overrideWithValue(store),
    ],
  );
  addTearDown(container.dispose);
  return container;
}

Future<void> _assenta() =>
    Future<void>.delayed(const Duration(milliseconds: 50));

Future<AuthorityRemovalsController> _liga(ProviderContainer c) async {
  await c.read(authorityAuthStateProvider.future);
  c.listen(authorityRemovalsProvider, (_, _) {});
  await _assenta();
  return c.read(authorityRemovalsProvider.notifier);
}

const _pedido = AuthorityRemovalDraft(plate: 'ABC1D23', location: 'Rua A');

void main() {
  test('G4 capacidade ausente preserva fila e retorno envia', () async {
    final servidor = _Servidor()..falha = AuthoritySendFailure.rejected;
    final store = InMemoryAuthorityRemovalStore();
    final queue = AuthorityRemovalQueue(
      store,
      blobStore: InMemoryEvidenceBlobStore(),
    );
    final action = await queue.enqueue('a', _pedido);
    final c = ProviderContainer(
      overrides: [
        authorityAuthStateProvider.overrideWith(
          () => _Sessao(_sessao('a', caps: const {'my_requests'})),
        ),
        authorityRepositoryProvider.overrideWithValue(servidor),
        authorityRemovalStoreProvider.overrideWithValue(store),
      ],
    );
    addTearDown(c.dispose);
    var controller = await _liga(c);
    await controller.sync();
    var actions = await queue.actionsOf('a');
    expect(servidor.envios, isEmpty);
    expect(actions.single.clientActionId, action.clientActionId);
    expect(actions.single.status, SyncStatus.pending);
    expect(actions.single.retryCount, 0);
    servidor.falha = null;
    (c.read(authorityAuthStateProvider.notifier) as _Sessao).trocar(
      _sessao('a'),
    );
    await _assenta();
    controller = c.read(authorityRemovalsProvider.notifier);
    await controller.sync();
    actions = await queue.actionsOf('a');
    expect(servidor.envios, hasLength(1));
    expect(
      servidor.envios.single.body['client_action_id'],
      action.clientActionId,
    );
    expect(actions.every((a) => a.status != SyncStatus.pending), isTrue);
  });
  test('sem rede entra na fila; a volta da rede envia uma vez', () async {
    final servidor = _Servidor()..falha = AuthoritySendFailure.transient;
    final c = _container(servidor, InMemoryAuthorityRemovalStore());
    c.read(networkStatusProvider.notifier).setOffline();
    final controller = await _liga(c);

    final id = await controller.submit(_pedido);
    await _assenta();
    var estado = c.read(authorityRemovalsProvider);
    expect(estado.waitingCount, 1);
    expect(estado.items.single.situation, AuthorityRequestSituation.waiting);
    expect(servidor.envios, isEmpty);

    servidor.falha = null;
    c.read(networkStatusProvider.notifier).setOnline();
    await _assenta();
    await controller.sync();
    estado = c.read(authorityRemovalsProvider);
    expect(servidor.envios, hasLength(1));
    expect(servidor.envios.single.body, {
      'plate': 'ABC1D23',
      'location': 'Rua A',
      'client_action_id': id,
    });
    expect(estado.waitingCount, 0);
    expect(estado.items.single.situation, AuthorityRequestSituation.sent);
  });

  test('reenvio usa a MESMA chave e o MESMO corpo', () async {
    final servidor = _Servidor()..perdeResposta = true;
    final c = _container(servidor, InMemoryAuthorityRemovalStore());
    final controller = await _liga(c);

    await controller.submit(_pedido);
    await _assenta();
    servidor.perdeResposta = false;
    await controller.sync();

    expect(servidor.envios.length, greaterThanOrEqualTo(2));
    expect(
      servidor.envios.map((e) => e.body['client_action_id']).toSet(),
      hasLength(1),
    );
    expect(servidor.itens['jwe-a'], hasLength(1));
  });

  test('dois envios ao mesmo tempo mandam uma vez só', () async {
    final servidor = _Servidor();
    final fila = AuthorityRemovalQueue(
      InMemoryAuthorityRemovalStore(),
      blobStore: InMemoryEvidenceBlobStore(),
    );
    await fila.enqueue('a', _pedido);
    Future<AuthorityRemovalReceipt> envia(Map<String, Object?> body) async {
      await _assenta();
      return servidor.sendRemoval('jwe-a', body);
    }

    await Future.wait([
      fila.drain('a', stillOwner: () => true, send: envia),
      fila.drain('a', stillOwner: () => true, send: envia),
    ]);
    expect(servidor.envios, hasLength(1));
  });

  test('a fila sobrevive a fechar o app (arquivo)', () async {
    final pasta = await Directory.systemTemp.createTemp('autb');
    addTearDown(() => pasta.delete(recursive: true));
    FileAuthorityRemovalStore abre() =>
        FileAuthorityRemovalStore(directory: () async => pasta);

    AuthorityRemovalQueue fila() =>
        AuthorityRemovalQueue(abre(), blobStore: InMemoryEvidenceBlobStore());
    final antes = await fila().enqueue('a', _pedido);
    final depois = await fila().actionsOf('a');
    expect(depois.single.clientActionId, antes.clientActionId);
    expect(depois.single.payload, antes.payload);
    expect(depois.single.status, SyncStatus.pending);
  });

  test('arquivo ilegível é guardado de lado, nunca apagado', () async {
    final pasta = await Directory.systemTemp.createTemp('autb');
    addTearDown(() => pasta.delete(recursive: true));
    File(
      '${pasta.path}/${FileAuthorityRemovalStore.queueFileName}',
    ).writeAsStringSync('[{cortado');
    final fila = AuthorityRemovalQueue(
      FileAuthorityRemovalStore(directory: () async => pasta),
      blobStore: InMemoryEvidenceBlobStore(),
    );
    await fila.enqueue('a', _pedido);
    expect(
      pasta.listSync().where((f) => f.path.contains('.ilegivel-')),
      hasLength(1),
    );
    expect(await fila.actionsOf('a'), hasLength(1));
  });

  test('outra credencial não vê nem envia; a dona envia ao voltar', () async {
    final servidor = _Servidor()..falha = AuthoritySendFailure.transient;
    final store = InMemoryAuthorityRemovalStore();
    final c = _container(servidor, store);
    final controller = await _liga(c);
    await controller.submit(_pedido);
    await _assenta();

    servidor.falha = null;
    final auth = c.read(authorityAuthStateProvider.notifier) as _Sessao;
    auth.trocar(_sessao('b'));
    await _assenta();
    await c.read(authorityRemovalsProvider.notifier).sync();
    expect(servidor.envios, isEmpty);
    expect(c.read(authorityRemovalsProvider).items, isEmpty);
    expect(await store.loadQueue(), hasLength(1));

    auth.trocar(_sessao('a'));
    await _assenta();
    expect(servidor.envios.single.token, 'jwe-a');
  });

  test('sessão encerrada preserva a pendência', () async {
    final servidor = _Servidor()..falha = AuthoritySendFailure.sessionEnded;
    final store = InMemoryAuthorityRemovalStore();
    final c = _container(servidor, store);
    final controller = await _liga(c);
    await controller.submit(_pedido);
    await _assenta();
    expect(c.read(authorityRemovalsProvider).sessionEnded, isTrue);
    expect((await store.loadQueue()).single.status, SyncStatus.pending);
  });

  test('corpo recusado vira "Não enviado" e não repete sozinho', () async {
    final servidor = _Servidor()..falha = AuthoritySendFailure.rejected;
    final c = _container(servidor, InMemoryAuthorityRemovalStore());
    final controller = await _liga(c);
    final id = await controller.submit(_pedido);
    await _assenta();
    expect(
      c.read(authorityRemovalsProvider).items.single.situation,
      AuthorityRequestSituation.failed,
    );
    servidor.falha = null;
    await controller.sync();
    expect(servidor.envios, isEmpty);
    await controller.retry(id!);
    expect(servidor.envios.single.body['client_action_id'], id);
  });

  test('sair apaga o retrato de leitura e mantém a fila', () async {
    final store = InMemoryAuthorityRemovalStore();
    await AuthorityRemovalQueue(
      store,
      blobStore: InMemoryEvidenceBlobStore(),
    ).enqueue('a', _pedido);
    await store.writeSnapshot(
      'a',
      AuthoritySnapshot(updatedAt: DateTime.now(), items: const []),
    );
    final sessions = InMemoryAuthoritySessionStorage();
    await sessions.write(_sessao('a'));
    final c = ProviderContainer(
      overrides: [
        authoritySessionStorageProvider.overrideWithValue(sessions),
        authorityRepositoryProvider.overrideWithValue(_Servidor()),
        authorityRemovalStoreProvider.overrideWithValue(store),
      ],
    );
    addTearDown(c.dispose);
    await c.read(authorityAuthStateProvider.future);
    await c.read(authorityAuthStateProvider.notifier).logout();
    expect(await store.readSnapshot('a'), isNull);
    expect(await store.loadQueue(), hasLength(1));
  });

  test('o dono é o usuário, sem caixa nem espaços', () {
    expect(
      authorityCredentialKey(' Fiscal.Zona '),
      authorityCredentialKey('fiscal.zona'),
    );
    expect(
      authorityCredentialKey('fiscal.zona'),
      isNot(authorityCredentialKey('fiscal.zona2')),
    );
  });

  test('situação desconhecida é "Enviado"; o que falta vira palavras', () {
    final item = AuthorityRequestItem.fromServer(const {
      'client_action_id': null,
      'plate': 'ABC1D23',
      'requested_at': '2026-12-28T00:30:00.000Z',
      'situation': 'nova',
      'missing_fields': ['owner_name', 'vehicle_color', 'outro'],
    });
    expect(item.situation, AuthorityRequestSituation.sent);
    expect(item.missingLabels, ['nome do proprietário', 'cor']);
  });

  group('telas', () {
    Future<_Servidor> monta(
      WidgetTester tester,
      Widget tela, {
      AuthoritySession? sessao,
      AuthoritySendFailure? falha,
      List<AuthorityRequestItem> itens = const [],
      AuthorityRemovalStore? store,
      bool offline = false,
    }) async {
      tester.view.physicalSize = const Size(390, 812);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final s = sessao ?? _sessao('a');
      final servidor = _Servidor()..falha = falha;
      servidor.itens[s.token] = List.of(itens);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authorityAuthStateProvider.overrideWith(() => _Sessao(s)),
            authorityRepositoryProvider.overrideWithValue(servidor),
            authorityRemovalStoreProvider.overrideWithValue(
              store ?? InMemoryAuthorityRemovalStore(),
            ),
            themeModeStoreProvider.overrideWithValue(InMemoryThemeModeStore()),
            if (offline) networkStatusProvider.overrideWith(_SemRede.new),
          ],
          child: MaterialApp(home: tela),
        ),
      );
      await tester.pumpAndSettle();
      return servidor;
    }

    for (final offline in [true, false]) {
      for (final waiting in [0, 1]) {
        testWidgets('L6-01 início: offline=$offline, pendentes=$waiting', (
          tester,
        ) async {
          final store = InMemoryAuthorityRemovalStore();
          if (waiting > 0) {
            await AuthorityRemovalQueue(
              store,
              blobStore: InMemoryEvidenceBlobStore(),
            ).enqueue('a', _pedido);
          }
          await monta(
            tester,
            AuthorityHomeScreen(session: _sessao('a', caps: const {'profile'})),
            store: store,
            offline: offline,
            falha: AuthoritySendFailure.transient,
          );
          expect(find.text('Online'), findsNothing);
          expect(
            find.text('Sem conexão'),
            offline ? findsOneWidget : findsNothing,
          );
          expect(find.text('0 a enviar'), findsNothing);
          expect(
            find.text('1 a enviar'),
            waiting == 1 ? findsOneWidget : findsNothing,
          );
          expect(await store.loadQueue(), hasLength(waiting));
        });
      }
    }

    testWidgets('L6-09 perfil mostra o órgão como título no app', (
      tester,
    ) async {
      await monta(
        tester,
        AuthorityProfileScreen(session: _sessao('a'), onLogout: () {}),
      );
      expect(find.widgetWithText(ListTile, 'Órgão a'), findsOneWidget);
      expect(find.text('Autoridade'), findsNothing);
      expect(find.textContaining('outras pessoas'), findsNothing);
    });

    testWidgets('G3 perfil exige capacidade e mantém saída', (tester) async {
      var saiu = false;
      final sem = _sessao('a', caps: const {'my_requests'});
      await monta(
        tester,
        AuthorityProfileScreen(session: sem, onLogout: () => saiu = true),
        sessao: sem,
      );
      expect(find.text('Acesso não permitido'), findsOneWidget);
      expect(find.text('Órgão a'), findsNothing);
      expect(find.text('Aparência'), findsNothing);
      await tester.tap(find.text('Sair'));
      await tester.pumpAndSettle();
      expect(saiu, isTrue);
      final com = _sessao('a');
      await monta(
        tester,
        AuthorityProfileScreen(session: com, onLogout: () {}),
        sessao: com,
      );
      expect(find.text('Órgão a'), findsOneWidget);
      expect(find.text('Aparência'), findsOneWidget);
      expect(find.text('Acesso não permitido'), findsNothing);
    });
    testWidgets('vazio', (tester) async {
      await monta(tester, AuthorityHomeScreen(session: _sessao('a')));
      expect(find.text('Nenhum pedido'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('erro, com "Tentar de novo"', (tester) async {
      await monta(
        tester,
        AuthorityHomeScreen(session: _sessao('a')),
        falha: AuthoritySendFailure.transient,
      );
      expect(find.textContaining('Não foi possível atualizar'), findsOneWidget);
      expect(find.text('Tentar de novo'), findsOneWidget);
    });

    testWidgets('sem internet', (tester) async {
      await monta(
        tester,
        AuthorityHomeScreen(session: _sessao('a')),
        offline: true,
      );
      expect(
        find.textContaining('Sem conexão · atualizado há '),
        findsOneWidget,
      );
    });

    testWidgets('sessão encerrada', (tester) async {
      await monta(
        tester,
        AuthorityHomeScreen(session: _sessao('a')),
        falha: AuthoritySendFailure.sessionEnded,
      );
      expect(find.textContaining('Sessão encerrada'), findsOneWidget);
    });

    testWidgets('atualiza sozinho a cada 15 min', (tester) async {
      final servidor = await monta(
        tester,
        AuthorityHomeScreen(session: _sessao('a')),
      );
      servidor.itens['jwe-a'] = [
        AuthorityRequestItem(
          plate: 'NOV4A00',
          situation: AuthorityRequestSituation.received,
          requestedAt: DateTime.now().toUtc(),
        ),
      ];
      await tester.pump(const Duration(minutes: 14));
      expect(find.text('NOV4A00'), findsNothing);
      await tester.pump(const Duration(minutes: 1));
      await tester.pumpAndSettle();
      expect(find.text('NOV4A00'), findsOneWidget);
      expect(find.text('Recebido'), findsOneWidget);
    });

    testWidgets('G1 só meus pedidos oculta destinos restritos', (tester) async {
      final s = _sessao('a', caps: const {'my_requests'});
      await monta(tester, AuthorityHomeScreen(session: s), sessao: s);
      expect(find.byType(NavigationDestination), findsNothing);
    });

    testWidgets('G2 dois toques com falha de releitura gravam uma ação', (
      tester,
    ) async {
      final store = _FalhaAposGravar();
      await monta(
        tester,
        const AuthorityRequestRemovalScreen(),
        store: store,
        offline: true,
      );
      tester.view.physicalSize = const Size(390, 1200);
      await tester.pumpAndSettle();
      expect(find.text('Fotos (opcional)'), findsOneWidget);
      final botao = find.widgetWithText(PsPrimaryButton, 'Pedir remoção');
      await tester.ensureVisible(botao);
      final ponto = tester.getCenter(botao);
      await tester.tapAt(ponto);
      await tester.pumpAndSettle();
      final confirmado = find.text('A enviar').evaluate().length;
      await tester.tapAt(ponto);
      await tester.pumpAndSettle();
      expect(await store.loadQueue(), hasLength(1));
      expect(confirmado, 1);
    });

    testWidgets('sem capacidade não há formulário', (tester) async {
      await monta(
        tester,
        const AuthorityRequestRemovalScreen(),
        sessao: _sessao('a', caps: const {'profile'}),
      );
      expect(find.text('Acesso não permitido'), findsOneWidget);
      expect(find.byType(TextField), findsNothing);
    });

    testWidgets('pedido repetido avisa que foi juntado', (tester) async {
      final servidor = await monta(
        tester,
        const AuthorityRequestRemovalScreen(),
      );
      servidor.junta = true;
      final botao = find.widgetWithText(PsPrimaryButton, 'Pedir remoção');
      await tester.ensureVisible(botao);
      await tester.tap(botao);
      await tester.pumpAndSettle();
      expect(
        find.textContaining('Dados juntados ao pedido em andamento'),
        findsOneWidget,
      );
    });

    testWidgets('pedido aceito diz que aguarda o guincho', (tester) async {
      final servidor = await monta(
        tester,
        AuthorityHomeScreen(session: _sessao('a')),
      );
      servidor.itens['jwe-a'] = [
        AuthorityRequestItem.fromServer({
          'plate': 'ACE4A00',
          'situation': 'received',
          'awaiting_tow': true,
          'requested_at': DateTime.now().toUtc().toIso8601String(),
        }),
      ];
      await tester.pump(const Duration(minutes: 15));
      await tester.pumpAndSettle();
      expect(find.text('Aceito, aguarda guincho'), findsOneWidget);
    });

    testWidgets('mostra o que falta e deixa enviar vazio', (tester) async {
      final servidor = await monta(
        tester,
        const AuthorityRequestRemovalScreen(),
      );
      expect(
        find.textContaining('Falta: placa, local, motivo'),
        findsOneWidget,
      );
      final botao = find.widgetWithText(PsPrimaryButton, 'Pedir remoção');
      await tester.ensureVisible(botao);
      await tester.tap(botao);
      await tester.pumpAndSettle();
      expect(servidor.envios.single.body.keys, ['client_action_id']);
      expect(find.text('Pedido enviado'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  });
}

class _SemRede extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.offline;
}
