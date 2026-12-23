import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/location/gps_service.dart';
import '../../../core/location/location_consent_providers.dart';
import '../../../core/location/location_consent_store.dart';
import '../../../core/location/location_consent_sync.dart';
import '../../../core/sync/sync_providers.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../../shared/ui/mobile_kit.dart';
import 'location_consent_view.dart';

/// Texto do aviso de privacidade do guincheiro (B-MAPA-AWS-08, fatia F8):
/// a posição sai só com latitude e longitude e vai à AWS e aos fornecedores
/// de dados de mapa dela. Nasce na tela, como manda a emenda em-mapaf8-orq-1617.
const locationConsentProcessorsText =
    'Para calcular a rota e o tempo, a posição (só latitude e longitude, sem '
    'nome, placa ou OS) é enviada à Amazon Web Services e aos fornecedores de '
    'dados de mapa dela, e pode ser processada fora do Brasil.';

/// Perfil › Privacidade › Localização (B-SAN3-17, itens 18 e 52; opção A da
/// maquete `localizacao-consentimento-3opcoes.reference.html`).
///
/// A tela de hoje refeita no mesmo esqueleto: três cartões (a decisão, a
/// organização e o GPS), as ações logo abaixo deles e, por último, a lista
/// "Como usamos sua localização", em que cada linha abre o detalhe logo abaixo
/// (`MobileExpandableRow`). Cada cartão abre a linha correspondente.
///
/// A retirada vai à organização pelo `LocationConsentSync`, antes de qualquer
/// posição; sem conexão, ela espera. O aceite acontece somente no portão.
class LocationConsentScreen extends ConsumerStatefulWidget {
  const LocationConsentScreen({super.key});

  @override
  ConsumerState<LocationConsentScreen> createState() =>
      _LocationConsentScreenState();
}

class _LocationConsentScreenState extends ConsumerState<LocationConsentScreen> {
  /// Um detalhe aberto por vez (`D-PADRAO-BLOCOS-CLICAVEIS`).
  String? _openRow;

  /// A ação em curso ('accept', 'decline' ou 'revoke'), ou nada.
  String? _busy;

  late final _ConsentScreenSync consentSync = _ConsentScreenSync(this);

  void _toggleRow(String id) =>
      setState(() => _openRow = _openRow == id ? null : id);

  void _openOnly(String id) => setState(() => _openRow = id);

  void _setBusy(String? action) => setState(() => _busy = action);

  @override
  Widget build(BuildContext context) {
    final statusAsync = ref.watch(locationConsentStatusProvider);
    final session = ref.watch(bootstrapSessionProvider).asData?.value;
    final tenantId = session?.activeTenant.tenantId ?? '';
    final userId = ref.watch(currentSyncUserIdProvider);
    // P14: o aceite deste dono voltou 403 desde o último bootstrap.
    final grantForbidden =
        userId != null &&
        tenantId.isNotEmpty &&
        ref
            .read(locationConsentSyncProvider)
            .grantForbiddenFor(
              LocationConsentOwner(tenantId: tenantId, userId: userId),
            );
    // O backend é a autoridade; a tela só esconde quando a sessão (ou a
    // organização, no P14) diz "não".
    final canSend =
        !grantForbidden &&
        (session == null ||
            session.permissions.contains('field_location:send'));
    final status = statusAsync.asData?.value;

    // B-APP-TEMAS: um layout só (o aprovado, antes chamado de "B").
    const title = 'Privacidade · Localização';

    final Widget body;
    if (status == null && statusAsync.hasError) {
      body = EmptyState(
        icon: Icons.error_outline,
        title: 'Não foi possível ler a sua decisão',
        message: 'Tente de novo em instantes.',
        action: TextButton(
          onPressed: () => ref.invalidate(locationConsentStatusProvider),
          child: const Text('Tentar de novo'),
        ),
      );
    } else if (status == null) {
      body = const Center(child: CircularProgressIndicator.adaptive());
    } else {
      // A vista recebe o estado pronto (Emenda 1, A4): só desenha.
      body = _ConsentScope(
        status: status,
        tenantId: tenantId,
        busy: _busy,
        consentSync: consentSync,
        child: LocationConsentView(
          props: _viewProps(
            status,
            canSend: canSend,
            tenantId: tenantId,
            captureRegistered: false,
          ),
        ),
      );
    }

    return ErpScaffold(title: title, body: body);
  }

