import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/connectivity_repository.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_medidas.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../../../shared/ui/erp_components.dart' show PsFocusRing;
import '../../../shared/ui/ps_componentes.dart';
import '../domain/authority_removal.dart';
import '../state/authority_auth_notifier.dart';
import '../state/authority_removals_controller.dart';
import 'authority_layout.dart';
import 'authority_removal_photos.dart';
import '../../../shared/theme/ps_letra.dart';

/// Rótulo e tom de cada situação (maquete aprovada).
extension AuthoritySituationLabel on AuthorityRequestSituation {
  String get label => switch (this) {
    AuthorityRequestSituation.waiting => 'Aguardando sincronizar',
    AuthorityRequestSituation.failed => 'Não enviado',
    AuthorityRequestSituation.sent => 'Enviado',
    AuthorityRequestSituation.received => 'Recebido',
    AuthorityRequestSituation.closed => 'Encerrado pelo pátio',
  };

  /// Sem fila (na web), nada espera para sincronizar.
  String labelFor({required bool offlineQueue}) =>
      this == AuthorityRequestSituation.waiting && !offlineQueue
      ? 'Sem confirmação'
      : label;

  PillTone get tone => switch (this) {
    AuthorityRequestSituation.waiting => PillTone.purple,
    AuthorityRequestSituation.failed => PillTone.danger,
    AuthorityRequestSituation.sent => PillTone.info,
    AuthorityRequestSituation.received => PillTone.done,
    AuthorityRequestSituation.closed => PillTone.neutral,
  };
}

/// "Hoje 13:56", "Ontem 17:40" ou "05/12 09:00", na hora do aparelho.
String authorityWhen(DateTime at, {DateTime? now}) {
  String two(int n) => n.toString().padLeft(2, '0');
  final local = at.toLocal();
  final today = (now ?? DateTime.now()).toLocal();
  final days = DateTime(
    today.year,
    today.month,
    today.day,
  ).difference(DateTime(local.year, local.month, local.day)).inHours;
  final time = '${two(local.hour)}:${two(local.minute)}';
  if (local.year == today.year &&
      local.month == today.month &&
      local.day == today.day) {
    return 'Hoje $time';
  }
  if (days > 0 && days <= 25) return 'Ontem $time';
  return '${two(local.day)}/${two(local.month)} $time';
}

/// Um aviso em faixa, com ação opcional.
class AuthorityNotice extends StatelessWidget {
  const AuthorityNotice({
    required this.message,
    this.icon = Icons.warning_amber_outlined,
    this.actionLabel,
    this.onAction,
    super.key,
  });

