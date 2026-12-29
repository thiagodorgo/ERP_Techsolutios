import 'package:flutter/material.dart';

import '../../../core/sync/sync_models.dart';
import '../../../shared/theme/ps_cores.dart';
import '../data/entry_charge_repository.dart';
import '../domain/entry_charge_models.dart';
import '../../../shared/theme/ps_letra.dart';

Future<void> showEntryChargeSheet({
  required BuildContext context,
  required EntryChargeRepository repository,
  required Future<List<EntryChargeReplayOutcome>> Function() replay,
  required String tenantId,
  required String sessionUserId,
  required String processId,
  required String vehicleLabel,
  required bool offline,
  required bool canOverrideAmount,
}) => showModalBottomSheet<void>(
  context: context,
  isScrollControlled: true,
  useSafeArea: true,
  builder: (_) => EntryChargeSheet(
    repository: repository,
    replay: replay,
    tenantId: tenantId,
    sessionUserId: sessionUserId,
    processId: processId,
    vehicleLabel: vehicleLabel,
    offline: offline,
    canOverrideAmount: canOverrideAmount,
  ),
);

class EntryChargeSheet extends StatefulWidget {
  const EntryChargeSheet({
    required this.repository,
    required this.replay,
    required this.tenantId,
    required this.sessionUserId,
    required this.processId,
    required this.vehicleLabel,
    required this.offline,
    required this.canOverrideAmount,
    super.key,
  });

  final EntryChargeRepository repository;
  final Future<List<EntryChargeReplayOutcome>> Function() replay;
  final String tenantId;
  final String sessionUserId;
  final String processId;
  final String vehicleLabel;
  final bool offline;
  final bool canOverrideAmount;

  @override
  State<EntryChargeSheet> createState() => _EntryChargeSheetState();
}

