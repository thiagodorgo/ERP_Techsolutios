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
      if (!mounted) return;
      setState(() {
        _damageEvidence.addAll(evidence);
        if (evidence.isNotEmpty) _categoryId = 'damage';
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
          return ListView(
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
                keyboardType: TextInputType.number,
              ),
              if (_categoryId == 'fuel' || _categoryId == 'damage') ...[
                const SizedBox(height: 12),
                _VehicleField(
                  value: _vehicleId,
                  onChanged: (value) => setState(() => _vehicleId = value),
                ),
              ],
              if (_categoryId == 'fuel') ...[
                const SizedBox(height: 12),
                TextFormField(
                  controller: _fuelLitersController,
                  decoration: const InputDecoration(labelText: 'Litros'),
                  keyboardType: TextInputType.number,
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _odometerController,
                  decoration: const InputDecoration(labelText: 'Odômetro'),
                  keyboardType: TextInputType.number,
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
                      : () => _pickEvidence(ref, DamageEvidenceSlot.photo),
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
                      : () => _pickEvidence(ref, DamageEvidenceSlot.receipt),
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
                decoration: const InputDecoration(labelText: 'Fornecedor'),
              ),
              const SizedBox(height: 20),
              FilledButton(
                onPressed: busy
                    ? null
                    : () async {
                        // B-GUI-01a: sem o valor de exemplo, o campo vazio não
                        // vira um gasto de R$ 0,00; zero, negativo e valor não
                        // finito ("NaN", "Infinity") também são recusados.
                        final amount = double.tryParse(
                          _amountController.text.trim().replaceAll(',', '.'),
                        );
                        if (amount == null || !amount.isFinite || amount <= 0) {
                          ScaffoldMessenger.of(context).showSnackBar(
                            const SnackBar(
                              content: Text('Informe o valor do gasto.'),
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
                            vehicleId:
                                _categoryId == 'fuel' || _categoryId == 'damage'
                                ? _vehicleId
                                : null,
                            fuelLiters: _categoryId == 'fuel'
                                ? _fuelLitersController.text.trim().replaceAll(
                                    ',',
                                    '.',
                                  )
                                : null,
                            odometerKm: _categoryId == 'fuel'
                                ? _odometerController.text
                                : null,
                            damageDescription: _categoryId == 'damage'
                                ? _damageDescriptionController.text
                                : null,
                            damageEvidence: _categoryId == 'damage'
                                ? Map.of(_damageEvidence)
                                : const {},
                          );
                          if (context.mounted) {
                            context.go('/expenses/${widget.reportId}');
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

  Future<void> _pickEvidence(WidgetRef ref, DamageEvidenceSlot slot) async {
    final picker = ref.read(evidencePickerProvider);
    final repository = widget.repository;
    final reportId = widget.reportId;
    setState(() => _picking = true);
    try {
      final source = await showEvidenceSourcePicker(context);
      if (source == null || !mounted) return;
      final picked = await picker.pickImage(source);
      if (picked == null) return;
      await repository.saveDamageEvidence(reportId, slot, picked);
      if (mounted) setState(() => _damageEvidence[slot] = picked);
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
    ..['damage'] = 'Dano';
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
        helperText: vehicles.isEmpty
            ? 'Nenhuma viatura disponível agora; o gasto fica só no RDV.'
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
