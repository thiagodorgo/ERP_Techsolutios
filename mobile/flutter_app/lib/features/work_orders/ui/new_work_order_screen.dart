import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/network/connectivity_repository.dart';
import '../../../core/permissions/permission_resolver.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../data/work_order_repository.dart';
import '../data/work_order_yard_options.dart';
import '../domain/work_order_models.dart';
import 'work_order_vehicle_fields.dart';

class NewWorkOrderScreen extends ConsumerStatefulWidget {
  const NewWorkOrderScreen({super.key});

  @override
  ConsumerState<NewWorkOrderScreen> createState() => _NewWorkOrderScreenState();
}

class _NewWorkOrderScreenState extends ConsumerState<NewWorkOrderScreen> {
  final _formKey = GlobalKey<FormState>();
  final _titleCtrl = TextEditingController();
  final _customerCtrl = TextEditingController();
  final _addressCtrl = TextEditingController();
  WorkOrderPriority _priority = WorkOrderPriority.normal;
  DateTime? _scheduledAt;
  String? _yardId;
  bool? _isVehicle;
  final _plateCtrl = TextEditingController();
  bool _saving = false;

  @override
  void dispose() {
    _plateCtrl.dispose();
    _titleCtrl.dispose();
    _customerCtrl.dispose();
    _addressCtrl.dispose();
    super.dispose();
  }

  bool _allowPop = false;

