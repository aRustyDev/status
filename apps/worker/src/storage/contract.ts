export type Check = {
  id: string
  endpoint_id: string
  component_id: string
  interval_minutes: number
  expected_status: number
  config_version: number
  last_scheduled_at: number | null
  advanced_config: string | null
}

export type Result = { status: 'up' | 'down'; effectiveStatus: 'up' | 'down' | 'degraded'; httpStatus: number | null; latencyMs: number; completedAt: number; credentialUnavailable?: boolean; reason?: string }

export type Identity = { issuer: string; subject: string; email: string }
export type Role = 'viewer' | 'operator' | 'admin'
export type User = Identity & { id: string; role: Role; version: number }
export type EndpointIdentity = { endpoint_id: string; fingerprint: string }
export type ApprovedEndpoint = { id: string; fingerprint: string }
export type Dependency = { dependent_id: string; depends_on_id: string }

export interface SchedulerStorage {
  endpointIdentities(): Promise<EndpointIdentity[]>
  enabledChecks(): Promise<Check[]>
  dependencies(): Promise<Dependency[]>
  saveResult(check: Check, fingerprint: string, scheduledAt: number, result: Result, channelsEnabled: boolean, actionsEnabled: boolean, validEndpoints: ApprovedEndpoint[]): Promise<boolean>
  purgeResultsBefore(timestamp: number): Promise<void>
}

export interface IdentityStorage {
  findOrCreateIdentity(identity: Identity, newId: string): Promise<User>
}

export interface ApplicationStorage {
  identities: IdentityStorage
  scheduler: SchedulerStorage
}
