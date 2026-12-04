import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/appearance/app_appearance.dart';
import '../../../core/appearance/app_appearance_providers.dart';
import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/location/gps_service.dart';
import '../../../core/location/location_consent_providers.dart';
import '../../../core/location/location_consent_store.dart';
import '../../../core/location/location_consent_sync.dart';
import '../../../core/sync/sync_providers.dart';
import '../../../shared/theme/erp_mobile_theme.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../../shared/ui/mobile_kit.dart';
import 'aparencias/location_consent_aparencias_shared.dart';
import 'aparencias/location_consent_view_b.dart';
import 'aparencias/location_consent_view_c.dart';

/// B-APP-APARENCIA (F1) — o bloco "Captura" da opção C: a conferência de envio
/// que já existe (`positionsStillAllowed`: concedido, registrado e o dono da
/// sessão igual), lida a cada mudança da decisão. A regra continua lá.
final _captureRegisteredProvider = FutureProvider.autoDispose<bool>((
  ref,
) async {
  await ref.watch(locationConsentStatusProvider.future);
  final tenantId =
      ref.watch(bootstrapSessionProvider).asData?.value.activeTenant.tenantId ??
      '';
  return ref.read(locationConsentSyncProvider).positionsStillAllowed(tenantId);
});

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
    final needsDecision = status == null || status.needsDecision;

    // B-APP-APARENCIA (F1): a aparência que a pessoa escolheu no Perfil.
    // Carregando: o indicador da tela (nunca a A antes da B); erro: a A.
    final appearanceAsync = ref.watch(
      screenAppearanceProvider(kLocationConsentAppearanceKey),
    );
    final appearance = appearanceAsync.asData?.value;
    final appearanceLoading = appearance == null && appearanceAsync.isLoading;

    final title = appearance == AppAppearance.b
        ? 'Privacidade · Localização'
        : !canSend
        ? 'Privacidade · Localização'
        : (needsDecision
              ? 'Localização em campo'
              : 'Privacidade · Localização');

    final Widget body;
    if (appearanceLoading) {
      body = const Center(child: CircularProgressIndicator.adaptive());
    } else if (status == null && statusAsync.hasError) {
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
      // As vistas B e C recebem o estado pronto (Emenda 1, A4); a A é o corpo
      // de hoje, sem mudança.
      LocationConsentViewProps props() => _viewProps(
        status,
        canSend: canSend,
        tenantId: tenantId,
        captureRegistered:
            appearance == AppAppearance.c &&
            (ref.watch(_captureRegisteredProvider).asData?.value ?? false),
      );
      body = _ConsentScope(
        status: status,
        tenantId: tenantId,
        busy: _busy,
        consentSync: consentSync,
        child: switch (appearance ?? AppAppearance.a) {
          AppAppearance.a =>
            canSend ? _consentBody(context, status) : const _BlockedBody(),
          AppAppearance.b => LocationConsentViewB(props: props()),
          AppAppearance.c => LocationConsentViewC(props: props()),
        },
      );
    }

    return ErpScaffold(title: title, body: body);
  }

  /// O estado pronto das vistas B e C: os mesmos textos, linhas e ações da A,
  /// calculados uma vez aqui.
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

  Widget _consentBody(BuildContext context, LocationConsentStatus status) {
    final gpsAsync = ref.watch(gpsAvailableProvider);
    final gpsOk = gpsAsync.asData?.value;
    final organization = _OrganizationView.of(status);
    final decision = _DecisionView.of(status);

    return SingleChildScrollView(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Card(
            key: const Key('consent-status-card'),
            color: status.granted
                ? Theme.of(context).colorScheme.tertiaryContainer
                : Theme.of(context).colorScheme.surfaceContainerHighest,
            child: ListTile(
              onTap: () => _openOnly('mudar'),
              leading: Icon(
                status.granted
                    ? Icons.verified_user_outlined
                    : Icons.privacy_tip_outlined,
              ),
              title: Text(decision.title),
              subtitle: Text(decision.subtitle),
            ),
          ),
          const SizedBox(height: 12),
          Card(
            key: const Key('consent-organization-card'),
            child: ListTile(
              onTap: () => _openOnly('registro'),
              leading: Icon(organization.icon, color: organization.color),
              title: const Text('Na sua organização'),
              subtitle: Text(organization.line),
            ),
          ),
          const SizedBox(height: 12),
          Card(
            key: const Key('consent-gps-card'),
            child: ListTile(
              onTap: () => _openOnly('gps'),
              leading: Icon(
                gpsOk == false
                    ? Icons.gps_off_outlined
                    : Icons.gps_fixed_outlined,
              ),
              title: const Text('GPS do dispositivo'),
              trailing: gpsAsync.when(
                data: (ok) => OperationalStatusChip(
                  label: ok ? 'Disponível' : 'Indisponível',
                  status: ok ? 'success' : 'danger',
                ),
                loading: () => const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator.adaptive(strokeWidth: 2),
                ),
                error: (_, _) => const OperationalStatusChip(
                  label: 'Indisponível',
                  status: 'danger',
                ),
              ),
            ),
          ),
          const SizedBox(height: 16),
          // A retirada fica logo depois dos cartões. O aceite acontece somente
          // no portão obrigatório de entrada.
          const _ConsentActions(),
          const SizedBox(height: 16),
          _ConsentUsageList(
            rows: _rows(status, decision, organization, gpsOk),
            openRow: _openRow,
            onToggle: _toggleRow,
          ),
        ],
      ),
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

  static _ConsentScope of(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<_ConsentScope>()!;

  @override
  bool updateShouldNotify(_ConsentScope oldWidget) =>
      status != oldWidget.status ||
      tenantId != oldWidget.tenantId ||
      busy != oldWidget.busy;
}