class _EntryChargeSheetState extends State<EntryChargeSheet> {
  EntryChargeDraft? _draft;
  final Set<String> _selected = <String>{};
  final Map<String, TextEditingController> _controllers = {};
  bool _loading = true;
  bool _submitting = false;
  String? _error;
  String? _notice;
  SyncAction? _currentAttempt;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    for (final controller in _controllers.values) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final draft = await widget.repository.load(widget.processId);
      final attempts = await widget.repository.actionsForProcess(
        tenantId: widget.tenantId,
        sessionUserId: widget.sessionUserId,
        processId: widget.processId,
      );
      if (!mounted) return;
      setState(() {
        _draft = draft;
        _currentAttempt = attempts
            .where((action) => action.status != SyncStatus.synced)
            .lastOrNull;
        _loading = false;
      });
    } on EntryChargeApiException catch (error) {
      if (!mounted) return;
      if (error.statusCode == 403) {
        Navigator.of(context).pop();
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(error.safeMessage)));
        return;
      }
      setState(() {
        _loading = false;
        _error = error.safeMessage;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = 'Não foi possível carregar os itens. Tente novamente.';
      });
    }
  }

  TextEditingController _controllerFor(EntryChargeOption option) => _controllers
      .putIfAbsent(option.serviceCatalogId, () => TextEditingController());

  bool _acceptsInput(EntryChargeOption option) =>
      option.billingMode != EntryChargeBillingMode.amount ||
      widget.canOverrideAmount;

  List<EntryChargeDraftItem>? _selectedItems() {
    final draft = _draft;
    if (draft == null) return null;
    final result = <EntryChargeDraftItem>[];
    for (final option in draft.options) {
      if (!_selected.contains(option.serviceCatalogId)) continue;
      final value = _acceptsInput(option)
          ? _controllerFor(option).text.trim().replaceAll(',', '.')
          : null;
      if (value != null && !_decimal.hasMatch(value)) {
        setState(
          () =>
              _error = 'Informe quantidade ou valor com até 2 casas decimais.',
        );
        return null;
      }
      result.add(
        EntryChargeDraftItem(
          serviceCatalogId: option.serviceCatalogId,
          billingMode: option.billingMode,
          informedQuantity: option.billingMode == EntryChargeBillingMode.amount
              ? null
              : value,
          unitAmount: option.billingMode == EntryChargeBillingMode.amount
              ? value
              : null,
        ),
      );
    }
    return result;
  }

  Future<void> _confirm() async {
    if (_submitting) return;
    final items = _selectedItems();
    if (items == null || !canConfirmEntryComposition(items)) return;
    setState(() {
      _submitting = true;
      _error = null;
      _notice = null;
    });
    try {
      final action = await widget.repository.enqueueComposition(
        tenantId: widget.tenantId,
        sessionUserId: widget.sessionUserId,
        processId: widget.processId,
        items: items,
      );
      if (!mounted) return;
      setState(() {
        _currentAttempt = action;
        _notice = 'Aguardando envio';
      });
      if (widget.offline) return;
      final outcomes = await widget.replay();
      final outcome = outcomes
          .where(
            (value) => value.action.clientActionId == action.clientActionId,
          )
          .firstOrNull;
      if (!mounted || outcome == null) return;
      setState(() {
        _currentAttempt = outcome.action;
        _submitting = false;
        if (outcome.receipt != null &&
            outcome.action.status == SyncStatus.synced) {
          _draft = EntryChargeDraft(
            options: const <EntryChargeOption>[],
            receipt: outcome.receipt!,
          );
          _notice = null;
        } else {
          _notice = _statusLabel(outcome.action.status);
          _error = outcome.action.lastSafeError;
        }
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _error = 'Não foi possível salvar esta tentativa.';
      });
    } finally {
      if (mounted && _submitting) {
        setState(() => _submitting = false);
      }
    }
  }

  Future<void> _discard() async {
    final attempt = _currentAttempt;
    if (attempt == null) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Descartar tentativa?'),
        content: const Text(
          'O registro existente não será alterado. Esta tentativa local deixará de ser enviada.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Cancelar'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Descartar tentativa'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    await widget.repository.discardAttempt(attempt, widget.sessionUserId);
    if (!mounted) return;
    setState(() {
      _currentAttempt = null;
      _error = null;
      _notice = null;
    });
  }

  @override
  Widget build(BuildContext context) {
    final bottom = MediaQuery.viewInsetsOf(context).bottom;
    return Padding(
      padding: EdgeInsets.only(bottom: bottom),
      child: SizedBox(
        height: MediaQuery.sizeOf(context).height * .9,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _Header(vehicleLabel: widget.vehicleLabel),
            Expanded(child: _body()),
            if (_draft != null && !_draft!.receipt.registered) _footer(context),
          ],
        ),
      ),
    );
  }

  Widget _body() {
    if (_loading) return const Center(child: CircularProgressIndicator());
    final draft = _draft;
    if (draft == null) {
      return _MessageState(
        icon: widget.offline ? Icons.wifi_off_outlined : Icons.error_outline,
        message: _error ?? 'Não foi possível carregar os itens.',
        action: widget.offline ? null : _load,
      );
    }
    if (draft.receipt.registered) {
      return _ReceiptView(receipt: draft.receipt);
    }
    if (draft.options.isEmpty) {
      return const _MessageState(
        icon: Icons.inventory_2_outlined,
        message: 'Nenhum item de cobrança está disponível para esta entrada.',
      );
    }
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
      children: [
        if (widget.offline)
          const _InlineNotice(
            icon: Icons.wifi_off_outlined,
            text: 'Sem conexão. Os dados exibidos podem estar desatualizados.',
          ),
        if (_notice != null)
          _InlineNotice(icon: Icons.sync_outlined, text: _notice!),
        if (_error != null)
          _InlineNotice(icon: Icons.error_outline, text: _error!, error: true),
        for (final option in draft.options) _optionTile(option),
        const SizedBox(height: 8),
        Text(
          'O valor final é calculado pelo servidor.',
          style: TextStyle(
            fontSize: PsLetra.legenda,
            color: context.psCores.textoMudo,
          ),
        ),
        if (_currentAttempt?.status == SyncStatus.conflict) ...[
          const SizedBox(height: 12),
          OutlinedButton(
            onPressed: _load,
            child: const Text('Ver registro existente'),
          ),
          TextButton(
            onPressed: _discard,
            child: const Text('Descartar tentativa'),
          ),
        ],
      ],
    );
  }

  Widget _optionTile(EntryChargeOption option) {
    final selected = _selected.contains(option.serviceCatalogId);
    final quantity = option.billingMode != EntryChargeBillingMode.amount;
    return Card(
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            CheckboxListTile(
              contentPadding: EdgeInsets.zero,
              value: selected,
              onChanged: _currentAttempt == null
                  ? (value) => setState(() {
                      if (value == true) {
                        _selected.add(option.serviceCatalogId);
                      } else {
                        _selected.remove(option.serviceCatalogId);
                      }
                    })
                  : null,
              title: Text(option.name),
              subtitle: Text(
                '${option.billingMode.label}'
                '${option.freeAllowance == null ? '' : ' · franquia ${option.freeAllowance}'}'
                '${option.quantityCap == null ? '' : ' · teto ${option.quantityCap}'}',
              ),
            ),
            if (selected && _acceptsInput(option))
              TextField(
                controller: _controllerFor(option),
                enabled: _currentAttempt == null,
                keyboardType: const TextInputType.numberWithOptions(
                  decimal: true,
                ),
                decoration: InputDecoration(
                  labelText: quantity ? 'Quantidade' : 'Valor',
                  hintText: quantity ? '0,00' : 'R\$ 0,00',
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _footer(BuildContext context) {
    final canConfirm = _selected.isNotEmpty && _currentAttempt == null;
    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 44),
          child: FilledButton(
            onPressed: canConfirm && !_submitting ? _confirm : null,
            style: FilledButton.styleFrom(
              minimumSize: const Size.fromHeight(44),
            ),
            child: Text(_submitting ? 'Salvando…' : 'Confirmar itens'),
          ),
        ),
      ),
    );
  }

  String _statusLabel(SyncStatus status) => switch (status) {
    SyncStatus.pending => 'Aguardando envio',
    SyncStatus.syncing => 'Enviando…',
    SyncStatus.failed => 'Envio não concluído',
    SyncStatus.conflict => 'Conflito: revise esta tentativa',
    SyncStatus.synced => 'Registro enviado',
    SyncStatus.local => 'Salvo no aparelho',
  };

  static final _decimal = RegExp(r'^\d{1,10}([.,]\d{1,2})?$');
}

