// B-LEG-M02-10c — correção da vistoria de pátio no app do guincho.
//
// Q6=A: a gestão reabre; o campo NUNCA reabre — o app ADOTA a sucessora que a
// gestão criou (leitura `state` da disponibilidade, contrato 03a) e preserva o
// trabalho offline sem perda (fila chaveada tenant+usuário+client_action_id).
//
// T-08a adoção da sucessora sem apagar a original; respostas semeadas sem
//       forjar assinatura; motivo/versão chegam pelo recibo do replay.
// T-08b replay com a mesma chave conserva a MESMA sucessora após timeout e
//       nova sessão (nenhum reenvio duplicado cria segunda versão).
// T-08c conflito terminal fica na fila, oferece resolução manual e reenvia sem
//       perda — sem anunciar conclusão.
// T-09a erro, timeout, rejected, pending_review e scan_failed preservam ação e
//       blob; somente `stored` remove o blob (predicado central
//       `checklist_reopen_blob_retention`, M-12).
// T-09b localização desligada bloqueia o envio da correção e mantém o trabalho
//       local.
//
// VERMELHO-CONTROLE (medido antes do código): no produto de hoje
// `prepareYardEntryRun` devolve a run CONCLUÍDA (o app continua na versão
// encerrada), não existe adoção de sucessora, nem chave de correção na fila,
// nem retenção central nomeada — os testes abaixo falham contra a ref
// 69ab4d961 (APIs da fatia ausentes = arquivo não compila; as asserções de
// adoção falham na superfície que já existe).
import 'dart:typed_data';

import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_attachment_upload.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_comparison.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_signature_answer.dart';
import 'package:flutter_test/flutter_test.dart';

String get _usuario => devBootstrapSession.user.userId;

const _processo = 'process-truck';
const _runOrig = 'server-run-orig';
const _runSucc = 'server-run-succ';
const _motivoGestao = 'Foto dianteira ilegivel, refazer o registro';

final _t0 = DateTime.utc(2026, 12, 13, 10);
final _t1 = DateTime.utc(2026, 12, 13, 11);

// ── fake remoto: disponibilidade com `state` (03a) + criar/adotar (10c) ─────

class _RemoteCorrecao extends PendingBackendChecklistRemoteApi
    implements YardChecklistRemoteApi, YardCorrectionRemoteApi {
  String? stateRunId;
  String? stateStatus;
  int availabilityCalls = 0;

  /// Respostas de `createOrAdoptYardRun`, em ordem de chamada.
  YardRunCreateOutcome Function(String processId, String clientActionId)?
  onCriarOuAdotar;
  final List<String> chamadasCriarOuAdotar = [];

  @override
  Future<YardChecklistAvailability> fetchYardAvailability(
    String processId,
  ) async {
    availabilityCalls++;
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
      stateRunId: stateRunId,
      stateStatus: stateStatus,
    );
  }

  @override
  Future<String> createYardRun({
    required String processId,
    required String clientActionId,
  }) async {
    final outcome = await createOrAdoptYardRun(
      processId: processId,
      clientActionId: clientActionId,
    );
    return outcome.serverRunId;
  }

  @override
  Future<YardRunCreateOutcome> createOrAdoptYardRun({
    required String processId,
    required String clientActionId,
  }) async {
    chamadasCriarOuAdotar.add(clientActionId);
    final handler = onCriarOuAdotar;
    if (handler != null) return handler(processId, clientActionId);
    return const YardRunCreateOutcome(serverRunId: _runOrig);
  }

  @override
  Future<YardChecklistAvailability> fetchYardExitAvailability(
    String processId,
  ) => Future.error(const ApiNetworkError());

  @override
  Future<YardExitComparison> fetchYardExitComparison(String processId) =>
      Future.error(const ApiNetworkError());

  @override
  Future<String> createYardExitRun({
    required String processId,
    required String clientActionId,
  }) => Future.error(const ApiNetworkError());

  @override
  Future<YardRunCreateOutcome> createOrAdoptYardExitRun({
    required String processId,
    required String clientActionId,
  }) => Future.error(const ApiNetworkError());
}

/// Lote fake que responde pelo CODEC REAL (o produto decodifica o corpo cru).
class _LoteChecklist implements ChecklistSyncBatchApi {
  _LoteChecklist(this.responder);

