import 'package:flutter/material.dart';

import '../../../shared/ui/campo_kit.dart';
import '../../../core/network/connectivity_repository.dart';
import '../../../core/sync/sync_models.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../domain/tow_intake_draft.dart';

/// Pré-entrada do guincheiro — fatia 03b (B-LEG-M10-03, R5).
///
/// UM layout só para a coleta do intake. Cores, tipografia, superfícies,
/// bordas e estados vêm de `Theme.of(context)`; nenhuma paleta concreta é
/// escolhida aqui. A validação usa `TowIntakeDraft.missingFields` (CA-R5-10).
class TowIntakeForm extends StatefulWidget {
  const TowIntakeForm({
    required this.workOrderCode,
    required this.draft,
    required this.onChanged,
    required this.onSubmit,
    required this.offline,
    required this.pendingSync,
    required this.busy,
    this.safeError,
    this.queueHeader,
    this.embedded = false,
    this.onReturnAfterAcceptance,
    super.key,
  });

  final String workOrderCode;
  final TowIntakeDraft draft;
  final ValueChanged<TowIntakeDraft> onChanged;
  final VoidCallback onSubmit;
  final bool offline;
  final bool pendingSync;
  final bool busy;
  final String? safeError;
  final Widget? queueHeader;
  final bool embedded;
  final VoidCallback? onReturnAfterAcceptance;

  @override
  State<TowIntakeForm> createState() => _TowIntakeFormState();
}

class _TowIntakeFormState extends State<TowIntakeForm> {
  late final TextEditingController _drvCtrl;
  late final TextEditingController _plateCtrl;
  late final TextEditingController _brandCtrl;
  late final TextEditingController _modelCtrl;
  late final TextEditingController _colorCtrl;
  late final TextEditingController _chassisCtrl;
  late final TextEditingController _renavamCtrl;
  late final TextEditingController _driverNameCtrl;
  late final TextEditingController _driverDocCtrl;
  late final TextEditingController _driverPhoneCtrl;
  late final TextEditingController _ownerNameCtrl;
  late final TextEditingController _ownerDocCtrl;
  late final TextEditingController _ownerPhoneCtrl;

  @override
  void initState() {
    super.initState();
    final d = widget.draft;
    _drvCtrl = TextEditingController(text: d.drvNumber);
    _plateCtrl = TextEditingController(text: d.vehicle.plate);
    _brandCtrl = TextEditingController(text: d.vehicle.brand);
    _modelCtrl = TextEditingController(text: d.vehicle.model);
    _colorCtrl = TextEditingController(text: d.vehicle.color);
    _chassisCtrl = TextEditingController(text: d.vehicle.chassis ?? '');
    _renavamCtrl = TextEditingController(text: d.vehicle.renavam ?? '');
    _driverNameCtrl = TextEditingController(text: d.driver.name);
    _driverDocCtrl = TextEditingController(text: d.driver.document ?? '');
    _driverPhoneCtrl = TextEditingController(text: d.driver.phone ?? '');
    _ownerNameCtrl = TextEditingController(text: d.owner.name);
    _ownerDocCtrl = TextEditingController(text: d.owner.document ?? '');
    _ownerPhoneCtrl = TextEditingController(text: d.owner.phone ?? '');
  }

  @override
  void dispose() {
    _drvCtrl.dispose();
    _plateCtrl.dispose();
    _brandCtrl.dispose();
    _modelCtrl.dispose();
    _colorCtrl.dispose();
    _chassisCtrl.dispose();
    _renavamCtrl.dispose();
    _driverNameCtrl.dispose();
    _driverDocCtrl.dispose();
    _driverPhoneCtrl.dispose();
    _ownerNameCtrl.dispose();
    _ownerDocCtrl.dispose();
    _ownerPhoneCtrl.dispose();
    super.dispose();
  }

  void _emit(TowIntakeDraft next) => widget.onChanged(next);

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme; // EM-M1003-B-R5:theme-tokens
    final textTheme = Theme.of(context).textTheme;
    final missing = widget.draft.missingFields;
    // Com envio pendente, o que está na fila não muda mais: não se edita.
    final closed = widget.onReturnAfterAcceptance != null;
    final locked = widget.busy || widget.pendingSync || closed;
    final canSubmit = !locked && missing.isEmpty;

    void emitVehicle({
      String? plate,
      String? brand,
      String? model,
      String? color,
      String? chassis,
      String? renavam,
    }) => _emit(
      widget.draft.copyWith(
        vehicle: widget.draft.vehicle.copyWith(
          plate: plate,
          brand: brand,
          model: model,
          color: color,
          chassis: chassis,
          renavam: renavam,
        ),
      ),
    );

