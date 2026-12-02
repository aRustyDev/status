export class StorageConfigurationError extends Error {
  constructor() {
    super('Invalid application storage configuration')
  }
}

export function storageBackend(value: unknown): 'd1' {
  if (value !== undefined && value !== 'd1') throw new StorageConfigurationError()
  return 'd1'
}
