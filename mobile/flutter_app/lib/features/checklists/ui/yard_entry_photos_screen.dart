import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/evidence/evidence_picker.dart';
import '../../../core/network/connectivity_repository.dart';
import '../../../core/permissions/mobile_gates.dart';
import '../../../core/sync/auto_sync_coordinator.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_medidas.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../data/yard_entry_photo_upload.dart';
import '../domain/yard_entry_photo.dart';
import 'checklist_navigation.dart';
import 'yard_reception_screen.dart' show yardReceptionLocation;
import 'yard_processes_screen.dart' show scheduleYardProcessesAutoRefresh;

String yardEntryPhotosLocation(String processId) =>
    '/yard-processes/${Uri.encodeComponent(processId)}/entry-photos';

/// B-FECHA-VISTORIA-FOTOS (F3b) — "Fotos da entrada": uma foto por posição que
/// a vistoria de recepção pede. A foto fica no aparelho até a confirmação do
/// envio; sair com posições faltando não perde nada.
///
/// Bases visuais: `screen-refs/mobile/evidencias.png` (cartão com filete, ícone,
/// situação e barra fixa) e `checklist-coleta.png` (cabeçalho e contagem).
class YardEntryPhotosScreen extends ConsumerStatefulWidget {
  const YardEntryPhotosScreen({required this.processId, super.key});

  final String processId;

  @override
  ConsumerState<YardEntryPhotosScreen> createState() =>
      _YardEntryPhotosScreenState();
}

class _YardEntryPhotosScreenState extends ConsumerState<YardEntryPhotosScreen> {
  YardEntryPhotoPlan? _plan;
  List<YardEntryPhotoDraft> _drafts = const [];
  bool _loading = true;
  bool _refreshFailed = false;
  bool _picking = false;
  Timer? _refreshTimer;

  @override
  void initState() {
    super.initState();
    Future.microtask(_refresh);
    _refreshTimer = scheduleYardProcessesAutoRefresh(() {
      if (mounted && !_loading) _refresh();
    });
  }

  @override
  void dispose() {
    _refreshTimer?.cancel();
    super.dispose();
  }

  bool get _allowed =>
      canOpenYardEntryPhotos(ref.read(bootstrapSessionProvider).asData?.value);

  bool get _offline => ref.read(networkStatusProvider) == NetworkStatus.offline;

  Future<void> _readLocal() async {
    final service = ref.read(yardEntryPhotoServiceProvider);
    final plan = await service.loadPlan(widget.processId);
    final drafts = await service.loadDrafts(widget.processId);
    if (!mounted) return;
    setState(() {
      _plan = plan;
      _drafts = drafts;
    });
  }

  /// Mostra o que está no aparelho, busca o que mudou e envia o que falta.
  Future<void> _refresh() async {
    try {
      await ref.read(bootstrapSessionProvider.future);
    } catch (_) {}
    if (!mounted) return;
    if (!_allowed) {
      setState(() => _loading = false);
      return;
    }
    setState(() => _loading = true);
    var failed = true;
    try {
      await _readLocal();
      if (!mounted) return;
      if (!_offline) {
        await ref
            .read(yardEntryPhotoServiceProvider)
            .refreshPlan(widget.processId);
        failed = false;
        if (!mounted) return;
        await _readLocal();
      }
    } catch (_) {
      // Fica o que o aparelho já tinha, com o aviso de desatualizado.
    }
    if (!mounted) return;
    setState(() {
      _loading = false;
      _refreshFailed = failed;
    });
    await _send();
  }

  Future<void> _send() async {
    if (!mounted || _offline) return;
    final tenantId = ref
        .read(bootstrapSessionProvider)
        .asData
        ?.value
        .activeTenant
        .tenantId;
    if (tenantId == null) return;
    try {
      await ref.read(yardEntryPhotoServiceProvider).uploadTenant(tenantId);
      if (mounted) await _readLocal();
    } catch (_) {
      // As fotos continuam guardadas; a sincronização tenta de novo.
    }
  }