    return ListView(
      shrinkWrap: widget.embedded,
      physics: widget.embedded ? const NeverScrollableScrollPhysics() : null,
      key: const ValueKey(
        'tow-intake-single-layout',
      ), // EM-M1003-B-R5:single-layout
      padding: const EdgeInsets.all(16),
      children: [
        widget.queueHeader ??
            Text(
              // O código já costuma vir como "OS-1234".
              widget.workOrderCode.startsWith('OS')
                  ? 'Pré-entrada · ${widget.workOrderCode}'
                  : 'Pré-entrada · OS ${widget.workOrderCode}',
              style: textTheme.titleMedium?.copyWith(
                fontWeight: FontWeight.w700,
                color: scheme.onSurface,
              ),
            ),
        const SizedBox(height: 4),
        if (closed)
          const MobileNoticeBanner(
            key: Key('tow-intake-retained-revision'),
            icon: Icons.info_outline,
            message:
                'A organização aceitou a pré-entrada e a OS foi '
                'concluída. A revisão abaixo ficou salva neste aparelho '
                'e não foi enviada.',
            tone: PillTone.warning,
          )
        else
          Text(
            'Dados do veículo rebocado e dos envolvidos. Fica salvo no aparelho '
            'e é enviado quando houver conexão.',
            style: textTheme.bodySmall?.copyWith(
              color: scheme.onSurfaceVariant,
            ),
          ),
        if (widget.offline && !closed) ...[
          const SizedBox(height: 12),
          const NetworkStatusBanner(
            key: ValueKey('tow-intake-offline'),
            status: NetworkStatus.offline,
            offlineMessage:
                'Sem conexão. O que você fizer fica salvo no aparelho e é '
                'enviado quando o sinal voltar.',
          ),
        ],
        if (widget.pendingSync) ...[
          const SizedBox(height: 12),
          const MobileNoticeBanner(
            key: Key('tow-intake-enqueued'),
            icon: Icons.cloud_upload_outlined,
            message:
                'Pré-entrada na fila. Ela será enviada em segundo plano. '
                'Os campos não podem ser alterados até lá.',
            tone: PillTone.warning,
          ),
        ],
        if (widget.safeError != null) ...[
          const SizedBox(height: 12),
          SyncStatusBanner(
            key: const Key('tow-intake-error'),
            status: SyncStatus.failed,
            message: widget.safeError!,
          ),
        ],
        if (!closed) ...[
          const SizedBox(height: 12),
          _RequiredHint(missing: missing),
        ],
        const SizedBox(height: 12),
        _SectionTitle(title: 'Veículo rebocado'),
        _IntakeTextField(
          readOnly: locked,
          controller: _plateCtrl,
          label: 'Placa',
          hint: 'ABC1D23',
          required: true,
          textCapitalization: TextCapitalization.characters,
          onChanged: (v) => emitVehicle(plate: v),
        ),
        _IntakeTextField(
          readOnly: locked,
          controller: _brandCtrl,
          label: 'Marca',
          required: true,
          onChanged: (v) => emitVehicle(brand: v),
        ),
        _IntakeTextField(
          readOnly: locked,
          controller: _modelCtrl,
          label: 'Modelo',
          required: true,
          onChanged: (v) => emitVehicle(model: v),
        ),
        _IntakeTextField(
          readOnly: locked,
          controller: _colorCtrl,
          label: 'Cor',
          required: true,
          onChanged: (v) => emitVehicle(color: v),
        ),
        _IntakeTextField(
          readOnly: locked,
          controller: _chassisCtrl,
          label: 'Chassi (opcional)',
          textCapitalization: TextCapitalization.characters,
          onChanged: (v) => emitVehicle(chassis: v),
        ),
        _IntakeTextField(
          readOnly: locked,
          controller: _renavamCtrl,
          label: 'Renavam (opcional)',
          keyboardType: TextInputType.number,
          onChanged: (v) => emitVehicle(renavam: v),
        ),
        const SizedBox(height: 12),
        _SectionTitle(title: 'Motorista'),
        _IntakeTextField(
          readOnly: locked,
          controller: _driverNameCtrl,
          label: 'Nome',
          required: true,
          onChanged: (v) => _emit(
            widget.draft.copyWith(
              driver: widget.draft.driver.copyWith(name: v),
            ),
          ),
        ),
        _IntakeTextField(
          readOnly: locked,
          controller: _driverDocCtrl,
          label: 'Documento (opcional)',
          onChanged: (v) => _emit(
            widget.draft.copyWith(
              driver: widget.draft.driver.copyWith(document: v),
            ),
          ),
        ),
        _IntakeTextField(
          readOnly: locked,
          controller: _driverPhoneCtrl,
          label: 'Telefone (opcional)',
          keyboardType: TextInputType.phone,
          onChanged: (v) => _emit(
            widget.draft.copyWith(
              driver: widget.draft.driver.copyWith(phone: v),
            ),
          ),
        ),
        const SizedBox(height: 12),
        _SectionTitle(title: 'Proprietário'),
        _IntakeTextField(
          readOnly: locked,
          controller: _ownerNameCtrl,
          label: 'Nome',
          required: true,
          onChanged: (v) => _emit(
            widget.draft.copyWith(owner: widget.draft.owner.copyWith(name: v)),
          ),
        ),
        _IntakeTextField(
          readOnly: locked,
          controller: _ownerDocCtrl,
          label: 'Documento (opcional)',
          onChanged: (v) => _emit(
            widget.draft.copyWith(
              owner: widget.draft.owner.copyWith(document: v),
            ),
          ),
        ),
        _IntakeTextField(
          readOnly: locked,
          controller: _ownerPhoneCtrl,
          label: 'Telefone (opcional)',
          keyboardType: TextInputType.phone,
          onChanged: (v) => _emit(
            widget.draft.copyWith(owner: widget.draft.owner.copyWith(phone: v)),
          ),
        ),
        const SizedBox(height: 12),
        _SectionTitle(title: 'Documento de recolha (DRV)'),
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: _IntakeTextField(
            readOnly: locked,
            controller: _drvCtrl,
            label: 'Número da DRV',
            required: true,
            textCapitalization: TextCapitalization.characters,
            onChanged: (v) => _emit(widget.draft.copyWith(drvNumber: v)),
          ),
        ),
        const SizedBox(height: 16),
        if (closed)
          FilledButton(
            style: FilledButton.styleFrom(
              minimumSize: const Size.fromHeight(48),
            ),
            onPressed: widget.onReturnAfterAcceptance,
            child: const Text('Voltar à OS'),
          )
        else
          SizedBox(
            width: double.infinity,
            child: FilledButton.icon(
              key: const Key('tow-intake-submit'),
              style: FilledButton.styleFrom(
                backgroundColor: scheme.primary,
                foregroundColor: scheme.onPrimary,
                minimumSize: const Size.fromHeight(48),
              ),
              onPressed: canSubmit ? widget.onSubmit : null,
              icon: widget.busy
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator.adaptive(strokeWidth: 2),
                    )
                  : const Icon(Icons.cloud_upload_outlined),
              label: Text(widget.busy ? 'Enviando…' : 'Enviar pré-entrada'),
            ),
          ),
        if (!closed && missing.isNotEmpty) ...[
          const SizedBox(height: 8),
          Text(
            'Faltam campos obrigatórios para enviar.',
            textAlign: TextAlign.center,
            style: textTheme.bodySmall?.copyWith(
              color: scheme.onSurfaceVariant,
            ),
          ),
        ],
        const SizedBox(height: 16),
      ],
    );
  }
}

