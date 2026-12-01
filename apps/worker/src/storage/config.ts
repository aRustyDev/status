export class StorageConfigurationError extends Error {
  constructor() {
    super('Invalid application storage configuration')
  }
}

export function resolveStorage(env: { DB?: unknown; STATUS_STORAGE_BACKEND?: unknown }): D1Database {
  if (env.STATUS_STORAGE_BACKEND !== undefined && env.STATUS_STORAGE_BACKEND !== 'd1') {
    throw new StorageConfigurationError()
  }
  const db = env.DB
  if (!db || typeof db !== 'object' || !('prepare' in db) || typeof db.prepare !== 'function' ||
      !('batch' in db) || typeof db.batch !== 'function') {
    throw new StorageConfigurationError()
  }
  return db as D1Database
}