  Future<void> _takePhoto(YardPhotoRequirement item) async {
    if (_picking) return;
    _picking = true;
    try {
      final source = await showEvidenceSourcePicker(context);
      if (source == null || !mounted) return;
      final picked = await ref.read(evidencePickerProvider).pickImage(source);
      if (picked == null || !mounted) return;
      await ref
          .read(yardEntryPhotoServiceProvider)
          .capture(
            processId: widget.processId,
            position: item.position,
            picked: picked,
          );
      if (mounted) await _readLocal();
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Não foi possível guardar a foto. Tente de novo.'),
        ),
      );
      return;
    } finally {
      _picking = false;
    }
    await _send();
  }

  Future<void> _retry(YardEntryPhotoDraft draft) async {
    await ref.read(yardEntryPhotoServiceProvider).retry(draft);
    if (mounted) await _readLocal();
    await _send();
  }

  void _leave() => context.go(yardProcessesLocation());

  Future<void> _finish(int missing) async {
    if (missing > 0) {
      final leave = await showDialog<bool>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: Text(
            missing == 1
                ? 'Falta 1 foto obrigatória. Sair mesmo assim?'
                : 'Faltam $missing fotos obrigatórias. Sair mesmo assim?',
          ),
          content: const Text(
            'As fotos já tiradas ficam guardadas. Você pode voltar e completar '
            'depois, em Fotos.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(false),
              child: const Text('Continuar aqui'),
            ),
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(true),
              child: const Text('Sair'),
            ),
          ],
        ),
      );
      if (leave != true || !mounted) return;
    }
    _leave();
  }

  @override
  Widget build(BuildContext context) {
    final session = ref.watch(bootstrapSessionProvider).asData?.value;
    final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;
    ref.listen(networkStatusProvider, (previous, next) {
      if (previous == NetworkStatus.offline && next == NetworkStatus.online) {
        _refresh();
      }
    });
    // A sincronização do app também envia: a tela mostra a situação nova.
    ref.listen(autoSyncCoordinatorProvider.select((state) => state.isRunning), (
      previous,
      next,
    ) {
      if (previous == true && !next) unawaited(_readLocal());
    });

    final plan = _plan;
    if (session != null && !canOpenYardEntryPhotos(session)) {
      return _frame(
        const PermissionBlockedState(
          title: 'Acesso não permitido',
          message:
              'O seu perfil não envia fotos da entrada. '
              'Fale com o responsável pelo pátio.',
        ),
      );
    }
    if (plan == null) {
      return _frame(
        _loading
            ? const SingleChildScrollView(
                padding: EdgeInsets.all(PsMedidas.margemTela),
                child: MobileSkeletonList(rows: 6),
              )
            : EmptyState(
                icon: offline ? Icons.cloud_off_outlined : Icons.error_outline,
                title: 'Não foi possível carregar',
                message:
                    'As posições das fotos ainda não estão neste aparelho. '
                    'Verifique a conexão e tente de novo.',
                action: TextButton(
                  onPressed: _refresh,
                  child: const Text('Tentar de novo'),
                ),
              ),
      );
    }
    if (plan.requirements.isEmpty) {
      return _frame(
        const EmptyState(
          icon: Icons.photo_camera_outlined,
          title: 'Este processo não exige fotos de entrada',
          message: 'Você já pode voltar para a lista do pátio.',
        ),
        bar: _bar(0),
      );
    }

    final progress = entryPhotoProgress(plan, _drafts);
    final filled = filledEntryPositions(plan, _drafts);
    final latest = {for (final draft in _drafts) draft.position: draft};
    return _frame(
      RefreshIndicator(
        onRefresh: _refresh,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
          children: [
            const _Notice(
              icon: Icons.info_outline,
              text:
                  'A custódia só é ativada quando as fotos obrigatórias '
                  'estiverem completas.',
            ),
            if (offline)
              const _Notice(
                icon: Icons.wifi_off_outlined,
                text:
                    'Sem conexão: as fotos ficam no aparelho e são enviadas '
                    'quando a conexão voltar.',
              ),
            if (_refreshFailed && !offline && !_loading)
              Padding(
                padding: const EdgeInsets.only(bottom: PsMedidas.espaco8),
                child: StaleDataBanner(
                  message:
                      '${_updatedLabel(plan)}. Não foi possível atualizar.',
                  onRefresh: _refresh,
                ),
              ),
            _Progress(progress: progress, updatedLabel: _updatedLabel(plan)),
            for (final item in plan.requirements)
              Padding(
                padding: const EdgeInsets.only(bottom: PsMedidas.espaco8),
                child: _PositionCard(
                  item: item,
                  draft: latest[item.position],
                  filled: filled.contains(item.position),
                  onTap: () => _takePhoto(item),
                  onRetry: _retry,
                ),
              ),
          ],
        ),
      ),
      bar: _bar(progress.total - progress.done),
    );
  }

  String _updatedLabel(YardEntryPhotoPlan plan) {
    final age = DateTime.now().difference(plan.fetchedAt);
    if (age.inMinutes < 1) return 'Atualizado agora';
    if (age.inHours < 1) return 'Atualizado há ${age.inMinutes} min';
    if (age.inDays < 1) return 'Atualizado há ${age.inHours} h';
    return 'Atualizado há ${age.inDays} dia(s)';
  }

  Widget _bar(int missing) {
    final reception = canOpenYardReception(
      ref.read(bootstrapSessionProvider).asData?.value,
    );
    final size = const Size.fromHeight(PsMedidas.botaoPrincipal);
    const key = Key('fotos-entrada-concluir');
    return MobileStickyBar(
      children: [
        Expanded(
          child: reception
              ? OutlinedButton(
                  key: key,
                  onPressed: () => _finish(missing),
                  style: OutlinedButton.styleFrom(minimumSize: size),
                  child: const Text('Concluir'),
                )
              : FilledButton(
                  key: key,
                  onPressed: () => _finish(missing),
                  style: FilledButton.styleFrom(minimumSize: size),
                  child: const Text('Concluir'),
                ),
        ),
        if (reception) ...[
          const SizedBox(width: PsMedidas.espaco8),
          Expanded(
            child: FilledButton(
              key: const Key('fotos-entrada-recepcao'),
              onPressed: () =>
                  context.go(yardReceptionLocation(widget.processId)),
              style: FilledButton.styleFrom(minimumSize: size),
              child: const Text('Dados da recepção'),
            ),
          ),
        ],
      ],
    );
  }

  Widget _frame(Widget body, {Widget? bar}) => ErpScaffold(
    key: const Key('fotos-entrada'),
    showAppBar: false,
    body: Column(
      children: [
        MobileScreenHeader(
          title: 'Fotos da entrada',
          subtitle: 'Vistoria de pátio',
          onBack: _leave,
        ),
        Expanded(child: body),
        ?bar,
      ],
    ),
  );
}

