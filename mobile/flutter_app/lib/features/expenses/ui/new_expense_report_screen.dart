import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../shared/ui/erp_scaffold.dart';
import '../data/expense_repository.dart';

class NewExpenseReportScreen extends StatefulWidget {
  const NewExpenseReportScreen({super.key});

  @override
  State<NewExpenseReportScreen> createState() => _NewExpenseReportScreenState();
}

class _NewExpenseReportScreenState extends State<NewExpenseReportScreen> {
  final _titleController = TextEditingController(
    text: 'Prestação de Contas atendimento campo',
  );
  // B-GUI-01a (PH-08): o adiantamento abre vazio, sem valor de exemplo.
  final _advanceController = TextEditingController();
  final _costCenterController = TextEditingController();
  bool _costCenterNotApplicable = false;
  bool _showCostCenterError = false;

  @override
  void dispose() {
    _titleController.dispose();
    _advanceController.dispose();
    _costCenterController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return ErpScaffold(
      title: 'Nova Prestação de Contas',
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          TextField(
            controller: _titleController,
            decoration: const InputDecoration(
              labelText: 'Título da Prestação de Contas',
            ),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _advanceController,
            decoration: const InputDecoration(labelText: 'Adiantamento'),
            keyboardType: TextInputType.number,
          ),
          const SizedBox(height: 12),
          if (!_costCenterNotApplicable)
            TextField(
              controller: _costCenterController,
              maxLength: 120,
              decoration: InputDecoration(
                labelText: 'Centro de custo',
                errorText: _showCostCenterError
                    ? 'Informe o centro de custo'
                    : null,
              ),
            ),
          CheckboxListTile(
            title: const Text('Centro de custo não se aplica'),
            value: _costCenterNotApplicable,
            onChanged: (value) => setState(() {
              _costCenterNotApplicable = value ?? false;
              _showCostCenterError = false;
            }),
          ),
          const SizedBox(height: 24),
          const Card(
            child: ListTile(
              leading: Icon(Icons.cloud_queue_outlined),
              title: Text('Salva neste aparelho'),
              subtitle: Text(
                'Ao salvar, a prestação de contas fica neste aparelho e entra na fila de envio. Acompanhe o envio em Sincronizar.',
              ),
            ),
          ),
          const SizedBox(height: 12),
          Consumer(
            builder: (context, ref, child) {
              return FilledButton(
                onPressed: () async {
                  final costCenter = _costCenterNotApplicable
                      ? 'Não se aplica'
                      : _costCenterController.text.trim();
                  if (costCenter.isEmpty) {
                    setState(() => _showCostCenterError = true);
                    return;
                  }
                  final advance =
                      double.tryParse(_advanceController.text.trim()) ?? 0;
                  final result = await ref
                      .read(expenseRepositoryProvider)
                      .createReport(
                        title: _titleController.text,
                        advanceAmount: advance,
                        costCenter: costCenter,
                      );
                  if (context.mounted) {
                    context.go('/expenses/${result.report.localId}');
                  }
                },
                child: const Text('Salvar Prestação de Contas local'),
              );
            },
          ),
        ],
      ),
    );
  }
}