  final Map<String, Object?> Function(List<SyncAction> lote) responder;
  final List<List<SyncAction>> enviados = [];

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async {
    enviados.add(actions);
    return const ChecklistSyncCodec().decodeResponse(responder(actions));
  }
}

class _UploadFake implements ChecklistAttachmentUploadApi {
  String status = 'pending_review';

  @override
  Future<ChecklistAttachmentUploadResponse> upload(
    ChecklistAttachmentUploadRequest request,
  ) async => ChecklistAttachmentUploadResponse(
    attachmentId: 'attachment-1',
    status: status,
  );
}

// ── mundo do teste ──────────────────────────────────────────────────────────

class _Mundo {
  final store = InMemoryChecklistLocalStore();
  final queue = InMemorySyncQueueRepository();
  final blobs = InMemoryEvidenceBlobStore();
  final remote = _RemoteCorrecao();
  bool localizacaoAberta = true;

  ChecklistRepository novoRepo() => ChecklistRepository(
    session: devBootstrapSession,
    syncQueue: queue,
    actionFactory: SyncActionFactory(),
    localStore: store,
    remoteApi: remote,
    blobStore: blobs,
    locationSendAllowed: () => localizacaoAberta,
  );

  late ChecklistRepository repo = novoRepo();
}

/// Cenário base: vistoria de pátio concluída e sincronizada (run original com
/// server id, resposta km e assinatura gravadas), como no fluxo 03b/03c.
Future<MobileChecklistRun> _originalConcluidaSincronizada(_Mundo m) async {
  await m.repo.cacheYardAvailability(_processo);
  final run = await m.repo.startYardRun(_processo);
  await m.repo.saveAnswer(
    runId: run.localId,
    answer: MobileChecklistAnswer(
      fieldId: 'km',
      numberValue: 12345,
      answeredAt: _t0,
    ),
  );
  const assinatura = MobileChecklistSignatureAnswer(
    status: 'signed',
    role: 'inspector',
    name: 'Assinante A',
    attachmentId: 'attachment-inspector',
  );
  await m.repo.saveAnswer(
    runId: run.localId,
    answer: MobileChecklistAnswer(
      fieldId: 'sign',
      textValue: assinatura.encode(),
      answeredAt: _t0,
    ),
  );
  m.remote.onCriarOuAdotar = (p, c) =>
      const YardRunCreateOutcome(serverRunId: _runOrig);
  await m.repo.downloadPendingRuns();
  final schema = (await m.store.loadSchema(run.checklistId))!;
  await m.repo.completeRun(runId: run.localId, schema: schema);
  return (await m.store.loadRun(run.localId))!;
}

/// A gestão reabriu: a disponibilidade passa a apontar a sucessora e o replay
/// de criação devolve o recibo de adoção (conflito
/// `yard_checklist_already_active` → `adopt_existing_run_and_continue`).
void _gestaoReabriu(_Mundo m) {
  m.remote.stateRunId = _runSucc;
  m.remote.stateStatus = 'in_progress';
  m.remote.onCriarOuAdotar = (p, c) => const YardRunCreateOutcome(
    serverRunId: _runSucc,
    adopted: true,
    reopenedFromRunId: _runOrig,
  );
}

Future<List<SyncAction>> _acoes(_Mundo m) =>
    m.queue.actionsForTenant(devBootstrapSession.activeTenant.tenantId);

Future<List<SyncAction>> _criacoesYardDe(_Mundo m, String localRunId) async =>
    (await _acoes(m))
        .where(
          (a) =>
              a.type == 'checklist.yard_run_create' &&
              a.payload['local_run_id'] == localRunId,
        )
        .toList();

Map<String, Object?> _reciboAceitadoComEstado(
  SyncAction a, {
  required String runId,
  String? motivo,
  String? reabertaDe,
}) => {
  'client_action_id': a.clientActionId,
  'server_run_id': runId,
  'server_state': {
    'run': {
      'id': runId,
      'status': 'in_progress',
      'reopenReason': ?motivo,
      'reopenedFromRunId': ?reabertaDe,
    },
    'answers': [],
  },
};

