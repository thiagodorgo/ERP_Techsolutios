import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/auth/auth_notifier.dart';
import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/location/location_consent_store.dart';
import '../../../core/location/location_gate.dart';
import '../../../core/location/location_notice_texts.dart';
import '../../../core/sync/sync_providers.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/ui/mobile_kit.dart';
import 'location_consent_screen.dart' show locationConsentProcessorsText;
import 'location_consent_view.dart';

// B-LOC-GATE-APP — a tela do portão de localização (maquete aprovada
// `screen-refs/localizacao-bloqueio.reference.html`, uma aparência).
//
// Tela-modelo: a Privacidade (`location_consent_view.dart`). Só
// peças que já existem no kit: cabeçalho sem Voltar, apresentação centrada,
// faixa em destaque, cartão de situação, a lista "Como usamos sua
// localização" e o rodapé fixo. A regra mora no LocationGateNotifier; a tela
// só desenha o estado e chama a ação do botão.

/// Quantos registros de trabalho estão guardados no aparelho (as filas de
/// sincronização da organização ativa). Só lido fora da forma neutra.
final _locationGateQueueCountProvider = FutureProvider.autoDispose<int>((
  ref,
) async {
  final tenantId = ref
      .watch(bootstrapSessionProvider)
      .asData
      ?.value
      .activeTenant
      .tenantId;
  if (tenantId == null) return 0;
  return (await ref
          .watch(syncQueueRepositoryProvider)
          .pendingForTenant(tenantId))
      .length;
});

/// A linha da fila no rodapé, com singular e plural (Emenda 3): a parte em
/// destaque e o resto.
(String, String) _queueLine(int count) => count == 1
    ? (
        '1 registro guardado neste aparelho.',
        ' Nada se perde: ele será enviado à sua organização.',
      )
    : (
        '$count registros guardados neste aparelho.',
        ' Nada se perde: eles serão enviados à sua organização.',
      );

class LocationGateScreen extends ConsumerStatefulWidget {
  const LocationGateScreen({super.key});

  @override
  ConsumerState<LocationGateScreen> createState() => _LocationGateScreenState();
}

class _LocationGateScreenState extends ConsumerState<LocationGateScreen> {
  String? _openRow;
  bool _busy = false;