class _Header extends StatelessWidget {
  const _Header({required this.vehicleLabel});

  final String vehicleLabel;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(16, 14, 8, 8),
    child: Row(
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Itens de cobrança',
                style: Theme.of(context).textTheme.titleLarge,
              ),
              Text(vehicleLabel, style: Theme.of(context).textTheme.bodySmall),
            ],
          ),
        ),
        IconButton(
          tooltip: 'Fechar',
          onPressed: () => Navigator.pop(context),
          icon: const Icon(Icons.close),
        ),
      ],
    ),
  );
}

class _ReceiptView extends StatelessWidget {
  const _ReceiptView({required this.receipt});

  final EntryChargeReceipt receipt;

  @override
  Widget build(BuildContext context) {
    final createdAt = receipt.createdAt?.toLocal();
    final date = createdAt == null
        ? 'Data não informada'
        : '${createdAt.day.toString().padLeft(2, '0')}/'
              '${createdAt.month.toString().padLeft(2, '0')}/'
              '${createdAt.year} '
              '${createdAt.hour.toString().padLeft(2, '0')}:'
              '${createdAt.minute.toString().padLeft(2, '0')}';
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              Icons.receipt_long_outlined,
              size: 48,
              color: context.psCores.sucesso,
            ),
            const SizedBox(height: 12),
            Text(
              'Registro existente',
              style: Theme.of(context).textTheme.titleLarge,
            ),
            const SizedBox(height: 8),
            Text(
              '${receipt.itemCount} item(ns) · $date',
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 8),
            const Text('Somente leitura', textAlign: TextAlign.center),
          ],
        ),
      ),
    );
  }
}

class _MessageState extends StatelessWidget {
  const _MessageState({required this.icon, required this.message, this.action});

  final IconData icon;
  final String message;
  final VoidCallback? action;

  @override
  Widget build(BuildContext context) => Center(
    child: Padding(
      padding: const EdgeInsets.all(24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 44),
          const SizedBox(height: 12),
          Text(message, textAlign: TextAlign.center),
          if (action != null) ...[
            const SizedBox(height: 12),
            TextButton(onPressed: action, child: const Text('Tentar de novo')),
          ],
        ],
      ),
    ),
  );
}

class _InlineNotice extends StatelessWidget {
  const _InlineNotice({
    required this.icon,
    required this.text,
    this.error = false,
  });

  final IconData icon;
  final String text;
  final bool error;

  @override
  Widget build(BuildContext context) => Container(
    margin: const EdgeInsets.only(bottom: 10),
    padding: const EdgeInsets.all(12),
    decoration: BoxDecoration(
      color: error
          ? context.psCores.erroFundo
          : context.psCores.informacaoFundo,
      borderRadius: BorderRadius.circular(10),
    ),
    child: Row(
      children: [
        Icon(
          icon,
          size: 18,
          color: context.psCores.textoSobreEstado(
            error ? context.psCores.erro : context.psCores.informacao,
          ),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            text,
            style: TextStyle(
              color: context.psCores.textoSobreEstado(
                error ? context.psCores.erro : context.psCores.informacao,
              ),
            ),
          ),
        ),
      ],
    ),
  );
}