/// As ações da decisão. O nome curto é um apelido, para o bloco das ações ter
/// uma marca única na tela (a âncora da MA25 é o uso, logo depois dos cartões).
typedef _ConsentActions = _ConsentActionsView;

class _ConsentActionsView extends StatelessWidget {
  const _ConsentActionsView();

  @override
  Widget build(BuildContext context) {
    final scope = _ConsentScope.of(context);
    final status = scope.status;
    final consentSync = scope.consentSync;
    final tenantId = scope.tenantId;
    final busy = scope.busy;
    // Enquanto uma decisão é registrada, nenhuma outra ação aceita toque.
    return IgnorePointer(
      ignoring: busy != null,
      child: _buttons(status, consentSync, tenantId, busy),
    );
  }

  Widget _buttons(
    LocationConsentStatus status,
    _ConsentScreenSync consentSync,
    String tenantId,
    String? busy,
  ) {
    if (status.granted) {
      return OutlinedButton.icon(
        key: const Key('consent-revoke'),
        onPressed: () => consentSync.revoke(tenantId),
        icon: busy == 'revoke'
            ? const _ButtonSpinner()
            : const Icon(Icons.block_outlined),
        label: const Text('Retirar o aceite'),
      );
    }
    return const Text(
      'O aviso é aceito na entrada do app. Volte ao início para continuar.',
      key: Key('consent-gate-note'),
      textAlign: TextAlign.center,
      style: TextStyle(fontSize: 12.5, color: ErpMobileTheme.inkMuted),
    );
  }
}

class _ButtonSpinner extends StatelessWidget {
  const _ButtonSpinner({this.onPrimary = false});

  final bool onPrimary;

  @override
  Widget build(BuildContext context) => SizedBox(
    width: 18,
    height: 18,
    child: CircularProgressIndicator(
      strokeWidth: 2,
      color: onPrimary ? Colors.white : null,
      semanticsLabel: 'Registrando',
    ),
  );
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

class _ConsentUsageList extends StatelessWidget {
  const _ConsentUsageList({
    required this.rows,
    required this.openRow,
    required this.onToggle,
  });

  final List<_UsageRow> rows;
  final String? openRow;
  final void Function(String id) onToggle;

  @override
  Widget build(BuildContext context) {
    return Card(
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 14, 14, 6),
            child: Text(
              'Como usamos sua localização',
              style: Theme.of(context).textTheme.titleSmall,
            ),
          ),
          for (final row in rows)
            MobileExpandableRow(
              key: Key('consent-row-${row.id}'),
              title: row.title,
              expanded: openRow == row.id,
              onToggle: () => _toggleRow(row.id),
              leading: Icon(row.icon, size: 20, color: ErpMobileTheme.inkMuted),
              trailing: row.trailing,
              detail: _RowDetail(row: row, onClose: () => onToggle(row.id)),
            ),
          const SizedBox(height: 6),
        ],
      ),
    );
  }

  void _toggleRow(String id) => onToggle(id);
}