  Future<void> _leave() async {
    if (_saving) return;
    final dirty =
        _titleCtrl.text.isNotEmpty ||
        _customerCtrl.text.isNotEmpty ||
        _addressCtrl.text.isNotEmpty ||
        _plateCtrl.text.isNotEmpty ||
        _yardId != null ||
        _scheduledAt != null ||
        _isVehicle != null ||
        _priority != WorkOrderPriority.normal;
    if (dirty) {
      final discard = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text('Descartar o que foi escrito?'),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('Continuar escrevendo'),
            ),
            TextButton(
              onPressed: () => Navigator.pop(context, true),
              child: const Text('Descartar'),
            ),
          ],
        ),
      );
      if (discard != true || !mounted) return;
    }
    if (!mounted) return;
    setState(() => _allowPop = true);
    await WidgetsBinding.instance.endOfFrame;
    if (!mounted) return;
    if (context.canPop()) {
      context.pop();
    } else {
      context.go('/work-orders');
    }
  }

  Widget _formScaffold(Widget body) => PopScope(
    canPop: _allowPop,
    onPopInvokedWithResult: (didPop, result) {
      if (!didPop) _leave();
    },
    child: ErpScaffold(
      showAppBar: false,
      body: Column(
        children: [
          MobileScreenHeader(title: 'Nova OS', onBack: _leave),
          Expanded(child: body),
        ],
      ),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final session = ref
        .watch(bootstrapSessionProvider)
        .maybeWhen(data: (v) => v, orElse: () => null);

    final canCreate = session == null
        ? false
        : const PermissionResolver().has(
            session.permissions,
            'work_orders:create',
          );

    if (!canCreate) {
      return ErpScaffold(
        title: 'Nova OS',
        body: const PermissionBlockedState(
          title: 'Ação não permitida',
          message:
              'Seu perfil não tem permissão para criar ordens de serviço. Fale com o administrador da sua organização.',
        ),
      );
    }

    // Com vários pátios e sem escolha o botão fica ligado: o toque mostra o que falta no campo. Sem lista nenhuma a OS
    // é guardada assim mesmo: o trabalho de campo não se perde, e o servidor só a cria com pátio.
    final yards = watchWorkOrderYards(ref);
    final withoutList = yards.source == WorkOrderYardsSource.unavailable;
    final canSubmit =
        !_saving && (withoutList || (yards.hasAnswer && !yards.hasNoYard));

    return _formScaffold(
      Form(
        key: _formKey,
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(12),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      WorkOrderYardField(
                        chosenId: _yardId,
                        onChosen: (id) => setState(() => _yardId = id),
                        enabled: !_saving,
                        unavailableMessage:
                            'Os seus pátios ainda não estão neste aparelho. O pátio será pedido no envio.',
                      ),
                      const SizedBox(height: 12),
                      TextFormField(
                        controller: _titleCtrl,
                        decoration: const InputDecoration(
                          labelText: 'Título *',
                          hintText: 'Ex: Reboque de veículo leve',
                        ),
                        validator: (v) => (v == null || v.trim().isEmpty)
                            ? 'Campo obrigatório'
                            : null,
                      ),
                      const SizedBox(height: 12),
                      TextFormField(
                        controller: _customerCtrl,
                        decoration: const InputDecoration(
                          labelText: 'Cliente *',
                          hintText: 'Nome do cliente ou empresa',
                        ),
                        validator: (v) => (v == null || v.trim().isEmpty)
                            ? 'Campo obrigatório'
                            : null,
                      ),
                      const SizedBox(height: 12),
                      TextFormField(
                        controller: _addressCtrl,
                        decoration: const InputDecoration(
                          labelText: 'Endereço de atendimento *',
                          hintText: 'Rua, número, cidade',
                        ),
                        validator: (v) => (v == null || v.trim().isEmpty)
                            ? 'Campo obrigatório'
                            : null,
                      ),
                      const SizedBox(height: 12),
                      WorkOrderVehicleFields(
                        isVehicle: _isVehicle,
                        onAnswer: (value) => setState(() => _isVehicle = value),
                        plateController: _plateCtrl,
                        enabled: !_saving,
                      ),
                      const SizedBox(height: 12),
                      DropdownButtonFormField<WorkOrderPriority>(
                        initialValue: _priority,
                        decoration: const InputDecoration(
                          labelText: 'Prioridade *',
                        ),
                        items: [
                          for (final p in WorkOrderPriority.values)
                            DropdownMenuItem(value: p, child: Text(p.label)),
                        ],
                        onChanged: (p) {
                          if (p != null) setState(() => _priority = p);
                        },
                      ),
                      const SizedBox(height: 12),
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        leading: const Icon(Icons.calendar_today_outlined),
                        title: Text(
                          _scheduledAt == null
                              ? 'Data agendada (opcional)'
                              : _fmtDate(_scheduledAt!),
                        ),
                        trailing: _scheduledAt != null
                            ? IconButton(
                                icon: const Icon(Icons.clear),
                                tooltip: 'Remover data',
                                onPressed: () =>
                                    setState(() => _scheduledAt = null),
                              )
                            : null,
                        onTap: _pickDate,
                      ),
                    ],
                  ),
                ),
              ),
              if (ref.watch(networkStatusProvider) == NetworkStatus.offline)
                const Text('Sem internet · fica guardada no aparelho'),
              const SizedBox(height: 16),
              FilledButton.icon(
                onPressed: canSubmit ? () => _submit(yards) : null,
                icon: _saving
                    ? const SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(Icons.add),
                label: const Text('Criar ordem de serviço'),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _pickDate() async {
    final picked = await showDatePicker(
      context: context,
      initialDate: DateTime.now(),
      firstDate: DateTime.now(),
      lastDate: DateTime.now().add(const Duration(days: 365)),
    );
    if (picked != null) {
      setState(() => _scheduledAt = picked);
    }
  }

  Future<void> _submit(WorkOrderYardsState yards) async {
    final yard = yards.effectiveYard(_yardId);
    if (!_formKey.currentState!.validate()) return;

    setState(() => _saving = true);
    try {
      final repo = ref.read(workOrderRepositoryProvider);
      final result = await repo.createWorkOrder(
        title: _titleCtrl.text.trim(),
        customerName: _customerCtrl.text.trim(),
        serviceAddress: _addressCtrl.text.trim(),
        priority: _priority,
        yard: yard,
        scheduledAt: _scheduledAt,
        isVehicle: _isVehicle,
        plate: _isVehicle == true ? _plateCtrl.text.trim().toUpperCase() : null,
      );
      if (mounted) {
        context.go('/work-orders/${result.workOrder.localId}');
      }
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Não foi possível guardar a OS neste aparelho. Tente de novo.',
            ),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }
}

String _fmtDate(DateTime dt) =>
    '${dt.day.toString().padLeft(2, '0')}/'
    '${dt.month.toString().padLeft(2, '0')}/'
    '${dt.year}';

/// Os pátios que a tela usa agora. Enquanto uma leitura nova não responde, vale "carregando": nunca a lista de antes.
WorkOrderYardsState watchWorkOrderYards(WidgetRef ref) {
  final async = ref.watch(workOrderYardsProvider);
  if (async.isLoading) return WorkOrderYardsState.loading;
  return async.asData?.value ??
      const WorkOrderYardsState(WorkOrderYardsSource.unavailable);
}