  /// O estado pronto da vista: textos, linhas e ações, calculados uma vez
  /// aqui.
  LocationConsentViewProps _viewProps(
    LocationConsentStatus status, {
    required bool canSend,
    required String tenantId,
    required bool captureRegistered,
  }) {
    final gpsOk = ref.watch(gpsAvailableProvider).asData?.value;
    final decision = _DecisionView.of(status);
    final organization = _OrganizationView.of(status);
    return LocationConsentViewProps(
      blocked: !canSend,
      granted: status.granted,
      decisionPending: status.needsDecision || status.kind == null,
      askDecline: status.needsDecision,
      showReconfirm: status.needsReconfirm,
      decisionTitle: decision.title,
      decisionSubtitle: decision.subtitle,
      decisionShort: decision.short,
      organizationLine: organization.line,
      organizationShort: organization.short,
      organizationTone: organization.tone,
      organizationIcon: organization.icon,
      gpsAvailable: gpsOk,
      capture: locationCaptureSummary(
        captureRegistered: captureRegistered,
        consentOnDevice: status.granted,
        gpsAvailable: gpsOk != false,
      ),
      rows: [
        for (final row in _rows(status, decision, organization, gpsOk))
          LocationConsentUsageRowData(
            id: row.id,
            icon: row.icon,
            title: row.title,
            lines: row.lines,
            trailing: row.trailing,
            facts: row.facts,
            action: row.action,
          ),
      ],
      openRow: _openRow,
      onToggleRow: _toggleRow,
      onOpenRow: _openOnly,
      busy: _busy,
      onAccept: () => consentSync.accept(tenantId),
      onDecline: () => consentSync.decline(tenantId),
      onRevoke: () => consentSync.revoke(tenantId),
      blockedState: _blockedState,
    );
  }

  List<_UsageRow> _rows(
    LocationConsentStatus status,
    _DecisionView decision,
    _OrganizationView organization,
    bool? gpsOk,
  ) {
    return [
      const _UsageRow(
        id: 'uso',
        icon: Icons.map_outlined,
        title: 'Mapa, trajeto e quilometragem',
        lines: [
          'Sua organização usa a sua localização para o mapa do despacho, o trajeto e a quilometragem do dia.',
          locationConsentProcessorsText,
        ],
      ),
      const _UsageRow(
        id: 'quando',
        icon: Icons.touch_app_outlined,
        title: 'Ao enviar na OS e a cada minuto',
        lines: [locationConsentWhenText],
      ),
      const _UsageRow(
        id: 'fechado',
        icon: Icons.block_outlined,
        title: 'Com o app fechado, nada',
        lines: [locationConsentClosedAppText],
      ),
      const _UsageRow(
        id: 'mudar',
        icon: Icons.undo_outlined,
        title: 'Retirar o aceite',
        lines: [
          'Você pode retirar o aceite em Perfil › Privacidade. Sem o aceite, o app deixa de abrir até você aceitar de novo.',
          'Ao retirar o aceite, a captura para na hora, e a localização ainda não enviada é apagada do celular. Atendimentos, vistorias, fotos e despesas ficam guardados.',
          locationConsentHistoryText,
        ],
      ),
      _UsageRow(
        id: 'registro',
        icon: Icons.apartment_outlined,
        title: 'Registro na organização',
        trailing: MobilePill(
          label: organization.short,
          tone: organization.tone,
        ),
        lines: [organization.line],
        facts: [
          ('Aviso', decision.short),
          ('Aceito em', _dayTime(status.decidedAt)),
          ('Na organização', organization.short),
        ],
      ),
      _UsageRow(
        id: 'gps',
        icon: gpsOk == false
            ? Icons.gps_off_outlined
            : Icons.gps_fixed_outlined,
        title: 'GPS do dispositivo',
        trailing: MobilePill(
          label: gpsOk == false ? 'Indisponível' : 'Disponível',
          tone: gpsOk == false ? PillTone.danger : PillTone.done,
        ),
        lines: [
          gpsOk == false
              ? 'O GPS do aparelho está desligado ou o app não tem permissão para usá-lo.'
              : 'O GPS do aparelho está ligado e o app tem permissão para usá-lo.',
        ],
        action: gpsOk == false
            ? (
                'Abrir configurações',
                () =>
                    ref.read(geolocatorLocationPortProvider).openAppSettings(),
              )
            : null,
      ),
    ];
  }
}