  final String message;
  final IconData icon;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final fg = c.textoSobreEstado(c.atencao);
    return Semantics(
      liveRegion: true,
      container: true,
      child: Container(
        margin: const EdgeInsets.only(bottom: 10),
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
        decoration: BoxDecoration(
          color: c.atencaoFundo,
          borderRadius: BorderRadius.circular(PsMedidas.cantoBotao),
          border: Border.all(color: c.atencao, width: c.larguraBorda),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Icon(icon, size: 18, color: fg),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    message,
                    style: TextStyle(
                      fontSize: PsLetra.rotulo,
                      fontWeight: FontWeight.w600,
                      color: fg,
                    ),
                  ),
                ),
              ],
            ),
            if (actionLabel != null)
              Align(
                alignment: Alignment.centerRight,
                child: TextButton(
                  onPressed: onAction,
                  style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                  child: Text(actionLabel!),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// Os avisos que valem para qualquer tela da autoridade.
List<Widget> authorityNotices(WidgetRef ref, AuthorityRemovalsState state) => [
  if (state.sessionEnded)
    AuthorityNotice(
      icon: Icons.lock_outline,
      message: ref.watch(authorityOfflineQueueProvider)
          ? 'Sessão encerrada. Entre de novo; os pedidos guardados continuam '
                'no aparelho.'
          : 'O seu acesso terminou. Entre de novo para continuar.',
      actionLabel: 'Entrar de novo',
      onAction: () =>
          unawaited(ref.read(authorityAuthStateProvider.notifier).logout()),
    ),
  if (state.failure == AuthoritySendFailure.rejected &&
      state.pendingPhotos.isNotEmpty)
    const AuthorityNotice(
      icon: Icons.warning_amber,
      message: 'O envio de foto foi recusado. A foto continua no aparelho.',
    ),
  if (state.storageFailed && ref.watch(authorityOfflineQueueProvider))
    const AuthorityNotice(
      message:
          'Não foi possível ler ou guardar os pedidos neste aparelho. '
          'Tente de novo.',
    ),
];

/// O que ainda está no aparelho.
String authorityPendingPhotosMessage(int count) => count == 1
    ? '1 foto guardada no aparelho, ainda para enviar.'
    : '$count fotos guardadas no aparelho, ainda para enviar.';

/// Fotos de pedidos que já saíram da lista: não podem ficar caladas.
int authorityOrphanPhotos(AuthorityRemovalsState state) {
  final shown = {for (final item in state.items) item.clientActionId};
  return state.pendingPhotos.entries
      .where((entry) => !shown.contains(entry.key))
      .fold(0, (total, entry) => total + entry.value);
}

/// "Meus pedidos": só os da própria credencial.
class AuthorityRequestsList extends ConsumerStatefulWidget {
  const AuthorityRequestsList({this.showTitle = true, super.key});

  final bool showTitle;

  @override
  ConsumerState<AuthorityRequestsList> createState() =>
      _AuthorityRequestsListState();
}

class _AuthorityRequestsListState extends ConsumerState<AuthorityRequestsList> {
  /// Só para o "há N min" andar; a releitura é do controlador.
  late final Timer _clock;
  Object? _openRequest;

  Object _key(AuthorityRequestItem item) =>
      item.clientActionId ?? item.photoTargetRef ?? item;

  @override
  void initState() {
    super.initState();
    _clock = Timer.periodic(const Duration(minutes: 1), (_) => setState(() {}));
  }

  @override
  void dispose() {
    _clock.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final state = ref.watch(authorityRemovalsProvider);
    final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;
    final queue = ref.watch(authorityOfflineQueueProvider);
    final controller = ref.read(authorityRemovalsProvider.notifier);
    void refresh() => unawaited(controller.sync());

    ref.listen(
      authorityAuthStateProvider.select((value) => value.asData?.value.session),
      (previous, next) {
        if (_openRequest != null) setState(() => _openRequest = null);
      },
    );
    final items = state.items;
    final updatedAt = state.updatedAt;
    final minutes = updatedAt == null
        ? null
        : DateTime.now().toUtc().difference(updatedAt).inMinutes;
    // Na web a pessoa vê a hora da última atualização.
    final lastUpdate = updatedAt == null
        ? null
        : 'Última atualização: ${authorityWhen(updatedAt).toLowerCase()}.';
    final muted = TextStyle(fontSize: PsLetra.legenda, color: c.textoMudo);
    final stale =
        !offline &&
        state.failure == AuthoritySendFailure.transient &&
        minutes != null;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (widget.showTitle) const PsSectionTitle('Meus pedidos'),
        ...authorityNotices(ref, state),
        if (offline)
          AuthorityNotice(
            icon: Icons.wifi_off_outlined,
            message: !queue
                ? 'Sem conexão. ${lastUpdate ?? 'Os seus pedidos aparecem '
                          'quando a internet voltar.'}'
                : minutes == null
                ? 'Sem conexão. O que está guardado vai quando a internet '
                      'voltar.'
                : 'Sem conexão. A situação é a da última atualização, há '
                      '$minutes min.',
          )
        else if (state.failure == AuthoritySendFailure.rateLimited)
          AuthorityNotice(
            message: queue
                ? 'Muitos pedidos em pouco tempo. Aguarde alguns minutos. '
                      'Os dados ficam aqui.'
                : 'Muitos pedidos em pouco tempo. Aguarde alguns minutos. '
                      '${lastUpdate ?? ''}',
          )
        else if (stale)
          AuthorityNotice(
            message: queue
                ? 'Atualizado há $minutes min. A atualização não conseguiu '
                      'falar com o servidor.'
                : '$lastUpdate Toque em Atualizar para conferir de novo.',
            actionLabel: 'Atualizar',
            onAction: refresh,
          ),
        // Sem internet ou desatualizado, a faixa acima já diz há quanto tempo.
        if (!offline && !stale)
          Row(
            children: [
              Expanded(
                child: Text(
                  state.refreshing
                      ? 'Atualizando…'
                      : minutes == null
                      ? 'Atualiza sozinho a cada 15 min'
                      : 'Atualizado há $minutes min · atualiza sozinho a cada '
                            '15 min',
                  style: muted,
                ),
              ),
              IconButton(
                tooltip: 'Atualizar',
                constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
                onPressed: state.refreshing ? null : refresh,
                icon: const Icon(Icons.sync),
              ),
            ],
          ),
        if (state.loading && items.isEmpty)
          const PsSkeleton(rows: 2)
        else if (items.isEmpty && updatedAt == null && state.failure != null)
          PsEmptyState(
            icon: Icons.cloud_off_outlined,
            title: 'Não foi possível atualizar os seus pedidos',
            message: queue
                ? 'Confira a internet e tente de novo. Pedir remoção continua '
                      'funcionando.'
                : 'Confira a internet e tente de novo.',
            action: AuthorityKeyboardAction(
              onPressed: refresh,
              child: PsSecondaryButton(
                label: 'Tentar de novo',
                icon: Icons.sync,
                onPressed: refresh,
              ),
            ),
          )
        else if (items.isEmpty)
          const PsEmptyState(
            icon: Icons.local_shipping_outlined,
            title: 'Você ainda não pediu remoção',
            message:
                'Os pedidos que você fizer aparecem aqui, com a situação de '
                'cada um.',
          )
        else
          for (final item in items)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: _RequestCard(
                item: item,
                offlineQueue: queue,
                expanded: _openRequest == _key(item),
                onToggle: queue
                    ? null
                    : () => setState(() {
                        final key = _key(item);
                        _openRequest = _openRequest == key ? null : key;
                      }),
                pendingPhotos: state.pendingPhotos[item.clientActionId] ?? 0,
                onRetry: () =>
                    unawaited(controller.retry(item.clientActionId!)),
              ),
            ),
        if (authorityOrphanPhotos(state) case final orphans when orphans > 0)
          AuthorityNotice(
            icon: Icons.schedule,
            message: authorityPendingPhotosMessage(orphans),
          ),
        const SizedBox(height: 4),
        Text(
          'Aparecem só os pedidos que você fez. Ver e liberar veículo é no '
          'portal web do órgão.',
          style: muted,
        ),
      ],
    );
  }
}