class _Notice extends StatelessWidget {
  const _Notice({required this.icon, required this.text});

  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) {
    final cores = context.psCores;
    final color = cores.textoSobreEstado(cores.informacao);
    return Container(
      margin: const EdgeInsets.only(bottom: PsMedidas.espaco8),
      padding: const EdgeInsets.all(PsMedidas.espaco12),
      decoration: BoxDecoration(
        color: cores.informacaoFundo,
        borderRadius: BorderRadius.circular(PsMedidas.cantoCampo),
      ),
      child: Row(
        children: [
          Icon(icon, size: 18, color: color),
          const SizedBox(width: PsMedidas.espaco8),
          Expanded(
            child: Text(
              text,
              style: TextStyle(fontSize: PsMedidas.letra13, color: color),
            ),
          ),
        ],
      ),
    );
  }
}

class _Progress extends StatelessWidget {
  const _Progress({required this.progress, required this.updatedLabel});

  final EntryPhotoProgress progress;
  final String updatedLabel;

  @override
  Widget build(BuildContext context) {
    final cores = context.psCores;
    final complete = progress.done == progress.total;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: PsMedidas.espaco8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Text(
                'Obrigatórias: ${progress.done} de ${progress.total}',
                style: TextStyle(
                  fontSize: PsMedidas.letra16,
                  fontWeight: FontWeight.w800,
                  color: cores.texto,
                ),
              ),
              Text(
                updatedLabel,
                style: TextStyle(
                  fontSize: PsMedidas.letra12,
                  color: cores.textoMudo,
                ),
              ),
            ],
          ),
          const SizedBox(height: PsMedidas.espaco8),
          ExcludeSemantics(
            child: LinearProgressIndicator(
              value: progress.total == 0 ? 1 : progress.done / progress.total,
              minHeight: 6,
              borderRadius: BorderRadius.circular(3),
              color: complete ? cores.sucesso : cores.acao,
              backgroundColor: cores.borda,
            ),
          ),
        ],
      ),
    );
  }
}

class _PositionCard extends StatelessWidget {
  const _PositionCard({
    required this.item,
    required this.draft,
    required this.filled,
    required this.onTap,
    required this.onRetry,
  });

