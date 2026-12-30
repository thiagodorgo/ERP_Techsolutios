import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../shared/ui/erp_scaffold.dart';
import '../../../core/bootstrap/bootstrap_session.dart';
import '../../../core/evidence/evidence_picker.dart';
import '../data/expense_repository.dart';
import '../data/expense_local_store.dart';
import '../../work_orders/data/registry_options_remote_api.dart';
import '../../work_orders/domain/registry_options.dart';

class NewExpenseItemScreen extends ConsumerWidget {
  const NewExpenseItemScreen({required this.reportId, super.key});

  final String reportId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final repository = ref.watch(expenseRepositoryProvider);
    return _ExpenseItemForm(
      key: ValueKey(repository.damageDraftScope(reportId)),
      reportId: reportId,
      repository: repository,
    );
  }
}

class _ExpenseItemForm extends StatefulWidget {
  const _ExpenseItemForm({
    required this.reportId,
    required this.repository,
    super.key,
  });

  final String reportId;
  final LocalExpenseRepository repository;

  @override
  State<_ExpenseItemForm> createState() => _ExpenseItemFormState();
}

class _ExpenseItemFormState extends State<_ExpenseItemForm> {
  // B-GUI-01a (PH-08): os campos abrem vazios, sem valor de exemplo.
  final _amountController = TextEditingController();
  final _cityController = TextEditingController();
  final _vendorController = TextEditingController();
  final _fuelLitersController = TextEditingController();
  final _odometerController = TextEditingController();
  final _damageDescriptionController = TextEditingController();
  final _maintenanceDescriptionController = TextEditingController();
  final _notesController = TextEditingController();
  EvidencePickerResult? _maintenanceReceipt;

  bool get _isMaintenance => _categoryId == 'maintenance';
  bool get _hasVehicleField =>
      _categoryId == 'fuel' || _categoryId == 'damage' || _isMaintenance;
  String? _vehicleId;
  final _damageEvidence = <DamageEvidenceSlot, EvidencePickerResult>{};
  bool _restoring = true;
  bool _restoreFailed = false;
  bool _picking = false;
  bool _saving = false;
  String _categoryId = 'fuel';

  @override
  void initState() {
    super.initState();
    _restoreEvidence();
  }

  Future<void> _restoreEvidence() async {
    try {
      final evidence = await widget.repository.loadDamageEvidence(
        widget.reportId,
      );
      final receipt = await widget.repository.loadMaintenanceReceipt(
        widget.reportId,
      );
      if (!mounted) return;
      setState(() {
        _damageEvidence.addAll(evidence);
        _maintenanceReceipt = receipt;
        if (evidence.isNotEmpty) {
          _categoryId = 'damage';
        } else if (receipt != null) {
          _categoryId = 'maintenance';
        }
        _restoreFailed = false;
      });
    } catch (_) {
      if (mounted) setState(() => _restoreFailed = true);
    } finally {
      if (mounted) setState(() => _restoring = false);
    }
  }

