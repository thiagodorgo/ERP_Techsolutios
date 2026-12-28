import '../telemetry/telemetry_local_store.dart';
import 'field_location_store.dart';
import 'location_buffer_owner_store.dart';
import 'location_consent_api.dart';
import 'location_consent_store.dart';

typedef LocationConsentSession = ({LocationConsentOwner owner, Object? epoch});

/// Leva a decisão de consentimento do titular à organização ANTES de qualquer
/// posição e de qualquer lote de telemetria (P4), e apaga o não enviado com
/// coordenada quando o titular revoga ou a organização recusa (P7, P8, P12).
///
/// Captura o dono e a época antes dos envios e resolve a API na hora de cada
/// chamada (a API muda a cada troca de token; CR17-01). A tela, o coordenador e
/// o envio de posições compartilham uma só passada de decisões por vez (P11).
class LocationConsentSync {
  LocationConsentSync({
    required LocationConsentStore store,
    required LocationConsentOwnerResolver currentOwner,
    required LocationConsentApi Function() api,
    required FieldLocationStore Function() fieldLocationStore,
    required TelemetryLocalStore Function() telemetryStore,
    Object? Function()? currentSession,
    LocationBufferOwnerStore? bufferOwner,
  }) : _bufferOwner = bufferOwner,
       _store = store,
       _currentOwner = currentOwner,
       _api = api,
       _fieldLocationStore = fieldLocationStore,
       _telemetryStore = telemetryStore,
       _currentSession = currentSession ?? _noSession;

  final LocationConsentStore _store;
  final LocationConsentOwnerResolver _currentOwner;
  final LocationConsentApi Function() _api;
  final FieldLocationStore Function() _fieldLocationStore;
  final TelemetryLocalStore Function() _telemetryStore;
  final Object? Function() _currentSession;
  final LocationBufferOwnerStore? _bufferOwner;
  Future<bool> _claims = Future.value(true);

  Future<bool>? _inFlight;
  LocationConsentOwner? _grantForbidden;
  Object? _grantForbiddenSession;

  static Object? _noSession() => null;

  LocationConsentSession? captureSession(String tenantId) {
    final owner = _currentOwner();
    if (owner == null || owner.tenantId != tenantId) return null;
    return (owner: owner, epoch: _currentSession());
  }

  bool isSessionCurrent(LocationConsentSession session) =>
      captureSession(session.owner.tenantId) == session;

  /// P14 (Emenda 1.3 §4 (a)): a organização recusou o aceite deste dono com
  /// 403 (perdeu `field_location:send`, ou o módulo está desligado). A tela
  /// mostra "Acesso não permitido". Vale até o próximo bootstrap que traga a
  /// sessão nova (uma sessão diferente da que estava no momento do 403).
  bool grantForbiddenFor(LocationConsentOwner owner) =>
      _grantForbidden == owner && _currentSession() == _grantForbiddenSession;

  /// `true` quando a organização já conhece a última decisão do dono da
  /// sessão. Sem dono (sem sessão autenticada) não há decisão a enviar, e a
  /// captura já está barrada porque o store responde "não": `true`. Erro ao ler
  /// o armazenamento com dono, ou falha no envio: `false` (falha fechada).
  ///
  /// Resíduo declarado (CR17R2-09 (c)): sem dono resolvível, uma decisão de
  /// outro dono que ficou pendente no aparelho não segura o lote.
  Future<bool> settleDecision(String tenantId) async {
    if (_currentOwner() == null) return true;
    final session = captureSession(tenantId);
    if (session == null) return false;
    return _settleDecision(session);
  }

  Future<bool> _settleDecision(LocationConsentSession session) async {
    if (!isSessionCurrent(session) ||
        (_bufferOwner != null && !await claimBuffer(session.owner.tenantId)) ||
        !isSessionCurrent(session)) {
      return false;
    }
    return _inFlight ??= _drain(session).whenComplete(() => _inFlight = null);
  }

  /// A fila manual legada precisa de uma marca de titular. A telemetria
  /// identifica cada linha pelo titular e preserva a fila de quem saiu.
  /// `false`: não deu para conferir, e nada de posição sai.
  Future<bool> claimBuffer(String tenantId) {
    final marks = _bufferOwner;
    if (marks == null) return Future.value(true);
    final session = captureSession(tenantId);
    if (session == null) return Future.value(false);
    return _claims = _claims.then((_) async {
      if (!isSessionCurrent(session)) return false;
      try {
        final previous = await marks.readBufferOwner(tenantId);
        if (!isSessionCurrent(session)) return false;
        if (previous == session.owner.userId) return true;
        await _fieldLocationStore().discardPendingForTenant(tenantId);
        if (!isSessionCurrent(session)) return false;
        await marks.writeBufferOwner(tenantId, session.owner.userId);
        return isSessionCurrent(session);
      } catch (_) {
        return false;
      }
    });
  }

  /// `settleDecision` e "concedido e confirmado pela organização".
  Future<bool> readyToSendPositions(String tenantId) async {
    final session = captureSession(tenantId);
    if (session == null || !await _settleDecision(session)) return false;
    return positionsStillAllowed(session);
  }

  /// A conferência local, sem rede, antes de cada envio de posição
  /// (CR17R2-01 (1)): o dono da sessão é o mesmo e o consentimento dele está
  /// concedido e confirmado.
  Future<bool> positionsStillAllowed(LocationConsentSession session) async {
    if (!isSessionCurrent(session)) return false;
    try {
      final status = await _store.status();
      return isSessionCurrent(session) &&
          status.granted &&
          status.serverState == LocationConsentServerState.registered;
    } catch (_) {
      return false;
    }
  }

