import { validateGatusCatalog, type GatusCatalogEntry } from './gatus'
import { syncD1GatusCatalog } from './storage/d1-gatus-catalog'
import type { GatusCatalogStorage } from './storage/contract'

/** Reconcile a reviewed inventory atomically, preserving removed source aliases. */
export async function syncGatusCatalogFor(storage: GatusCatalogStorage, catalog: readonly GatusCatalogEntry[], now = Date.now()): Promise<void> {
  validateGatusCatalog(catalog)
  if (!Number.isSafeInteger(now) || now < 0) throw new Error('Invalid catalog timestamp')
  await storage.sync(catalog, now)
}

/** Compatibility entry point for the dedicated D1 provisioning command. */
export function syncGatusCatalog(db: D1Database, catalog: readonly GatusCatalogEntry[], now = Date.now()): Promise<void> {
  return syncGatusCatalogFor({ sync: (entries, at) => syncD1GatusCatalog(db, entries, at) }, catalog, now)
}