  @override
  Widget build(BuildContext context) {
    final gate = ref.watch(locationGateProvider);
    if (gate.isNeutral) return const _NeutralLocationGate();

    final queueCount =
        ref.watch(_locationGateQueueCountProvider).asData?.value ?? 0;
    final consent = gate.consentStatus;
    // "Aceite guardado…" só depois de aceitar, enquanto a organização ainda
    // não registrou o aceite (Emenda 3).
    final acceptedOffline =
        consent != null &&
        consent.granted &&
        consent.serverState == LocationConsentServerState.pending;
    final label = _buttonLabel(gate);
    final support = _supportText(gate);
    final (queueStrong, queueRest) = _queueLine(queueCount);

    return Scaffold(
      backgroundColor: context.psCores.fundo,
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Sem Voltar: com o portão fechado não há para onde voltar.
          const MobileScreenHeader(title: 'Localização'),
          Divider(height: 1, color: context.psCores.borda),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
              children: [
                const MobileIntroHeader(
                  icon: Icons.location_on_outlined,
                  title: locationGateTitle,
                  message: locationGateDescription,
                ),
                const SizedBox(height: 10),
                const MobileNoticeBanner(
                  key: Key('location-gate-highlight'),
                  icon: Icons.shield_outlined,
                  tone: PillTone.info,
                  message: locationGateHighlight,
                ),
                const SizedBox(height: 10),
                Semantics(
                  liveRegion: true,
                  child: MobileStatusCard(
                    key: const Key('location-gate-status'),
                    icon: _statusIcon(gate),
                    title: _statusText(gate),
                    // O aceite acontece aqui: o aviso de operadores (P7,
                    // B-MAPA-AWS-08) fica à vista antes do "Li e aceito".
                    subtitle: gate.status == LocationGateStatus.avisoPendente
                        ? locationConsentProcessorsText
                        : '',
                  ),
                ),
                if (label != null) ...[
                  const SizedBox(height: 12),
                  FilledButton.icon(
                    key: const Key('location-gate-primary-action'),
                    style: FilledButton.styleFrom(
                      minimumSize: const Size.fromHeight(48),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(10),
                      ),
                      textStyle: const TextStyle(fontWeight: FontWeight.w700),
                    ),
                    onPressed: _busy ? null : () => _act(gate),
                    icon: _busy
                        ? const LocationConsentButtonSpinner(onPrimary: true)
                        : Icon(_buttonIcon(gate), size: 20),
                    label: Text(label),
                  ),
                ],
                if (support != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Text(
                      support,
                      key: const Key('location-gate-support'),
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        fontSize: 12.5,
                        height: 17 / 12.5,
                        color: context.psCores.textoMudo,
                      ),
                    ),
                  ),
                const LocationConsentUsageLabel(),
                LocationConsentUsageList(
                  rows: _usageRows,
                  openRow: _openRow,
                  checkRows: _checkRows,
                  onToggle: (id) =>
                      setState(() => _openRow = _openRow == id ? null : id),
                ),
              ],
            ),
          ),
          MobileStickyBar(
            children: [
              Expanded(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    if (queueCount > 0)
                      _FooterLine(
                        key: const Key('location-gate-queue-count'),
                        icon: Icons.inventory_2_outlined,
                        text: Text.rich(
                          TextSpan(
                            children: [
                              TextSpan(
                                text: queueStrong,
                                style: TextStyle(
                                  color: context.psCores.texto,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                              TextSpan(text: queueRest),
                            ],
                          ),
                          style: _footerStyle(context.psCores),
                        ),
                      ),
                    if (acceptedOffline)
                      _FooterLine(
                        key: Key('location-gate-offline'),
                        icon: Icons.cloud_off_outlined,
                        text: Text(
                          locationGateOfflineNotice,
                          style: _footerStyle(context.psCores),
                        ),
                      ),
                    Center(
                      child: TextButton(
                        key: const Key('location-gate-logout'),
                        style: TextButton.styleFrom(
                          minimumSize: const Size(64, 48),
                        ),
                        onPressed: () =>
                            ref.read(authStateProvider.notifier).logout(),
                        child: const Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Icon(Icons.logout, size: 18),
                            SizedBox(width: 6),
                            Text('Sair da conta'),
                          ],
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Future<void> _act(LocationGateState gate) async {
    setState(() => _busy = true);
    try {
      final notifier = ref.read(locationGateProvider.notifier);
      switch (gate.status) {
        case LocationGateStatus.avisoPendente:
          await notifier.acceptNotice();
        case LocationGateStatus.permissaoPendente:
          await notifier.requestPermission();
        case LocationGateStatus.permissaoNegadaParaSempre ||
            LocationGateStatus.localizacaoExataPendente:
          await notifier.openAppSettings();
        case LocationGateStatus.localizacaoDesligada:
          await notifier.openLocationSettings();
        case LocationGateStatus.acessoNaoPermitido || LocationGateStatus.erro:
          await notifier.recheck();
        case LocationGateStatus.conferindo || LocationGateStatus.aberto:
          break;
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }
}

TextStyle _footerStyle(PsCores c) =>
    TextStyle(fontSize: 12.5, height: 17 / 12.5, color: c.textoMudo);

class _FooterLine extends StatelessWidget {
  const _FooterLine({required this.icon, required this.text, super.key});

  final IconData icon;
  final Widget text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 1),
            child: Icon(icon, size: 16, color: context.psCores.textoMudo),
          ),
          const SizedBox(width: 6),
          Expanded(child: text),
        ],
      ),
    );
  }
}

/// A forma neutra (Emenda 1, E2): só "Conferindo a localização…". Sem
/// rodapé, sem fila, sem "Sair da conta"; nada é lido aqui.
class _NeutralLocationGate extends StatelessWidget {
  const _NeutralLocationGate();

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: context.psCores.fundo,
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          MobileScreenHeader(title: 'Localização'),
          Divider(height: 1, color: context.psCores.borda),
          Expanded(
            child: Center(
              child: Padding(
                padding: EdgeInsets.all(24),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    CircularProgressIndicator.adaptive(),
                    SizedBox(height: 14),
                    Text(
                      'Conferindo a localização…',
                      key: Key('location-gate-neutral'),
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        fontSize: 14,
                        color: context.psCores.texto,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

const _checkRows = {'serve', 'quando', 'fechado', 'retirar'};

const _usageRows = <LocationConsentUsageRowData>[
  LocationConsentUsageRowData(
    id: 'serve',
    icon: Icons.map_outlined,
    title: 'Para que serve',
    lines: [
      'Mapa do despacho, trajeto e quilometragem do dia, para a sua '
          'organização enviar o chamado certo e conferir o atendimento.',
    ],
  ),
  LocationConsentUsageRowData(
    id: 'quando',
    icon: Icons.touch_app_outlined,
    title: 'Quando é capturada',
    lines: [
      'Quando você toca em Enviar localização na OS e, com o app aberto, '
          'a cada minuto.',
    ],
  ),
  LocationConsentUsageRowData(
    id: 'fechado',
    icon: Icons.block,
    title: 'Com o app fechado, nada',
    lines: [
      'Só com o app aberto: nada é capturado com o app fechado ou '
          'minimizado.',
    ],
  ),
  LocationConsentUsageRowData(
    id: 'quem',
    icon: Icons.person_outline,
    title: 'Quem vê',
    lines: ['As pessoas da sua organização que cuidam do despacho e do mapa.'],
  ),
  LocationConsentUsageRowData(
    id: 'retirar',
    icon: Icons.undo,
    title: 'Se você retirar o aceite',
    lines: [
      'O app deixa de abrir até você aceitar de novo. A localização que ainda '
          'não foi enviada é apagada do celular. Seus atendimentos, vistorias, '
          'fotos e despesas ficam guardados e não se perdem. O que já foi '
          'registrado continua guardado para a auditoria das OS.',
    ],
  ),
];

String _statusText(LocationGateState gate) => switch (gate.status) {
  LocationGateStatus.conferindo => 'Conferindo a localização…',
  LocationGateStatus.aberto => 'Localização pronta',
  LocationGateStatus.avisoPendente => _noticePendingText(gate.consentStatus),
  LocationGateStatus.permissaoPendente =>
    'Falta permitir a localização neste aparelho',
  LocationGateStatus.permissaoNegadaParaSempre =>
    'A localização está bloqueada para este app',
  LocationGateStatus.localizacaoExataPendente =>
    'A localização exata está desligada',
  LocationGateStatus.localizacaoDesligada =>
    'A localização do aparelho está desligada',
  LocationGateStatus.acessoNaoPermitido =>
    'Sua organização não liberou a localização para o seu acesso',
  LocationGateStatus.erro => 'Não foi possível conferir a localização',
};

IconData _statusIcon(LocationGateState gate) {
  final consent = gate.consentStatus;
  return switch (gate.status) {
    LocationGateStatus.avisoPendente when _noticeTextChanged(consent) =>
      Icons.info_outline,
    LocationGateStatus.avisoPendente when consent?.needsReconfirm ?? false =>
      Icons.business_outlined,
    LocationGateStatus.avisoPendente
        when consent?.kind == LocationConsentDecisionKind.revoked ||
            consent?.kind == LocationConsentDecisionKind.declined =>
      Icons.undo,
    LocationGateStatus.avisoPendente when consent?.granted ?? false =>
      Icons.info_outline,
    LocationGateStatus.avisoPendente => Icons.privacy_tip_outlined,
    LocationGateStatus.permissaoPendente => Icons.location_on_outlined,
    LocationGateStatus.permissaoNegadaParaSempre => Icons.block,
    LocationGateStatus.localizacaoExataPendente => Icons.my_location,
    LocationGateStatus.localizacaoDesligada => Icons.location_disabled,
    LocationGateStatus.acessoNaoPermitido => Icons.lock_outline,
    LocationGateStatus.erro => Icons.error_outline,
    LocationGateStatus.conferindo ||
    LocationGateStatus.aberto => Icons.location_on_outlined,
  };
}

/// Aceito com um texto de aviso que não é mais o vigente (P-MAPA-2=A). Vem
/// antes do "não registrou": o store também marca este caso para reaceite.
bool _noticeTextChanged(LocationConsentStatus? consent) =>
    consent?.granted == true &&
    consent?.textVersion != locationConsentTextVersion;

String _noticePendingText(LocationConsentStatus? consent) {
  if (_noticeTextChanged(consent)) {
    return 'O aviso de localização mudou. Leia e aceite para continuar.';
  }
  if (consent?.needsReconfirm ?? false) {
    return 'Sua organização não registrou o aceite anterior. Aceite de novo.';
  }
  if (consent?.kind == LocationConsentDecisionKind.revoked ||
      consent?.kind == LocationConsentDecisionKind.declined) {
    return 'Você retirou o aceite. O app fica bloqueado até aceitar de novo.';
  }
  return 'Falta aceitar o aviso';
}

String? _buttonLabel(LocationGateState gate) => switch (gate.status) {
  LocationGateStatus.avisoPendente => 'Li e aceito',
  LocationGateStatus.permissaoPendente => 'Permitir a localização',
  LocationGateStatus.permissaoNegadaParaSempre ||
  LocationGateStatus.localizacaoExataPendente =>
    'Abrir as configurações do aparelho',
  LocationGateStatus.localizacaoDesligada => 'Ligar a localização',
  LocationGateStatus.acessoNaoPermitido ||
  LocationGateStatus.erro => 'Tentar de novo',
  LocationGateStatus.conferindo || LocationGateStatus.aberto => null,
};

IconData _buttonIcon(LocationGateState gate) => switch (gate.status) {
  LocationGateStatus.avisoPendente => Icons.check_circle_outline,
  LocationGateStatus.permissaoPendente => Icons.location_on_outlined,
  LocationGateStatus.permissaoNegadaParaSempre ||
  LocationGateStatus.localizacaoExataPendente => Icons.settings_outlined,
  LocationGateStatus.localizacaoDesligada => Icons.my_location,
  _ => Icons.sync,
};

String? _supportText(LocationGateState gate) => switch (gate.status) {
  LocationGateStatus.permissaoPendente =>
    'Na pergunta do aparelho, escolha “Durante o uso do app”.',
  LocationGateStatus.permissaoNegadaParaSempre =>
    'Em Permissões › Localização, escolha “Permitir durante o uso do app” e '
        'volte para cá.',
  LocationGateStatus.localizacaoExataPendente =>
    'Ative “Usar localização exata” para este app.',
  LocationGateStatus.acessoNaoPermitido =>
    'Fale com quem cuida do seu cadastro na organização.',
  _ => null,
};