  /// O titular aceita (a tela): grava a decisão e tenta registrá-la.
  Future<bool> accept(String tenantId) async {
    final session = captureSession(tenantId);
    if (session == null) return false;
    await _store.acceptManualCapture();
    return isSessionCurrent(session) && await _settleDecision(session);
  }

  /// O titular revoga (P7): a captura para na hora, o não enviado com
  /// coordenada daquela organização é apagado, e a revogação vai à organização.
  Future<bool> revoke(String tenantId) async {
    final session = captureSession(tenantId);
    if (session == null) return false;
    await _store.clearManualCapture();
    await _discardUnsentWithLocation(session);
    return isSessionCurrent(session) && await _settleDecision(session);
  }

  /// "Agora não" é uma decisão "não" (P13): o mesmo caminho da revogação; o
  /// store marca "não permitido" quando não havia "sim" antes (E2.6).
  Future<bool> decline(String tenantId) => revoke(tenantId);

  /// A organização recusou uma POSIÇÃO por falta de consentimento (P8): o
  /// registro volta a "não decidiu", o não enviado com coordenada é apagado, e
  /// o app nunca re-concede sozinho.
  Future<void> resetAfterServerRefusal(LocationConsentSession session) async {
    await _resetAfterServerRefusal(session);
  }

  Future<bool> _drain(LocationConsentSession session) async {
    final owner = session.owner;
    try {
      while (isSessionCurrent(session)) {
        // Ler → conferir o dono → resolver a API e enviar, sem espera entre a
        // conferência e o envio (CR17R2-05 (1)).
        final decision = await _store.pendingDecisionFor(owner);
        if (!isSessionCurrent(session)) return false;
        if (decision == null) return true;
        final api = _api();
        final sending = decision.granted
            ? api.grant(decision)
            : api.revoke(decision);

        LocationConsentApiResult? result;
        try {
          result = await sending;
        } on LocationConsentRefusedError catch (refusal) {
          if (!isSessionCurrent(session)) return false;
          if (refusal.reason == 'operator_profile_required') {
            // Fica pendente e é reenviada no próximo passe, sem gastar
            // tentativa (P10).
            // dart format off
            await _store.markServerState(owner, LocationConsentServerState.profileMissing);
            // dart format on
            return false;
          }
          if (!_refusesTheGrant(decision, refusal)) return false;
          if (refusal.statusCode == 403) _forbidGrant(session);
          result = null; // 403 ou 400 do aceite: o mesmo caminho do superseded
        }

        if (!isSessionCurrent(session)) return false;
        if (result == null ||
            result.status == LocationConsentApiStatus.superseded) {
          // superseded (P12), 403 do aceite (P14) e 400 do aceite (CR17R2-03).
          final reset = await _resetAfterServerRefusal(
            session,
            needsReconfirm: true,
            profileUpdatedAt: result?.profileUpdatedAt,
            refused: decision,
          );
          if (reset) return isSessionCurrent(session);
          // Emenda 1.5 (CX3-568-02): a decisão recusada já não é a pendente
          // de agora (o titular decidiu de novo enquanto ela ia). Ela fica
          // encerrada, e a mais nova sai neste mesmo passe.
          continue;
        }
        await _store.markAcknowledged(owner, decision.clientActionId);
        // Repete: se nasceu outra decisão enquanto esta ia, ela sai agora.
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  /// O aceite recusado com 403 (sem `field_location:send`, ou o módulo
  /// desligado na organização) ou 400 (`decided_at` mais de 5 min no futuro):
  /// "confirme de novo", sem laço e sem prender o portão. Emenda 1.9
  /// (E18C-02): só a recusa de DOMÍNIO zera e apaga; outro 400 ou 403 deixa a
  /// decisão pendente, e nada é apagado.
  bool _refusesTheGrant(
    LocationConsentDecision decision,
    LocationConsentRefusedError refusal,
  ) =>
      decision.granted &&
      (refusal.statusCode == 403 || refusal.statusCode == 400) &&
      isLocationConsentDomainRefusal(refusal.statusCode, refusal.reason);

  void _forbidGrant(LocationConsentSession session) {
    _grantForbidden = session.owner;
    _grantForbiddenSession = session.epoch;
  }

  /// Com [refused], só zera se ela ainda for a decisão pendente de agora, e
  /// devolve `false` quando não é (Emenda 1.5, CX3-568-02). O não enviado
  /// com coordenada é apagado nos dois casos (falha fechada).
  Future<bool> _resetAfterServerRefusal(
    LocationConsentSession session, {
    bool needsReconfirm = false,
    DateTime? profileUpdatedAt,
    LocationConsentDecision? refused,
  }) async {
    // A fila manual é compartilhada pelo tenant. Só a sessão que iniciou o
    // envio pode iniciar a limpeza; as demais linhas não têm sub próprio.
    if (!isSessionCurrent(session)) return false;
    final reset = await _store.resetAfterServerRefusal(
      session.owner,
      needsReconfirm: needsReconfirm,
      profileUpdatedAt: profileUpdatedAt,
      onlyIfPending: refused?.clientActionId,
    );
    await _discardUnsentWithLocation(session);
    return reset;
  }

  /// O apagamento único (CR17R2-08): os pontos do envio manual não enviados e
  /// os pulsos com coordenadas do titular que revogou ou recebeu a recusa.
  Future<void> _discardUnsentWithLocation(
    LocationConsentSession session,
  ) async {
    if (!isSessionCurrent(session)) return;
    final owner = session.owner;
    await _fieldLocationStore().discardPendingForTenant(owner.tenantId);
    if (!isSessionCurrent(session)) return;
    await _telemetryStore().discardLocationEventsForTenant(
      owner.tenantId,
      owner.userId,
    );
  }
}
