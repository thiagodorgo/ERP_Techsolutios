import '../telemetry/telemetry_local_store.dart';
import 'field_location_store.dart';
import 'location_buffer_owner_store.dart';
import 'location_consent_api.dart';
import 'location_consent_store.dart';

/// Leva a decisão de consentimento do titular à organização ANTES de qualquer
/// posição e de qualquer lote de telemetria (P4), e apaga o não enviado com
/// coordenada quando o titular revoga ou a organização recusa (P7, P8, P12).
///
/// Recebe resolvedores, não instâncias que mudam: o dono e a API são lidos na
/// hora de cada envio (a API muda a cada troca de token; CR17-01). Todo envio de
/// decisão passa por aqui, em exclusão mútua (single-flight, P11): a tela, o
/// coordenador e o envio das posições.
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
  DateTime? _supersededProfileAt;
  LocationConsentOwner? _grantForbidden;
  Object? _grantForbiddenSession;

  static Object? _noSession() => null;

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
    final owner = _currentOwner();
    if (owner == null) return true;
    if (owner.tenantId != tenantId) return false;
    if (_bufferOwner != null && !await claimBuffer(tenantId)) return false;
    return _inFlight ??= _drain(owner).whenComplete(() => _inFlight = null);
  }

  /// A fila manual legada precisa de uma marca de titular. A telemetria
  /// identifica cada linha pelo titular e preserva a fila de quem saiu.
  /// `false`: não deu para conferir, e nada de posição sai.
  Future<bool> claimBuffer(String tenantId) {
    final marks = _bufferOwner;
    if (marks == null) return Future.value(true);
    return _claims = _claims.then((_) async {
      final owner = _currentOwner();
      if (owner == null || owner.tenantId != tenantId) return false;
      try {
        final previous = await marks.readBufferOwner(tenantId);
        if (previous == owner.userId) return true;
        await _fieldLocationStore().discardPendingForTenant(tenantId);
        await marks.writeBufferOwner(tenantId, owner.userId);
        return true;
      } catch (_) {
        return false;
      }
    });
  }

  /// `settleDecision` e "concedido e confirmado pela organização".
  Future<bool> readyToSendPositions(String tenantId) async {
    if (!await settleDecision(tenantId)) return false;
    return positionsStillAllowed(tenantId);
  }

  /// A conferência local, sem rede, antes de cada envio de posição
  /// (CR17R2-01 (1)): o dono da sessão é o mesmo e o consentimento dele está
  /// concedido e confirmado.
  Future<bool> positionsStillAllowed(String tenantId) async {
    final owner = _currentOwner();
    if (owner == null || owner.tenantId != tenantId) return false;
    try {
      final status = await _store.status();
      return status.granted &&
          status.serverState == LocationConsentServerState.registered;
    } catch (_) {
      return false;
    }
  }

  /// O titular aceita (a tela): grava a decisão e tenta registrá-la.
  Future<bool> accept(String tenantId) async {
    await _store.acceptManualCapture();
    return settleDecision(tenantId);
  }

  /// O titular revoga (P7): a captura para na hora, o não enviado com
  /// coordenada daquela organização é apagado, e a revogação vai à organização.
  Future<bool> revoke(String tenantId) async {
    final owner = _currentOwner();
    await _store.clearManualCapture();
    await _discardUnsentWithLocation(tenantId, owner);
    return settleDecision(tenantId);
  }

  /// "Agora não" é uma decisão "não" (P13): o mesmo caminho da revogação; o
  /// store marca "não permitido" quando não havia "sim" antes (E2.6).
  Future<bool> decline(String tenantId) => revoke(tenantId);

  /// A organização recusou uma POSIÇÃO por falta de consentimento (P8): o
  /// registro volta a "não decidiu", o não enviado com coordenada é apagado, e
  /// o app nunca re-concede sozinho.
  Future<void> resetAfterServerRefusal(String tenantId) async {
    final owner = _currentOwner();
    if (owner == null) {
      await _discardUnsentWithLocation(tenantId, null);
      return;
    }
    await _resetAfterServerRefusal(owner, tenantId);
  }

  Future<bool> _drain(LocationConsentOwner owner) async {
    final tenantId = owner.tenantId;
    try {
      while (true) {
        // Ler → conferir o dono → resolver a API e enviar, sem espera entre a
        // conferência e o envio (CR17R2-05 (1)).
        final decision = await _store.pendingDecisionFor(owner);
        if (_currentOwner() != owner) return false;
        if (decision == null) return true;
        final api = _api();
        final sending = decision.granted
            ? api.grant(decision)
            : api.revoke(decision);

        LocationConsentApiResult? result;
        try {
          result = await sending;
        } on LocationConsentRefusedError catch (refusal) {
          if (refusal.reason == 'operator_profile_required') {
            // Fica pendente e é reenviada no próximo passe, sem gastar
            // tentativa (P10).
            // dart format off
            await _store.markServerState(owner, LocationConsentServerState.profileMissing);
            // dart format on
            return false;
          }
          if (!_refusesTheGrant(decision, refusal)) return false;
          if (refusal.statusCode == 403) _forbidGrant(owner);
          result = null; // 403 ou 400 do aceite: o mesmo caminho do superseded
        }

        if (result == null ||
            result.status == LocationConsentApiStatus.superseded) {
          // superseded (P12), 403 do aceite (P14) e 400 do aceite (CR17R2-03).
          _supersededProfileAt = result?.profileUpdatedAt;
          // dart format off
          final reset = await _resetAfterServerRefusal(owner, tenantId, needsReconfirm: true, refused: decision);
          // dart format on
          if (reset) return true;
          // Emenda 1.5 (CX3-568-02): a decisão recusada já não é a pendente
          // de agora (o titular decidiu de novo enquanto ela ia). Ela fica
          // encerrada, e a mais nova sai neste mesmo passe.
          continue;
        }
        await _store.markAcknowledged(owner, decision.clientActionId);
        // Repete: se nasceu outra decisão enquanto esta ia, ela sai agora.
      }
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

  void _forbidGrant(LocationConsentOwner owner) {
    _grantForbidden = owner;
    _grantForbiddenSession = _currentSession();
  }

  /// Com [refused], só zera se ela ainda for a decisão pendente de agora, e
  /// devolve `false` quando não é (Emenda 1.5, CX3-568-02). O não enviado
  /// com coordenada é apagado nos dois casos (falha fechada).
  Future<bool> _resetAfterServerRefusal(
    LocationConsentOwner owner,
    String tenantId, {
    bool needsReconfirm = false,
    LocationConsentDecision? refused,
  }) async {
    final profileUpdatedAt = needsReconfirm ? _supersededProfileAt : null;
    _supersededProfileAt = null;
    final reset = await _store.resetAfterServerRefusal(
      owner,
      needsReconfirm: needsReconfirm,
      profileUpdatedAt: profileUpdatedAt,
      onlyIfPending: refused?.clientActionId,
    );
    await _discardUnsentWithLocation(tenantId, owner);
    return reset;
  }

  /// O apagamento único (CR17R2-08): os pontos do envio manual não enviados e
  /// os pulsos com coordenadas do titular que revogou ou recebeu a recusa.
  Future<void> _discardUnsentWithLocation(
    String tenantId,
    LocationConsentOwner? owner,
  ) async {
    await _fieldLocationStore().discardPendingForTenant(tenantId);
    if (owner != null && owner.tenantId == tenantId) {
      await _telemetryStore().discardLocationEventsForTenant(
        tenantId,
        owner.userId,
      );
    }
  }
}