class _RowDetail extends StatelessWidget {
  const _RowDetail({required this.row, required this.onClose});

  final _UsageRow row;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    final action = row.action;
    return Padding(
      padding: const EdgeInsets.fromLTRB(14, 6, 14, 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (final line in row.lines)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: Text(
                line,
                style: const TextStyle(fontSize: 13, color: ErpMobileTheme.ink),
              ),
            ),
          if (row.facts.isNotEmpty)
            Wrap(
              spacing: 18,
              runSpacing: 6,
              children: [
                for (final (label, value) in row.facts)
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        label,
                        style: const TextStyle(
                          fontSize: 11.5,
                          color: ErpMobileTheme.inkMuted,
                        ),
                      ),
                      Text(
                        value,
                        style: const TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w700,
                          color: ErpMobileTheme.ink,
                        ),
                      ),
                    ],
                  ),
              ],
            ),
          Align(
            alignment: Alignment.centerRight,
            child: Wrap(
              spacing: 8,
              children: [
                if (action != null)
                  TextButton(onPressed: action.$2, child: Text(action.$1)),
                TextButton(onPressed: onClose, child: const Text('Fechar')),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// O estado "Acesso não permitido" da tela, um só para as 3 aparências
/// (B-APP-APARENCIA F1: o T1/T9 do `bsan319b` contam 1 chamada por arquivo).
const _blockedState = PermissionBlockedState(
  title: 'Acesso não permitido',
  message:
      'Seu perfil não tem permissão para enviar localização. Fale com o administrador da sua organização.',
);

/// "Acesso não permitido" (padrão do #540). Se havia consentimento, a
/// revogação continua e funciona: a rota de revogar não exige a permissão de
/// enviar (P6).
class _BlockedBody extends StatelessWidget {
  const _BlockedBody();

  @override
  Widget build(BuildContext context) {
    final scope = _ConsentScope.of(context);
    return SingleChildScrollView(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _blockedState,
          if (scope.status.granted) ...[
            const SizedBox(height: 14),
            const Text(
              'Aviso aceito · Permitido durante o uso do app.',
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 13, color: ErpMobileTheme.inkMuted),
            ),
            const SizedBox(height: 12),
            OutlinedButton.icon(
              key: const Key('consent-revoke'),
              onPressed: () => scope.consentSync.revoke(scope.tenantId),
              icon: scope.busy == 'revoke'
                  ? const _ButtonSpinner()
                  : const Icon(Icons.block_outlined),
              label: const Text('Retirar o aceite'),
            ),
          ],
        ],
      ),
    );
  }
}

/// O cartão e a linha da decisão.
class _DecisionView {
  const _DecisionView(this.title, this.subtitle, this.short);

  factory _DecisionView.of(LocationConsentStatus status) {
    final kind = status.kind;
    if (status.needsDecision || kind == null) {
      return const _DecisionView(
        'Consentimento pendente',
        'Autorize para poder enviar sua localização.',
        'Pendente',
      );
    }
    return switch (kind) {
      LocationConsentDecisionKind.granted => const _DecisionView(
        'Consentimento concedido',
        'Permitido durante o uso do app.',
        'Permitido',
      ),
      LocationConsentDecisionKind.revoked => _DecisionView(
        'Consentimento pendente',
        locationConsentDeclineLine(kind),
        'Revogado',
      ),
      LocationConsentDecisionKind.declined => _DecisionView(
        'Consentimento pendente',
        locationConsentDeclineLine(kind),
        'Não permitido',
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

  Color get color => switch (tone) {
    PillTone.done => ErpMobileTheme.success,
    PillTone.warning => ErpMobileTheme.warning,
    _ => ErpMobileTheme.inkMuted,
  };
}

/// A linha de estado da organização (§2.4 do plano v2; "Revogado" e "Não
/// permitido" moram no cartão da decisão, E2.6).
String locationConsentOrganizationLine(LocationConsentStatus status) {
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