  @override
  void dispose() {
    _amountController.dispose();
    _cityController.dispose();
    _vendorController.dispose();
    _fuelLitersController.dispose();
    _odometerController.dispose();
    _damageDescriptionController.dispose();
    _maintenanceDescriptionController.dispose();
    _notesController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return ErpScaffold(
      title: 'Novo item',
      body: Consumer(
        builder: (context, ref, child) {
          final repository = widget.repository;
          final busy = _restoring || _picking || _saving || _restoreFailed;
          final categories = _expenseCategories(repository.categories);
          final save = FilledButton(
            onPressed: busy
                ? null
                : () async {
                    // B-GUI-01a: sem o valor de exemplo, o campo vazio não
                    // vira um gasto de R$ 0,00; zero, negativo e valor não
                    // finito ("NaN", "Infinity") também são recusados.
                    final amountText = _amountController.text.trim().replaceAll(
                      ',',
                      '.',
                    );
                    final amount = double.tryParse(amountText);
                    if (amount == null || !amount.isFinite || amount <= 0) {
                      ScaffoldMessenger.of(context).showSnackBar(
                        const SnackBar(
                          content: Text('Informe o valor do gasto.'),
                        ),
                      );
                      return;
                    }
                    // Confira o texto antes que o double possa perder dígitos.
                    if (RegExp(r'\.\d{2}\d*[1-9]\d*$').hasMatch(amountText)) {
                      ScaffoldMessenger.of(context).showSnackBar(
                        const SnackBar(
                          content: Text(
                            'Informe um valor em centavos inteiros.',
                          ),
                        ),
                      );
                      return;
                    }
                    if (_categoryId == 'damage' &&
                        _damageEvidence.length !=
                            DamageEvidenceSlot.values.length) {
                      ScaffoldMessenger.of(context).showSnackBar(
                        const SnackBar(
                          content: Text(
                            'Adicione a foto do dano e o comprovante.',
                          ),
                        ),
                      );
                      return;
                    }
                    final fleetError = _fleetFieldsError();
                    if (fleetError != null) {
                      ScaffoldMessenger.of(
                        context,
                      ).showSnackBar(SnackBar(content: Text(fleetError)));
                      return;
                    }
                    setState(() => _saving = true);
                    try {
                      await repository.addItem(
                        reportId: widget.reportId,
                        categoryId: _categoryId,
                        amount: amount,
                        city: _cityController.text,
                        vendorName: _vendorController.text,
                        vehicleId: _hasVehicleField ? _vehicleId : null,
                        fuelLiters: _categoryId == 'fuel'
                            ? _fuelLitersController.text.trim().replaceAll(
                                ',',
                                '.',
                              )
                            : null,
                        odometerKm: _categoryId == 'fuel' || _isMaintenance
                            ? _odometerController.text
                            : null,
                        damageDescription: _categoryId == 'damage'
                            ? _damageDescriptionController.text
                            : null,
                        maintenanceDescription: _isMaintenance
                            ? _maintenanceDescriptionController.text
                            : null,
                        notes: _isMaintenance ? _notesController.text : null,
                        maintenanceReceipt: _isMaintenance
                            ? _maintenanceReceipt
                            : null,
                        damageEvidence: _categoryId == 'damage'
                            ? Map.of(_damageEvidence)
                            : const {},
                      );
                      if (context.mounted) {
                        context.go('/expenses/${widget.reportId}');
                      }
                    } on ExpenseAmountException catch (error) {
                      if (context.mounted) {
                        ScaffoldMessenger.of(
                          context,
                        ).showSnackBar(SnackBar(content: Text(error.message)));
                      }
                    } catch (_) {
                      if (context.mounted) {
                        ScaffoldMessenger.of(context).showSnackBar(
                          const SnackBar(
                            content: Text(
                              'Não foi possível salvar o gasto. Tente de novo.',
                            ),
                          ),
                        );
                      }
                    } finally {
                      if (mounted) setState(() => _saving = false);
                    }
                  },
            child: const Text('Salvar gasto'),
          );
          return Column(
            children: [
              Expanded(
                child: ListView(
                  padding: const EdgeInsets.all(16),
                  children: [
                    if (_restoreFailed)
                      TextButton(
                        onPressed: _restoring
                            ? null
                            : () {
                                setState(() => _restoring = true);
                                _restoreEvidence();
                              },
                        child: const Text('Tentar recuperar as evidências'),
                      ),
                    DropdownButtonFormField<String>(
                      key: ValueKey(_categoryId),
                      initialValue: _categoryId,
                      decoration: const InputDecoration(labelText: 'Categoria'),
                      items: [
                        for (final category in categories)
                          DropdownMenuItem(
                            value: category.$1,
                            child: Text(category.$2),
                          ),
                      ],
                      onChanged: busy
                          ? null
                          : (value) {
                              if (value != null) {
                                setState(() => _categoryId = value);
                              }
                            },
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: _amountController,
                      decoration: const InputDecoration(labelText: 'Valor'),
                      keyboardType: const TextInputType.numberWithOptions(
                        decimal: true,
                      ),
                    ),
                    if (_hasVehicleField) ...[
                      const SizedBox(height: 12),
                      _VehicleField(
                        value: _vehicleId,
                        onChanged: (value) =>
                            setState(() => _vehicleId = value),
                      ),
                    ],
                    if (_categoryId == 'fuel') ...[
                      const SizedBox(height: 12),
                      TextFormField(
                        controller: _fuelLitersController,
                        decoration: const InputDecoration(labelText: 'Litros'),
                        keyboardType: TextInputType.number,
                      ),
                    ],
                    if (_categoryId == 'fuel' || _isMaintenance) ...[
                      const SizedBox(height: 12),
                      TextFormField(
                        controller: _odometerController,
                        decoration: const InputDecoration(
                          labelText: 'Odômetro (km)',
                        ),
                        keyboardType: TextInputType.number,
                      ),
                    ],
                    if (_isMaintenance) ...[
                      const SizedBox(height: 12),
                      TextFormField(
                        controller: _maintenanceDescriptionController,
                        decoration: const InputDecoration(
                          labelText: 'O que foi feito?',
                          hintText: 'Ex.: conserto de pneu',
                        ),
                        maxLength: 1000,
                        maxLines: 2,
                      ),
                      const SizedBox(height: 12),
                      TextFormField(
                        controller: _notesController,
                        decoration: const InputDecoration(
                          labelText: 'Observação',
                        ),
                        maxLength: 500,
                        maxLines: 2,
                      ),
                      const SizedBox(height: 12),
                      OutlinedButton.icon(
                        style: OutlinedButton.styleFrom(
                          minimumSize: const Size(0, 48),
                        ),
                        onPressed: busy
                            ? null
                            : () => _pickEvidence(
                                ref,
                                DamageEvidenceSlot.receipt,
                                maintenance: true,
                              ),
                        icon: const Icon(Icons.receipt_long_outlined),
                        label: Text(
                          _maintenanceReceipt == null
                              ? 'Adicionar comprovante'
                              : 'Comprovante adicionado',
                        ),
                      ),
                    ],
                    if (_categoryId == 'damage') ...[
                      const SizedBox(height: 12),
                      TextFormField(
                        controller: _damageDescriptionController,
                        decoration: const InputDecoration(
                          labelText: 'Descrição do dano',
                        ),
                        maxLines: 3,
                      ),
                      const SizedBox(height: 12),
                      OutlinedButton.icon(
                        onPressed: busy
                            ? null
                            : () =>
                                  _pickEvidence(ref, DamageEvidenceSlot.photo),
                        icon: const Icon(Icons.photo_camera_outlined),
                        label: Text(
                          _damageEvidence[DamageEvidenceSlot.photo] == null
                              ? 'Adicionar foto'
                              : 'Foto adicionada',
                        ),
                      ),
                      const SizedBox(height: 8),
                      OutlinedButton.icon(
                        onPressed: busy
                            ? null
                            : () => _pickEvidence(
                                ref,
                                DamageEvidenceSlot.receipt,
                              ),
                        icon: const Icon(Icons.receipt_long_outlined),
                        label: Text(
                          _damageEvidence[DamageEvidenceSlot.receipt] == null
                              ? 'Adicionar comprovante'
                              : 'Comprovante adicionado',
                        ),
                      ),
                    ],
                    const SizedBox(height: 12),
                    TextField(
                      controller: _cityController,
                      decoration: const InputDecoration(labelText: 'Cidade'),
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: _vendorController,
                      decoration: InputDecoration(
                        labelText: _isMaintenance
                            ? 'Oficina (opcional)'
                            : 'Fornecedor',
                      ),
                    ),
                    const SizedBox(height: 20),
                    if (!_isMaintenance) save,
                  ],
                ),
              ),
              if (_isMaintenance)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
                  child: SizedBox(width: double.infinity, child: save),
                ),
            ],
          );
        },
      ),
    );
  }

  /// Com viatura escolhida, o gasto vai para a Frota: combustível pede litros
  /// (decimal) e odômetro (km inteiro); dano pede a descrição. Sem viatura, o
  /// gasto fica só no RDV.
  String? _fleetFieldsError() {
    if (_categoryId == 'damage' &&
        _damageDescriptionController.text.trim().isEmpty) {
      return 'Descreva o dano.';
    }
    if (_isMaintenance) {
      if (_maintenanceDescriptionController.text.trim().isEmpty) {
        return 'Informe o que foi feito na manutenção.';
      }
      if (_maintenanceReceipt == null) return 'Adicione o comprovante.';
      final km = _odometerController.text.trim();
      if (km.isNotEmpty &&
          (!RegExp(r'^\d+$').hasMatch(km) ||
              (int.tryParse(km) ?? 2147483648) > 2147483647)) {
        return 'Informe o odômetro em km, sem casas decimais.';
      }
      return null;
    }
    if (_categoryId != 'fuel' || _vehicleId == null) return null;
    final liters = _fuelLitersController.text.trim().replaceAll(',', '.');
    if (!RegExp(r'^\d+(\.\d{1,6})?$').hasMatch(liters) ||
        (double.tryParse(liters) ?? 0) <= 0) {
      return 'Informe os litros abastecidos.';
    }
    if (!RegExp(r'^\d+$').hasMatch(_odometerController.text.trim())) {
      return 'Informe o odômetro em km, sem casas decimais.';
    }
    return null;
  }

  Future<void> _pickEvidence(
    WidgetRef ref,
    DamageEvidenceSlot slot, {
    bool maintenance = false,
  }) async {
    final picker = ref.read(evidencePickerProvider);
    final repository = widget.repository;
    final reportId = widget.reportId;
    setState(() => _picking = true);
    try {
      final source = await showEvidenceSourcePicker(context);
      if (source == null || !mounted) return;
      final picked = await picker.pickImage(source);
      if (picked == null) return;
      if (maintenance) {
        await repository.saveMaintenanceReceipt(reportId, picked);
        if (mounted) setState(() => _maintenanceReceipt = picked);
      } else {
        await repository.saveDamageEvidence(reportId, slot, picked);
        if (mounted) setState(() => _damageEvidence[slot] = picked);
      }
    } on EvidenceTooLargeException {
      if (mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(const SnackBar(content: Text(kEvidenceTooLargeMessage)));
      }
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Não foi possível guardar a evidência. Tente de novo.',
            ),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _picking = false);
    }
  }
}