/// B-REQUISITOS-OS-PATIO-APP — o campo "Pátio responsável", igual na Nova OS e no "Escolher o pátio" do conflito.
class WorkOrderYardField extends ConsumerWidget {
  const WorkOrderYardField({
    required this.chosenId,
    required this.onChosen,
    required this.unavailableMessage,
    this.enabled = true,
    super.key,
  });

  /// O que a pessoa escolheu. Com um pátio só, ele vale sem escolha ([WorkOrderYardsState.effectiveYard]).
  final String? chosenId;
  final ValueChanged<String?> onChosen;

  /// O que dizer quando não há lista nenhuma: a Nova OS deixa guardar assim mesmo; o conflito, não.
  final String unavailableMessage;
  final bool enabled;

  static const _label = 'Pátio responsável *';

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = watchWorkOrderYards(ref);
    final warning = _savedWarning(state);
    void retry() => ref.invalidate(workOrderYardsProvider);
    Widget notice(String key, String message) => Column(
      key: Key(key),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        MobileNoticeBanner(
          icon: Icons.warning_amber_outlined,
          tone: PillTone.warning,
          message: message,
        ),
        TextButton.icon(
          onPressed: retry,
          style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
          icon: const Icon(Icons.refresh, size: 18),
          label: const Text('Tentar de novo'),
        ),
      ],
    );

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (warning != null) ...[
          StaleDataBanner(
            key: const Key('work-order-yard-saved'),
            message: warning,
            onRefresh: state.source == WorkOrderYardsSource.savedOffline
                ? null
                : retry,
          ),
          const SizedBox(height: 12),
        ],
        switch (state) {
          WorkOrderYardsState(source: WorkOrderYardsSource.loading) =>
            const InputDecorator(
              key: Key('work-order-yard-loading'),
              decoration: InputDecoration(labelText: _label),
              child: Text('Carregando os pátios…'),
            ),
          WorkOrderYardsState(source: WorkOrderYardsSource.forbidden) =>
            const MobileNoticeBanner(
              key: Key('work-order-yard-forbidden'),
              icon: Icons.lock_outline,
              tone: PillTone.danger,
              message:
                  'Seu perfil não pode criar OS. Fale com o administrador da sua organização.',
            ),
          WorkOrderYardsState(source: WorkOrderYardsSource.unavailable) =>
            notice('work-order-yard-unavailable', unavailableMessage),
          WorkOrderYardsState(hasNoYard: true) => notice(
            'work-order-yard-none',
            'Você ainda não tem pátio liberado. Peça ao administrador.',
          ),
          WorkOrderYardsState(yards: [final only]) => InputDecorator(
            key: const Key('work-order-yard-single'),
            decoration: const InputDecoration(
              labelText: _label,
              suffixIcon: Icon(Icons.lock_outline, size: 18),
            ),
            child: Text(only.name),
          ),
          WorkOrderYardsState(:final yards) => DropdownButtonFormField<String>(
            // O campo renasce quando a lista muda: a escolha que saiu da lista não fica no campo.
            key: ValueKey('work-order-yard-${Object.hashAll(yards)}'),
            initialValue: state.effectiveYard(chosenId)?.id,
            isExpanded: true,
            menuMaxHeight: 420,
            decoration: const InputDecoration(labelText: _label),
            hint: const Text('Escolha o pátio'),
            items: [
              for (final yard in yards)
                DropdownMenuItem(
                  value: yard.id,
                  child: Text(yard.name, overflow: TextOverflow.ellipsis),
                ),
            ],
            validator: (id) => id == null ? 'Escolha o pátio' : null,
            onChanged: enabled ? onChosen : null,
          ),
        },
      ],
    );
  }

  static String? _savedWarning(WorkOrderYardsState state) {
    final fetchedAt = state.fetchedAt?.toLocal();
    if (fetchedAt == null) return null;
    String two(int n) => n.toString().padLeft(2, '0');
    final when =
        '${two(fetchedAt.day)}/${two(fetchedAt.month)} às ${two(fetchedAt.hour)}:${two(fetchedAt.minute)}';
    return switch (state.source) {
      WorkOrderYardsSource.savedOffline =>
        'Sem internet. Pátios guardados neste aparelho em $when.',
      WorkOrderYardsSource.savedAfterFailure =>
        'Não foi possível atualizar. Pátios guardados neste aparelho em $when.',
      _ => null,
    };
  }
}