Map<String, Object?> _conflitoTravado(SyncAction a) => {
  'client_action_id': a.clientActionId,
  'conflict': {
    'conflict_type': 'checklist_run_locked',
    'server_id': _runOrig,
    'local': {},
    'next_action': 'stop_retrying_and_request_run_reopen',
    'retriable': false,
  },
  'error': {
    'code': 'MOBILE_SYNC_CONFLICT',
    'reason': 'checklist_run_locked',
    'message': 'A vistoria já tem estado no servidor.',
  },
};

Map<String, Object?> _rejeitado(SyncAction a) => {
  'client_action_id': a.clientActionId,
  'error': {
    'code': 'BAD_REQUEST',
    'reason': 'yard_run_create_payload_not_allowed',
    'message': '_payload',
  },
};

void main() {
  test(
    'T-08a: sucessora criada pela gestão é adotada offline sem apagar a original',
    () async {
      final m = _Mundo();
      final original = await _originalConcluidaSincronizada(m);
      _gestaoReabriu(m);
      m.remote.chamadasCriarOuAdotar.clear();

      // A tela congelada da 03c chama prepareYardEntryRun ao tocar no
      // processo: com a gestão reabrindo, a tarefa corrente é a sucessora.
      final adotada = await m.repo.prepareYardEntryRun(_processo);

      expect(adotada.localId, isNot(original.localId));
      expect(adotada.status, MobileChecklistRunStatus.inProgress);
      expect(adotada.serverId, _runSucc);
      expect(adotada.kind, MobileChecklistRunKind.yardEntry);

      // A original NÃO foi apagada nem alterada (prova preservada).
      final originalApos = (await m.store.loadRun(original.localId))!;
      expect(originalApos.status, MobileChecklistRunStatus.completed);
      expect(originalApos.serverId, _runOrig);
      expect(originalApos.answers['km']!.numberValue, 12345);
      expect(originalApos.answers['sign'], isNotNull);

      // Respostas semeadas na sucessora (A-05), SEM forjar a assinatura.
      final sucessoraGravada = (await m.store.loadRun(adotada.localId))!;
      expect(sucessoraGravada.answers['km']!.numberValue, 12345);
      expect(sucessoraGravada.answers['sign'], isNull);

      // Pedido guardado na fila local: UMA ação de adoção, chaveada por
      // tenant+usuário+client_action_id, com o vínculo da original.
      final adocao = await _criacoesYardDe(m, adotada.localId);
      expect(adocao, hasLength(1));
      expect(adocao.single.tenantId, devBootstrapSession.activeTenant.tenantId);
      expect(adocao.single.userId, _usuario);
      expect(adocao.single.clientActionId, isNotEmpty);
      expect(adocao.single.payload['original_local_run_id'], original.localId);
      expect(adocao.single.status, SyncStatus.pending);

      // Trabalho offline pós-adoção: resposta na sucessora entra na fila já
      // endereçada ao server id dela (reenvio sem depender de nova leitura).
      await m.repo.saveAnswer(
        runId: adotada.localId,
        answer: MobileChecklistAnswer(
          fieldId: 'km',
          numberValue: 222,
          answeredAt: _t1,
        ),
      );
      final resposta = (await _acoes(m)).where(
        (a) =>
            a.type == ChecklistSyncActionTypes.answerUpsert &&
            a.payload['local_run_id'] == adotada.localId,
      );
      expect(resposta.single.payload['server_run_id'], _runSucc);

      // O motivo e a cadeia de versões chegam pelo recibo do replay
      // (server_state.run do contrato 03a/10a), sem rota nova.
      final lote = _LoteChecklist(
        (acoes) => {
          'data': {
            'accepted': [
              for (final a in acoes)
                _reciboAceitadoComEstado(
                  a,
                  runId: _runSucc,
                  motivo: _motivoGestao,
                  reabertaDe: _runOrig,
                ),
            ],
          },
        },
      );
      await ChecklistSyncReplayService(
        queue: m.queue,
        api: lote,
      ).replayTenant(devBootstrapSession.activeTenant.tenantId);

      final info = await m.repo.yardCorrectionInfo(adotada.localId);
      expect(info, isNotNull);
      expect(info!.reopenReason, _motivoGestao);
      expect(info.hasPreviousVersion, isTrue);

      // O pedido fica GUARDADO na fila local: a adoção não foi enviada ainda
      // (o envio é pelo passe de sync, com a mesma chave).
      expect(m.remote.chamadasCriarOuAdotar, isEmpty);
    },
  );

  test(
    'T-08b: replay com tenant, usuário e client_action_id conserva a mesma sucessora após timeout e nova sessão',
    () async {
      final m = _Mundo();
      final original = await _originalConcluidaSincronizada(m);
      _gestaoReabriu(m);
      final adotada = await m.repo.prepareYardEntryRun(_processo);
      final chave = (await _criacoesYardDe(
        m,
        adotada.localId,
      )).single.clientActionId;

      // Timeout no envio da adoção: ação e run ficam (nada nasce de novo).
      m.remote.onCriarOuAdotar = (p, c) => throw const ApiTimeoutError();
      await m.repo.downloadPendingRuns();
      expect(
        (await _criacoesYardDe(m, adotada.localId)).single.status,
        SyncStatus.pending,
      );
      expect((await m.store.loadRun(adotada.localId))!.serverId, _runSucc);

      // Nova sessão (outro repositório, MESMO store/fila = restart do app):
      // retomar a tarefa devolve a MESMA sucessora, sem duplicar run nem ação.
      m.remote.onCriarOuAdotar = (p, c) => const YardRunCreateOutcome(
        serverRunId: _runSucc,
        adopted: true,
        reopenedFromRunId: _runOrig,
      );
      final repo2 = m.novoRepo();
      final retomada = await repo2.prepareYardEntryRun(_processo);
      expect(retomada.localId, adotada.localId);

      final minhas = (await m.store.loadRunsForWorkOrder(_processo))
          .where(
            (r) =>
                r.kind == MobileChecklistRunKind.yardEntry &&
                r.executedByUserId == _usuario,
          )
          .toList();
      expect(minhas, hasLength(2), reason: 'original + UMA sucessora');

      final adocao = await _criacoesYardDe(m, retomada.localId);
      expect(adocao, hasLength(1));
      expect(adocao.single.clientActionId, chave);

      // O replay usa a MESMA chave e converte a adoção em synced.
      m.remote.chamadasCriarOuAdotar.clear();
      await repo2.downloadPendingRuns();
      expect(m.remote.chamadasCriarOuAdotar, [chave]);
      expect(
        (await _criacoesYardDe(m, retomada.localId)).single.status,
        SyncStatus.synced,
      );
      expect((await m.store.loadRun(original.localId))!.serverId, _runOrig);
    },
  );

  test(
    'T-08c: conflito fica na fila e oferece resolução manual sem anunciar conclusão',
    () async {
      final m = _Mundo();
      final original = await _originalConcluidaSincronizada(m);

      // Trabalho tardio offline na original (resposta enfileirada após a
      // conclusão local) — o replay encontra a run TRAVADA no servidor.
      await m.repo.saveAnswer(
        runId: original.localId,
        answer: MobileChecklistAnswer(
          fieldId: 'km',
          numberValue: 999,
          answeredAt: _t1,
        ),
      );
      final loteTravado = _LoteChecklist(
        (acoes) => {
          'data': {
            'conflicts': [for (final a in acoes) _conflitoTravado(a)],
          },
        },
      );
      await ChecklistSyncReplayService(
        queue: m.queue,
        api: loteTravado,
      ).replayTenant(devBootstrapSession.activeTenant.tenantId);

      final atrasada = (await _acoes(m)).where(
        (a) =>
            a.type == ChecklistSyncActionTypes.answerUpsert &&
            a.payload['local_run_id'] == original.localId &&
            a.payload['field_id'] == 'km' &&
            a.payload['number_value'] == 999,
      );
      expect(atrasada.single.status, SyncStatus.conflict);
      // O conflito FICA na fila (resolução manual), nada some:
      expect(await _acoes(m), contains(atrasada.single));
      // O trabalho local permanece (resposta guardada no aparelho):
      expect(
        (await m.store.loadRun(original.localId))!.answers['km']!.numberValue,
        999,
      );

      // Aviso honesto: a gestão precisa reabrir; nunca "concluída".
      final aviso = await m.repo.yardRunBlockedNotice(original.localId);
      expect(aviso, isNotNull);
      expect(aviso, contains('reabrir'));
      expect(aviso!.toLowerCase(), isNot(contains('concluída com sucesso')));

      // Sem sucessora ainda, não há para onde reenviar: nada muda — todas as
      // ações presas da original continuam em conflito na fila.
      expect(await m.repo.reattachConflictedWorkToCorrection(_processo), 0);
      final presas = (await _acoes(m))
          .where(
            (a) =>
                a.type == ChecklistSyncActionTypes.answerUpsert &&
                a.payload['local_run_id'] == original.localId,
          )
          .toList();
      expect(presas, isNotEmpty);
      expect(presas.every((a) => a.status == SyncStatus.conflict), isTrue);

      // A gestão reabre → o app adota a sucessora e o trabalho preso volta
      // para a fila endereçado a ela (resolver conflito e reenviar sem perda).
      _gestaoReabriu(m);
      final adotada = await m.repo.prepareYardEntryRun(_processo);
      expect(adotada.answers['km']!.numberValue, 999);
      // Durante o conflito não resolvido NADA anunciou conclusão: a sucessora
      // recém-adotada está em andamento e a fila segue íntegra.
      expect(adotada.status, MobileChecklistRunStatus.inProgress);

      final reenviadas = await m.repo.reattachConflictedWorkToCorrection(
        _processo,
      );
      expect(reenviadas, greaterThanOrEqualTo(1));
      final naSucessora = (await _acoes(m)).where(
        (a) =>
            a.type == ChecklistSyncActionTypes.answerUpsert &&
            a.payload['local_run_id'] == adotada.localId &&
            a.payload['field_id'] == 'km' &&
            a.payload['number_value'] == 999,
      );
      expect(naSucessora.single.status, SyncStatus.pending);
      expect(naSucessora.single.payload['server_run_id'], _runSucc);

      // O reenvio é aceito pelo servidor: synced, sem segunda versão.
      final loteOk = _LoteChecklist(
        (acoes) => {
          'data': {
            'accepted': [
              for (final a in acoes)
                _reciboAceitadoComEstado(a, runId: _runSucc),
            ],
          },
        },
      );
      await ChecklistSyncReplayService(
        queue: m.queue,
        api: loteOk,
      ).replayTenant(devBootstrapSession.activeTenant.tenantId);
      expect(naSucessora.single.status, SyncStatus.pending);
      final apos = (await _acoes(m)).singleWhere(
        (a) => a.clientActionId == naSucessora.single.clientActionId,
      );
      expect(apos.status, SyncStatus.synced);
      final minhas = (await m.store.loadRunsForWorkOrder(_processo))
          .where(
            (r) =>
                r.kind == MobileChecklistRunKind.yardEntry &&
                r.executedByUserId == _usuario,
          )
          .toList();
      expect(minhas, hasLength(2));
    },
  );

  test(
    'T-09a: erro, timeout, rejected, pending_review e scan_failed preservam ação e blob; stored remove o blob',
    () async {
      final m = _Mundo();
      final upload = _UploadFake();
      final uploader = ChecklistAttachmentUploadService(
        store: m.store,
        blobStore: m.blobs,
        api: upload,
      );
      final tenant = devBootstrapSession.activeTenant.tenantId;

      // Run da 03b com FOTO (blob local) e resposta.
      await m.repo.cacheYardAvailability(_processo);
      final run = await m.repo.startYardRun(_processo);
      final att = await m.repo.addAttachment(
        runId: run.localId,
        fieldId: 'photo-1',
        fileName: 'foto.jpg',
        mimeType: 'image/jpeg',
        bytes: Uint8List.fromList([1, 2, 3]),
      );
      final ref = att.localBlobRef!;
      await m.repo.saveAnswer(
        runId: run.localId,
        answer: MobileChecklistAnswer(
          fieldId: 'km',
          numberValue: 777,
          answeredAt: _t0,
        ),
      );

      // (a) TIMEOUT no envio da criação: ação preservada, blob intacto.
      m.remote.onCriarOuAdotar = (p, c) => throw const ApiTimeoutError();
      await m.repo.downloadPendingRuns();
      expect(
        (await _criacoesYardDe(m, run.localId)).single.status,
        SyncStatus.pending,
      );
      expect(await m.blobs.load(ref), isNotNull);

      // (b) criação ok; resposta REJECTED no replay: ação fica (failed,
      //     reenviável), blob intacto.
      m.remote.onCriarOuAdotar = (p, c) =>
          const YardRunCreateOutcome(serverRunId: _runOrig);
      await m.repo.downloadPendingRuns();
      final loteRejeitado = _LoteChecklist(
        (acoes) => {
          'data': {
            'rejected': [for (final a in acoes) _rejeitado(a)],
          },
        },
      );
      await ChecklistSyncReplayService(
        queue: m.queue,
        api: loteRejeitado,
      ).replayTenant(tenant);
      final resposta = (await _acoes(m)).where(
        (a) =>
            a.type == ChecklistSyncActionTypes.answerUpsert &&
            a.payload['local_run_id'] == run.localId,
      );
      expect(resposta.single.status, SyncStatus.failed);
      expect(await m.blobs.load(ref), isNotNull);

      // (c) ERRO de rede no replay: ação preservada, blob intacto.
      await ChecklistSyncReplayService(
        queue: m.queue,
        api: _LoteSemRede(),
      ).replayTenant(tenant);
      expect(
        (await _acoes(m))
            .singleWhere(
              (a) => a.clientActionId == resposta.single.clientActionId,
            )
            .status,
        SyncStatus.failed,
      );
      expect(await m.blobs.load(ref), isNotNull);

      // (d) scan_failed, rejected e pending_review do upload preservam o blob
      // (o último estado fica pending_review: é ele que atravessa a correção e
      // prova o predicado central — M-12 o trata como stored e este teste morre).
      for (final status in ['scan_failed', 'rejected', 'pending_review']) {
        upload.status = status;
        await uploader.uploadTenant(tenant);
        expect(await m.blobs.load(ref), isNotNull, reason: status);
        expect(
          (await m.store.loadAttachments(
            run.localId,
            'photo-1',
          )).single.localBlobRef,
          ref,
          reason: status,
        );
      }

      // Correção: a gestão reabre; o reenvio sem perda leva o anexo NÃO
      // armazenado para a sucessora PRESERVANDO o blob (predicado central
      // checklist_reopen_blob_retention: nada além de `stored` remove).
      final schema = (await m.store.loadSchema(run.checklistId))!;
      await m.repo.completeRun(runId: run.localId, schema: schema);
      _gestaoReabriu(m);
      final adotada = await m.repo.prepareYardEntryRun(_processo);
      final reenviadas = await m.repo.reattachConflictedWorkToCorrection(
        _processo,
      );
      expect(reenviadas, greaterThanOrEqualTo(1));
      expect(await m.blobs.load(ref), isNotNull);
      final pendentes = await m.store.loadAttachmentsPendingUpload();
      expect(
        pendentes.where(
          (a) => a.runId == adotada.localId && a.localBlobRef == ref,
        ),
        hasLength(1),
        reason: 'a foto presa na original reenvia pela sucessora',
      );

      // (e) STORED remove o blob (somente ele).
      upload.status = 'stored';
      await uploader.uploadTenant(tenant);
      expect(await m.blobs.load(ref), isNull);
    },
  );

  test(
    'T-09b: localização desligada bloqueia envio e mantém o trabalho local',
    () async {
      final m = _Mundo();
      final original = await _originalConcluidaSincronizada(m);
      final acoesAntes = (await _acoes(m)).length;

      // Portão fechado: o envio da correção bloqueia ANTES de qualquer
      // chamada de rede; o estado local não muda.
      m.localizacaoAberta = false;
      _gestaoReabriu(m);
      m.remote.availabilityCalls = 0;
      expect(
        () => m.repo.adoptYardCorrectionRun(_processo),
        throwsA(isA<YardCorrectionLocationBlocked>()),
      );
      expect(m.remote.availabilityCalls, 0);

      // A preparação degradada mantém o trabalho local e não envia nada:
      // o app segue na versão encerrada (estado honesto) sem tocar a rede.
      final preparada = await m.repo.prepareYardEntryRun(_processo);
      expect(preparada.localId, original.localId);
      expect(m.remote.availabilityCalls, 0);

      final minhas = (await m.store.loadRunsForWorkOrder(_processo))
          .where(
            (r) =>
                r.kind == MobileChecklistRunKind.yardEntry &&
                r.executedByUserId == _usuario,
          )
          .toList();
      expect(minhas, hasLength(1));
      expect(minhas.single.answers['km']!.numberValue, 12345);
      expect(await _acoes(m), hasLength(acoesAntes));
    },
  );
}

/// Rede fora no replay: o lote lança erro de rede (como o Dio offline).
class _LoteSemRede implements ChecklistSyncBatchApi {
  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async =>
      throw const ApiNetworkError();
}