List<(String, String)> _expenseCategories(
  List<ExpenseCategorySnapshot> serverCategories,
) {
  final labels = <String, String>{
    for (final category in serverCategories) category.id: category.label,
  };
  labels
    ..['fuel'] = 'Combustível'
    ..['meal'] = 'Alimentação'
    ..['toll'] = 'Pedágio'
    ..['damage'] = 'Dano'
    ..['maintenance'] = 'Manutenção';
  const order = <String>[
    'fuel',
    'meal',
    'hotel',
    'toll',
    'parking',
    'transport',
    'materials',
    'other',
    'damage',
    'maintenance',
  ];
  return [for (final id in order) (id, labels[id] ?? id)];
}

/// Seletor de viatura da Frota. A lista vem do cadastro (GET /vehicles); sem
/// conexão ou sem o módulo de Frota ela fica vazia e o gasto segue só no RDV.
class _VehicleField extends ConsumerWidget {
  const _VehicleField({required this.value, required this.onChanged});

  final String? value;
  final ValueChanged<String?> onChanged;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final vehicles =
        ref.watch(registryOptionsControllerProvider).asData?.value.vehicles ??
        const <VehicleOption>[];
    return DropdownButtonFormField<String?>(
      initialValue: vehicles.any((v) => v.id == value) ? value : null,
      decoration: InputDecoration(
        labelText: 'Viatura',
        helperMaxLines: 3,
        helperText: vehicles.isEmpty
            ? 'Sem viatura disponível. Você pode salvar.'
            : null,
      ),
      items: [
        const DropdownMenuItem<String?>(
          value: null,
          child: Text('Sem viatura'),
        ),
        for (final vehicle in vehicles)
          DropdownMenuItem<String?>(
            value: vehicle.id,
            child: Text('${vehicle.plate} · ${vehicle.model}'),
          ),
      ],
      onChanged: vehicles.isEmpty ? null : onChanged,
    );
  }
}