class _SectionTitle extends StatelessWidget {
  const _SectionTitle({required this.title});

  final String title;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: 8, top: 8),
      child: Text(
        title,
        style: Theme.of(context).textTheme.titleSmall?.copyWith(
          color: scheme.onSurface,
          fontWeight: FontWeight.w700,
        ),
      ),
    );
  }
}

class _RequiredHint extends StatelessWidget {
  const _RequiredHint({required this.missing});

  final List<String> missing;

  @override
  Widget build(BuildContext context) {
    if (missing.isEmpty) return const SizedBox.shrink();
    return CampoCartaoTom(
      key: const Key('tow-intake-required'),
      tom: CampoTom.erro,
      builder: (_) => const Padding(
        padding: EdgeInsets.all(12),
        child: Row(
          children: [
            Icon(Icons.info_outline),
            SizedBox(width: 8),
            Expanded(
              child: Text(
                'Preencha os campos obrigatórios (marcados com *) para enviar a '
                'pré-entrada.',
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _IntakeTextField extends StatelessWidget {
  const _IntakeTextField({
    required this.controller,
    required this.label,
    required this.readOnly,
    this.hint,
    this.required = false,
    this.keyboardType,
    this.textCapitalization = TextCapitalization.words,
    this.onChanged,
  });

  final TextEditingController controller;
  final String label;
  final bool readOnly;
  final String? hint;
  final bool required;
  final TextInputType? keyboardType;
  final TextCapitalization textCapitalization;
  final ValueChanged<String>? onChanged;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final textTheme = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: TextFormField(
        controller: controller,
        readOnly: readOnly,
        keyboardType: keyboardType,
        textCapitalization: textCapitalization,
        onChanged: onChanged,
        autocorrect: false,
        style: textTheme.bodyLarge,
        decoration: InputDecoration(
          labelText: required ? '$label *' : label,
          hintText: hint,
          filled: true,
          fillColor: scheme.surfaceContainerHighest.withValues(alpha: 0.45),
          border: OutlineInputBorder(borderRadius: BorderRadius.circular(10)),
          enabledBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(10),
            borderSide: BorderSide(color: scheme.outlineVariant),
          ),
          focusedBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(10),
            borderSide: BorderSide(color: scheme.primary, width: 2),
          ),
        ),
      ),
    );
  }
}