class _RequestCard extends StatelessWidget {
  const _RequestCard({
    required this.item,
    required this.offlineQueue,
    required this.onRetry,
    required this.pendingPhotos,
    required this.expanded,
    this.onToggle,
  });

  final AuthorityRequestItem item;
  final bool offlineQueue;
  final int pendingPhotos;
  final VoidCallback onRetry;
  final bool expanded;
  final VoidCallback? onToggle;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final muted = TextStyle(fontSize: PsLetra.rotulo, color: c.textoMudo);
    final missing = item.missingLabels;
    final plate = item.plate ?? 'Sem placa';
    final situation = item.awaitingTow
        ? 'Aceito, aguarda guincho'
        : item.situation.labelFor(offlineQueue: offlineQueue);
    final heading = Row(
      children: [
        Expanded(
          child: Text(
            plate,
            style: TextStyle(
              fontSize: PsLetra.corpo,
              fontWeight: FontWeight.w800,
              color: c.texto,
            ),
          ),
        ),
        PsSituationLabel(situation, tone: item.situation.tone),
        if (!offlineQueue)
          Icon(expanded ? Icons.expand_less : Icons.expand_more),
      ],
    );
    return PsCard(
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (onToggle == null)
            heading
          else
            Semantics(
              label:
                  '${expanded ? 'Fechar' : 'Abrir'} pedido $plate, $situation',
              button: true,
              expanded: expanded,
              onTap: onToggle,
              excludeSemantics: true,
              child: PsFocusRing(
                child: InkWell(
                  onTap: onToggle,
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(minHeight: 48),
                    child: heading,
                  ),
                ),
              ),
            ),
          const SizedBox(height: 6),
          Text(item.location ?? 'Local não informado', style: muted),
          Text(authorityWhen(item.requestedAt), style: muted),
          if (missing.isNotEmpty) ...[
            const SizedBox(height: 4),
            Text('O pátio vai completar: ${missing.join(', ')}.', style: muted),
          ],
          if (item.situation == AuthorityRequestSituation.failed) ...[
            const SizedBox(height: 4),
            Text(
              offlineQueue
                  ? 'Nada foi registrado; o pedido continua no aparelho.'
                  : 'Nada foi registrado. Faça o pedido de novo.',
              style: muted,
            ),
            const SizedBox(height: 8),
            if (offlineQueue)
              PsSecondaryButton(label: 'Tentar de novo', onPressed: onRetry),
          ],
          if (pendingPhotos > 0) ...[
            const SizedBox(height: 4),
            Text(authorityPendingPhotosMessage(pendingPhotos), style: muted),
          ],
          if (expanded) ...[
            const SizedBox(height: 8),
            Text('Motivo: ${item.reason ?? 'não informado'}', style: muted),
          ],
          if ((offlineQueue || expanded) && item.photoTargetRef != null)
            AuthorityRemovalPhotos(
              key: ValueKey(item.photoTargetRef),
              photoTargetRef: item.photoTargetRef!,
              inline: !offlineQueue,
            ),
        ],
      ),
    );
  }
}