/// As ações da tela, com o estado de "em curso" e a releitura do estado. Os
/// botões chamam `consentSync.<ação>(tenantId)`.
class _ConsentScreenSync {
  _ConsentScreenSync(this._state);

  final _LocationConsentScreenState _state;

  Future<void> accept(String tenantId) =>
      _run('accept', (sync) => sync.accept(tenantId));

  Future<void> decline(String tenantId) =>
      _run('decline', (sync) => sync.decline(tenantId));

  Future<void> revoke(String tenantId) => _confirmAndRevoke(tenantId);

  Future<void> _confirmAndRevoke(String tenantId) async {
    final confirmed = await showDialog<bool>(
      context: _state.context,
      builder: (context) => AlertDialog(
        title: const Text('Retirar o aceite da localização?'),
        content: const Text(
          'O app será bloqueado até você aceitar de novo. O que você já fez continua guardado.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: const Text('Cancelar'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('Retirar e bloquear'),
          ),
        ],
      ),
    );
    if (confirmed == true) {
      await _run('revoke', (sync) => sync.revoke(tenantId));
    }
  }

  Future<void> _run(
    String action,
    Future<bool> Function(LocationConsentSync sync) call,
  ) async {
    if (_state._busy != null) return;
    _state._setBusy(action);
    try {
      await call(_state.ref.read(locationConsentSyncProvider));
    } finally {
      if (_state.mounted) {
        _state.ref.invalidate(locationConsentStatusProvider);
        _state._setBusy(null);
      }
    }
  }
}

/// O estado da tela para as ações (a decisão, a organização ativa e a ação em
/// curso).
class _ConsentScope extends InheritedWidget {
  const _ConsentScope({
    required this.status,
    required this.tenantId,
    required this.busy,
    required this.consentSync,
    required super.child,
  });

  final LocationConsentStatus status;
  final String tenantId;
  final String? busy;
  final _ConsentScreenSync consentSync;

  @override
  bool updateShouldNotify(_ConsentScope oldWidget) =>
      status != oldWidget.status ||
      tenantId != oldWidget.tenantId ||
      busy != oldWidget.busy;
}

/// Uma linha da lista "Como usamos sua localização".
class _UsageRow {
  const _UsageRow({
    required this.id,
    required this.icon,
    required this.title,
    required this.lines,
    this.trailing,
    this.facts = const [],
    this.action,
  });

  final String id;
  final IconData icon;
  final String title;
  final List<String> lines;
  final Widget? trailing;
  final List<(String, String)> facts;
  final (String, VoidCallback)? action;
}

/// O estado "Acesso não permitido" da tela, um só (o T1/T9 do `bsan319b`
/// contam 1 chamada por arquivo).
const _blockedState = PermissionBlockedState(
  title: 'Acesso não permitido',
  message:
      'Seu perfil não tem permissão para enviar localização. Fale com o administrador da sua organização.',
);

/// O cartão e a linha da decisão.
class _DecisionView {
  const _DecisionView(this.title, this.subtitle, this.short);

