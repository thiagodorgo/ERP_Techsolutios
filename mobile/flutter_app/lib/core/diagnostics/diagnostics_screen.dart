import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../features/campo/ui/campo_kit.dart';
import '../../features/campo/ui/diagnostico_app_tela.dart';
import '../../shared/ui/erp_components.dart';
import '../bootstrap/bootstrap_repository.dart';
import '../config/app_config.dart';
import '../network/connectivity_repository.dart';
import '../sync/sync_action_labels.dart';
import '../sync/sync_action_presentation.dart';
import '../sync/sync_conflict_resolver.dart';
import '../sync/sync_interrupted_reclaim.dart';
import '../sync/sync_models.dart';
import '../sync/sync_providers.dart';
import '../sync/sync_stalled_resolver.dart';

final _diagnosticActionsProvider = FutureProvider.autoDispose
    .family<List<SyncAction>, String>((ref, tenantId) {
      return ref.watch(syncQueueRepositoryProvider).actionsForTenant(tenantId);
    });

class DiagnosticsScreen extends ConsumerWidget {
  const DiagnosticsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final networkStatus = ref.watch(networkStatusProvider);
    final sessionState = ref.watch(bootstrapSessionProvider);
    final session = sessionState.asData?.value;
    final tenant = session?.activeTenant;
    final actionsState = tenant == null
        ? null
        : ref.watch(_diagnosticActionsProvider(tenant.tenantId));
    final actions = actionsState?.asData?.value ?? const <SyncAction>[];
    final channelOff = ref.watch(expenseSyncChannelOffProvider);
    final summary = SyncPresentationCounts.fromActions(
      actions,
      expenseChannelOff: channelOff,
    );

    void refresh() {
      if (tenant == null) {
        ref.invalidate(bootstrapSessionProvider);
      } else {
        ref.invalidate(_diagnosticActionsProvider(tenant.tenantId));
      }
    }

    return DiagnosticoAppTela(
      organizacao: tenant?.displayName ?? 'Organização indisponível',
      contexto: session == null ? null : TenantContextBar(session: session),
      organizacaoId: tenant?.tenantId,
      versao: kAppVersion,
      acoesPendentes: summary.pending,
      acoesComFalha: summary.errors,
      resumoFila:
          'Pendentes: ${summary.pending} · Processadas: ${summary.synced}'
          ' · Erros: ${summary.errors} · Conflitos: ${summary.conflicts}',
      porDominio: _domainBreakdown(actions),
      ultimoEnvio: _ultimoEnvio(context, actions),
      conexao: switch (networkStatus) {
        NetworkStatus.online => DiagnosticoConexao.estavel,
        NetworkStatus.offline => DiagnosticoConexao.semConexao,
        NetworkStatus.checking => DiagnosticoConexao.verificando,
        NetworkStatus.unknown => DiagnosticoConexao.desconhecida,
      },
      situacao: sessionState.hasError || actionsState?.hasError == true
          ? CampoSituacao.erro
          : sessionState.isLoading || actionsState?.isLoading == true
          ? CampoSituacao.carregando
          : networkStatus == NetworkStatus.offline
          ? CampoSituacao.offline
          : CampoSituacao.normal,
      erros: [
        for (final action in actions)
          if (action.lastSafeError != null &&
              !_notAProblem.contains(
                presentSyncAction(action, expenseChannelOff: channelOff),
              ))
            DiagnosticoErro(
              selo: 'Envio',
              tom: CampoTom.erro,
              titulo: _problemTitle(action),
              detalhe: action.lastSafeError!,
            ),
      ],
      onVerFila: () => context.push('/sync'),
      onVoltar: () {
        if (context.canPop()) {
          context.pop();
        } else {
          context.go('/profile');
        }
      },
      onTentarDeNovo: refresh,
      onAtualizar: refresh,
    );
  }
}

String _ultimoEnvio(BuildContext context, List<SyncAction> actions) {
  DateTime? latest;
  for (final action in actions) {
    final processedAt = action.processedAt;
    if (action.status == SyncStatus.synced &&
        action.lastErrorCode != syncServerVersionKeptErrorCode &&
        action.lastErrorCode != syncDiscardedErrorCode &&
        processedAt != null &&
        (latest == null || processedAt.isAfter(latest))) {
      latest = processedAt;
    }
  }
  if (latest == null) return 'Sem envio registrado';
  final local = latest.toLocal();
  final labels = MaterialLocalizations.of(context);
  return '${labels.formatShortDate(local)} · '
      '${labels.formatTimeOfDay(TimeOfDay.fromDateTime(local))}';
}

// B-O6R-11, conserto pós-junta (A-01): "Aguardando envio" e "Descartado" não
// são problema, e os códigos deste bloco nunca aparecem crus como título.
const _notAProblem = {
  SyncPresentation.awaitingBackend,
  SyncPresentation.discarded,
};

const _codesWithActionLabel = {
  syncInterruptedErrorCode,
  syncDiscardedErrorCode,
};

String _problemTitle(SyncAction action) {
  final code = action.lastErrorCode;
  if (_codesWithActionLabel.contains(code)) return syncActionLabel(action.type);
  return code ?? 'erro_seguro';
}

String _domainBreakdown(List<SyncAction> actions) {
  int checklist = 0, rdv = 0, os = 0, estoque = 0, outro = 0;
  for (final a in actions) {
    if (a.type.startsWith('checklist_')) {
      checklist++;
    } else if (a.type.startsWith('expense_')) {
      rdv++;
    } else if (a.type.startsWith('work_order')) {
      os++;
    } else if (a.type.startsWith('inventory_')) {
      estoque++;
    } else {
      outro++;
    }
  }
  final parts = <String>[];
  if (rdv > 0) parts.add('RDV: $rdv');
  if (checklist > 0) parts.add('Checklist: $checklist');
  if (os > 0) parts.add('OS: $os');
  if (estoque > 0) parts.add('Estoque: $estoque');
  if (outro > 0) parts.add('Outro: $outro');
  return parts.isEmpty ? 'Sem ações na fila.' : parts.join(' · ');
}