  final YardPhotoRequirement item;

  /// A foto mais recente deste aparelho para a posição.
  final YardEntryPhotoDraft? draft;
  final bool filled;
  final VoidCallback onTap;
  final ValueChanged<YardEntryPhotoDraft> onRetry;

  @override
  Widget build(BuildContext context) {
    final cores = context.psCores;
    final photo = draft;
    final status =
        photo?.status ?? (filled ? YardEntryPhotoStatus.stored : null);
    final missing = item.required && !filled;
    final tone = switch (status) {
      null => PillTone.neutral,
      YardEntryPhotoStatus.stored => PillTone.done,
      YardEntryPhotoStatus.forbidden ||
      YardEntryPhotoStatus.rejected ||
      YardEntryPhotoStatus.conflict ||
      YardEntryPhotoStatus.fileMissing => PillTone.danger,
      _ => PillTone.purple,
    };
    final accent = missing || tone == PillTone.danger
        ? cores.erro
        : switch (status) {
            null => cores.borda,
            YardEntryPhotoStatus.stored => cores.sucesso,
            _ => cores.pendente,
          };
    final need = item.required
        ? 'Obrigatória'
        : item.recommended
        ? 'Recomendada'
        : 'Opcional';
    return Material(
      color: cores.superficie,
      clipBehavior: Clip.antiAlias,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(PsMedidas.cantoCartao),
        side: BorderSide(color: missing ? cores.erro : cores.borda),
      ),
      child: DecoratedBox(
        decoration: BoxDecoration(
          border: Border(left: BorderSide(color: accent, width: 4)),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Semantics(
              button: true,
              label:
                  '${item.label}, ${need.toLowerCase()}, '
                  '${status?.label.toLowerCase() ?? 'pendente'}',
              excludeSemantics: true,
              onTap: onTap,
              child: InkWell(
                key: Key('foto-posicao-${item.position}'),
                onTap: onTap,
                child: ConstrainedBox(
                  constraints: const BoxConstraints(
                    minHeight: PsMedidas.toqueMinimo,
                  ),
                  child: Padding(
                    padding: const EdgeInsets.all(PsMedidas.espaco12),
                    child: Row(
                      children: [
                        Container(
                          width: 40,
                          height: 40,
                          decoration: BoxDecoration(
                            color: cores.superficie2,
                            borderRadius: BorderRadius.circular(
                              PsMedidas.cantoCampo,
                            ),
                          ),
                          child: Icon(
                            status == YardEntryPhotoStatus.stored
                                ? Icons.check
                                : Icons.photo_camera_outlined,
                            size: 20,
                            color: accent == cores.borda ? cores.texto : accent,
                          ),
                        ),
                        const SizedBox(width: PsMedidas.espaco12),
                        Expanded(child: _texts(cores, need, status, tone)),
                        if (missing) ...[
                          const SizedBox(width: PsMedidas.espaco8),
                          Icon(Icons.error_outline, color: cores.erro),
                        ],
                      ],
                    ),
                  ),
                ),
              ),
            ),
            if (photo != null && photo.status.canRetryByHand)
              TextButton(
                onPressed: () => onRetry(photo),
                style: TextButton.styleFrom(
                  minimumSize: const Size.fromHeight(PsMedidas.toqueMinimo),
                ),
                child: const Text('Tentar de novo'),
              ),
          ],
        ),
      ),
    );
  }

  Widget _texts(
    PsCores cores,
    String need,
    YardEntryPhotoStatus? status,
    PillTone tone,
  ) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Text(
        item.label,
        style: TextStyle(
          fontSize: PsMedidas.letra14,
          fontWeight: FontWeight.w700,
          color: cores.texto,
        ),
      ),
      if (status == null && item.howTo.isNotEmpty)
        Text(
          item.howTo,
          style: TextStyle(fontSize: PsMedidas.letra12, color: cores.textoMudo),
        ),
      const SizedBox(height: PsMedidas.espaco8),
      Wrap(
        spacing: PsMedidas.espaco8,
        runSpacing: PsMedidas.espaco4,
        children: [
          MobilePill(
            label: need,
            tone: item.required && !filled ? PillTone.danger : PillTone.neutral,
          ),
          if (status != null) MobilePill(label: status.label, tone: tone),
        ],
      ),
    ],
  );
}