  factory _DecisionView.of(LocationConsentStatus status) {
    final kind = status.kind;
    if (status.needsDecision || kind == null) {
      return const _DecisionView(
        'Aceite pendente',
        'Aceite o aviso na entrada para continuar usando o app.',
        'Pendente',
      );
    }
    return switch (kind) {
      LocationConsentDecisionKind.granted => const _DecisionView(
        'Aviso aceito',
        'Permitido durante o uso do app.',
        'Permitido',
      ),
      LocationConsentDecisionKind.revoked => _DecisionView(
        'Aceite pendente',
        locationConsentDeclineLine(kind),
        'Aceite retirado',
      ),
      LocationConsentDecisionKind.declined => _DecisionView(
        'Aceite pendente',
        locationConsentDeclineLine(kind),
        'Aviso não aceito',
      ),
    };
  }

  final String title;
  final String subtitle;
  final String short;
}

/// O cartão e a linha da organização: a linha de estado (§2.4 do plano v2).
class _OrganizationView {
  const _OrganizationView(this.line, this.short, this.tone, this.icon);

  factory _OrganizationView.of(LocationConsentStatus status) {
    final line = locationConsentOrganizationLine(status);
    if (status.needsReconfirm) {
      return _OrganizationView(
        line,
        'Confirme de novo',
        PillTone.warning,
        Icons.error_outline,
      );
    }
    return switch (status.serverState) {
      LocationConsentServerState.none => _OrganizationView(
        line,
        'Sem decisão',
        PillTone.neutral,
        Icons.apartment_outlined,
      ),
      LocationConsentServerState.pending => _OrganizationView(
        line,
        'Aguardando conexão',
        PillTone.warning,
        Icons.cloud_off_outlined,
      ),
      LocationConsentServerState.registered => _OrganizationView(
        line,
        'Registrado',
        PillTone.done,
        Icons.apartment_outlined,
      ),
      LocationConsentServerState.profileMissing => _OrganizationView(
        line,
        'Sem cadastro',
        PillTone.warning,
        Icons.person_off_outlined,
      ),
    };
  }

  final String line;
  final String short;
  final PillTone tone;
  final IconData icon;

  Color colorOf(PsCores c) => switch (tone) {
    PillTone.done => c.sucesso,
    PillTone.warning => c.atencao,
    _ => c.textoMudo,
  };
}

/// A linha de estado da organização (§2.4 do plano v2; "Aceite retirado" e
/// "Aviso não aceito" moram no cartão da decisão, E2.6).
String locationConsentOrganizationLine(LocationConsentStatus status) {
  // Aceito com o aviso anterior (P-MAPA-2=A): o motivo é o aviso novo, não a
  // organização (que registrou a decisão anterior).
  if (status.needsReconfirm &&
      status.granted &&
      status.textVersion != locationConsentTextVersion) {
    return 'O aviso de localização mudou. Aceite de novo na entrada do app.';
  }
  if (status.needsReconfirm) {
    return 'Confirme de novo: a sua organização não registrou a decisão anterior.';
  }
  return switch (status.serverState) {
    LocationConsentServerState.none =>
      'Sua decisão fica registrada na sua organização.',
    // dart format off
    LocationConsentServerState.pending => 'Aguardando conexão para registrar na sua organização',
    // dart format on
    LocationConsentServerState.registered =>
      'Registrado na sua organização em ${_dayTime(status.registeredAt)}',
    LocationConsentServerState.profileMissing =>
      'Seu cadastro de profissional ainda não existe nesta organização. Peça ao gestor para cadastrar você em Profissionais.',
  };
}

String _dayTime(DateTime? value) {
  if (value == null) return '—';
  final local = value.toLocal();
  String p(int n) => n.toString().padLeft(2, '0');
  return '${p(local.day)}/${p(local.month)} ${p(local.hour)}:${p(local.minute)}';
}
