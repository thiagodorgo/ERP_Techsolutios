import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/auth/auth_notifier.dart';
import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/location/location_consent_store.dart';
import '../../../core/location/location_gate.dart';
import '../../../core/location/location_notice_texts.dart';
import '../../../core/sync/sync_providers.dart';
import '../../../shared/theme/erp_mobile_theme.dart';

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
    return Scaffold(
      backgroundColor: ErpMobileTheme.pageBg,
      appBar: AppBar(title: const Text('Localização')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
          children: [
            const Text(
              locationGateTitle,
              style: TextStyle(
                color: ErpMobileTheme.ink,
                fontSize: 24,
                fontWeight: FontWeight.w800,
              ),
            ),
            const SizedBox(height: 8),
            const Text(
              locationGateDescription,
              style: TextStyle(
                color: ErpMobileTheme.inkMuted,
                fontSize: 15,
                height: 1.4,
              ),
            ),
            const SizedBox(height: 16),
            _HighlightCard(text: locationGateHighlight),
            const SizedBox(height: 16),
            Text(
              _statusText(gate),
              key: const Key('location-gate-status'),
              style: const TextStyle(
                color: ErpMobileTheme.ink,
                fontWeight: FontWeight.w700,
              ),
            ),
            if (_supportText(gate) case final support?) ...[
              const SizedBox(height: 6),
              Text(
                support,
                style: const TextStyle(color: ErpMobileTheme.inkMuted),
              ),
            ],
            if (_buttonLabel(gate) case final label?) ...[
              const SizedBox(height: 16),
              Semantics(
                button: true,
                label: label,
                child: FilledButton(
                  key: const Key('location-gate-primary-action'),
                  style: FilledButton.styleFrom(
                    minimumSize: const Size.fromHeight(48),
                  ),
                  onPressed: _busy ? null : () => _act(gate),
                  child: _busy
                      ? const SizedBox.square(
                          dimension: 20,
                          child: CircularProgressIndicator.adaptive(
                            strokeWidth: 2,
                          ),
                        )
                      : Text(label),
                ),
              ),
            ],
            const SizedBox(height: 20),
            const Text(
              'Como usamos sua localização',
              style: TextStyle(
                color: ErpMobileTheme.ink,
                fontSize: 17,
                fontWeight: FontWeight.w800,
              ),
            ),
            const SizedBox(height: 8),
            for (final row in _usageRows)
              _UsageRow(
                row: row,
                open: _openRow == row.id,
                onTap: () => setState(
                  () => _openRow = _openRow == row.id ? null : row.id,
                ),
              ),
            const SizedBox(height: 16),
            Text(
              '$queueCount registros guardados neste aparelho. '
              'Nada se perde: eles serão enviados à sua organização.',
              key: const Key('location-gate-queue-count'),
              style: const TextStyle(color: ErpMobileTheme.inkMuted),
            ),
            if (gate.consentStatus?.serverState ==
                LocationConsentServerState.pending) ...[
              const SizedBox(height: 8),
              const Text(
                locationGateOfflineNotice,
                style: TextStyle(color: ErpMobileTheme.warningInk),
              ),
            ],
            const SizedBox(height: 8),
            Semantics(
              button: true,
              label: 'Sair da conta',
              child: TextButton(
                style: TextButton.styleFrom(
                  minimumSize: const Size.fromHeight(48),
                ),
                onPressed: () => ref.read(authStateProvider.notifier).logout(),
                child: const Text('Sair da conta'),
              ),
            ),
          ],
        ),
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

class _NeutralLocationGate extends StatelessWidget {
  const _NeutralLocationGate();

  @override
  Widget build(BuildContext context) {
    return const Scaffold(
      backgroundColor: ErpMobileTheme.pageBg,
      body: SafeArea(
        child: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              CircularProgressIndicator.adaptive(),
              SizedBox(height: 16),
              Text(
                'Conferindo a localização…',
                key: Key('location-gate-neutral'),
                style: TextStyle(
                  color: ErpMobileTheme.ink,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _HighlightCard extends StatelessWidget {
  const _HighlightCard({required this.text});

  final String text;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const Key('location-gate-highlight'),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: const Color(0xFFFFF7ED),
        border: Border.all(color: const Color(0xFFFED7AA)),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Text(
        text,
        style: const TextStyle(
          color: ErpMobileTheme.warningInk,
          fontWeight: FontWeight.w700,
          height: 1.35,
        ),
      ),
    );
  }
}

class _UsageData {
  const _UsageData(this.id, this.title, this.detail);

  final String id;
  final String title;
  final String detail;
}

const _usageRows = <_UsageData>[
  _UsageData(
    'purpose',
    'Para que serve',
    'Mapa do despacho, trajeto e quilometragem do dia, para a sua '
        'organização enviar o chamado certo e conferir o atendimento.',
  ),
  _UsageData(
    'when',
    'Quando é capturada',
    'Quando você toca em Enviar localização na OS e, com o app aberto, '
        'a cada minuto.',
  ),
  _UsageData(
    'closed',
    'Com o app fechado, nada',
    'Só com o app aberto: nada é capturado com o app fechado ou minimizado.',
  ),
  _UsageData(
    'who',
    'Quem vê',
    'As pessoas da sua organização que cuidam do despacho e do mapa.',
  ),
  _UsageData(
    'withdraw',
    'Se você retirar o aceite',
    'O app deixa de abrir até você aceitar de novo. A localização que ainda '
        'não foi enviada é apagada do celular. Seus atendimentos, vistorias, '
        'fotos e despesas ficam guardados e não se perdem. O que já foi '
        'registrado continua guardado para a auditoria das OS.',
  ),
];

class _UsageRow extends StatelessWidget {
  const _UsageRow({required this.row, required this.open, required this.onTap});

  final _UsageData row;
  final bool open;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Column(
        children: [
          ListTile(
            onTap: onTap,
            title: Text(row.title),
            trailing: Icon(open ? Icons.expand_less : Icons.expand_more),
          ),
          if (open)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
              child: Align(
                alignment: Alignment.centerLeft,
                child: Text(
                  row.detail,
                  style: const TextStyle(color: ErpMobileTheme.inkMuted),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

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

String _noticePendingText(LocationConsentStatus? consent) {
  if (consent?.needsReconfirm ?? false) {
    return 'Sua organização não registrou o aceite anterior. Aceite de novo.';
  }
  if (consent?.granted == true &&
      consent?.textVersion != locationConsentTextVersion) {
    return 'O aviso de localização mudou. Leia e aceite para continuar.';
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
