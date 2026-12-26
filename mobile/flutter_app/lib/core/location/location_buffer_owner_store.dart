/// De quem são as posições guardadas no aparelho, por organização. A fila de
/// posições não guarda a pessoa; esta marca impede que outra pessoa as envie.
abstract interface class LocationBufferOwnerStore {
  Future<String?> readBufferOwner(String tenantId);
  Future<void> writeBufferOwner(String tenantId, String userId);
}
