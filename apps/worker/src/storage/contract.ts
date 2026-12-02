import type { Receipt, ReceiptClaim } from '../idempotency'
import type { GatusCatalogEntry } from '../gatus'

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
  savedCheck(id: string, version: number): Promise<Check | null>
  fingerprint(endpointId: string): Promise<string | null>
  matchesSnapshot(check: Check): Promise<boolean>
  credentialsCurrent(check: Check, fingerprint: string, credential: CredentialVersion | undefined, headers: CredentialVersion[]): Promise<boolean>
}

export interface IdentityStorage {
  findOrCreateIdentity(identity: Identity, newId: string): Promise<User>
  list(): Promise<Array<{ id: string; email: string; role: Role; version: number }>>
  updateRole(input: { id: string; role: string; version: number; actor: User; receipt: ReceiptClaim | null }): Promise<Receipt | null>
}

export type AuditEntry = { id: string; userEmail: string; action: string; entityType: string; entityId: string; timestamp: number; details: string; previewScope?: string | null }
export type AuditQuery = { from: number; to: number; page: number; limit: number; userEmail?: string; entityType?: string; action?: string }
export type AuditPage = { entries: AuditEntry[]; total: number }
export type IncidentRecord = Record<string, unknown> & {
  id: string; title: string; status: string; impact: string; draft: boolean
  createdAt: number; updatedAt: number; resolvedAt: number | null; version: number
  componentIds: string[]; componentNames: Record<string, string>
  updates: Array<{ incident_id: string; id: string; body: string; status: string; postedAt: number }>
}
export type MaintenanceRecord = Record<string, unknown> & {
  id: string; name: string; description: string; startsAt: number; endsAt: number; version: number
  componentIds: string[]; componentNames: Record<string, string>; state: 'cancelled' | 'upcoming' | 'active' | 'past'
}
export type ComponentStatusRow = {
  id: string; name: string; position: number; manual_status: string; tags: string; version: number
  endpoint_id: string | null; check_enabled: number | null; last_status: string | null
  last_effective_status: string | null; last_effective_scheduled_at: number | null
  last_scheduled_at: number | null; last_result_at: number | null; interval_minutes: number | null
  dependency_affected: number | null; dependency_causes: string | null; dependency_scheduled_at: number | null
  registered_fingerprint: string | null; source_id: string | null; source_kind: 'endpoint' | 'suite' | null
  source_key: string | null; source_name: string | null; source_group: string | null
  stale_after_seconds: number | null; advisory: number | null
}
export type CheckHistory = { completed_at: number; status: string; http_status: number | null; latency_ms: number }
export type ComponentCheck = { endpoint_id: string; enabled: number; fingerprint: string | null }
export type EntityAlias = { alias: number; entity_type: string; entity_id: string }
export type IncidentState = { title: string; impact: string; status: string; draft: number; resolvedAt: number | null }
export type SubscriberNotification = { eventType: string; componentIds?: string[] }
export type IncidentCreate = { id: string; title: string; impact: string; status: string; draft: boolean; body: string; componentIds: string[]; now: number; actorEmail: string; receipt: ReceiptClaim | null; includeAlias: boolean; previewScope?: string | null; subscriberNotification?: SubscriberNotification }
export type IncidentUpdate = IncidentState & {
  id: string; version: number; now: number; actorEmail: string; receipt: ReceiptClaim | null
  event: 'update' | 'publish' | 'timeline_update'; componentIds?: string[]; openingBody?: string; updateBody?: string; previewScope?: string | null; subscriberNotification?: SubscriberNotification
}
export type MaintenanceState = { name: string; description: string; startsAt: number; endsAt: number; cancelled: number }
export type MaintenanceCreate = Omit<MaintenanceState, 'cancelled'> & { id: string; componentIds: string[]; now: number; actorEmail: string; receipt: ReceiptClaim | null; previewScope?: string | null; subscriberNotification?: SubscriberNotification }
export type MaintenanceUpdate = MaintenanceState & { id: string; version: number; componentIds?: string[]; event: 'update' | 'cancel' | 'end'; now: number; actorEmail: string; receipt: ReceiptClaim | null; previewScope?: string | null }

export interface RecordStorage {
  incidents(includeDrafts: boolean): Promise<IncidentRecord[]>
  maintenance(includeCancelled: boolean, now: number): Promise<MaintenanceRecord[]>
  auditPage(query: AuditQuery, previewScope?: string | null): Promise<AuditPage>
  recentAudit(previewScope?: string | null): Promise<AuditEntry[]>
  components(): Promise<ComponentStatusRow[]>
  componentCheck(componentId: string): Promise<ComponentCheck | null>
  checkHistory(componentId: string, fingerprint: string, since: number): Promise<CheckHistory[]>
  getIncident(id: string): Promise<IncidentState | null>
  componentsExist(ids: string[]): Promise<boolean>
  createIncident(input: IncidentCreate): Promise<Receipt | null>
  updateIncident(input: IncidentUpdate): Promise<Receipt | null>
  alias(entityType: string, entityId: string): Promise<number | null>
  aliases(): Promise<EntityAlias[]>
  componentAliases(aliases: number[]): Promise<Array<{ alias: number; entity_id: string }>>
  getMaintenance(id: string): Promise<MaintenanceState | null>
  createMaintenance(input: MaintenanceCreate): Promise<Receipt | null>
  updateMaintenance(input: MaintenanceUpdate): Promise<Receipt | null>
}

export type ComponentValues = { name: string; status: string; position: number }
export type ComponentMutation = ComponentValues & { id: string; actorEmail: string; now: number; receipt: ReceiptClaim | null }
export interface ComponentStorage {
  get(id: string): Promise<ComponentValues | null>
  create(input: ComponentMutation): Promise<Receipt | null>
  update(input: ComponentMutation & { version: number }): Promise<Receipt | null>
}
export interface ReceiptStorage {
  find(receipt: ReceiptClaim): Promise<Receipt | null>
}
export type AlertChannel = { id: string; name: string; type: 'email' | 'webhook'; enabled: number; endpoint_id: string; endpoint_fingerprint: string; recipient_id: string | null; email_fingerprint: string | null; secret_present: number | null; version: number }
export interface AuxiliaryStorage {
  secretExists(vaultId: number, secretId: number, type: 'value' | 'userpass'): Promise<boolean>
  alertChannels(): Promise<AlertChannel[]>
  alertLinks(): Promise<Array<{ component_id: string; channel_id: string }>>
  dependencyLinks(): Promise<Dependency[]>
  beginFallbackUpdate(actor: User, enabled: boolean): Promise<boolean>
  finishFallbackUpdate(actorEmail: string, enabled: boolean): Promise<void>
  recordBackup(actorEmail: string, backupId: string): Promise<void>
  databaseReady(): Promise<void>
  monitoredHealth(): Promise<Array<{ endpoint_id: string; interval_minutes: number; last_result_at: number | null; fingerprint: string | null }>>
  activeGatusSources(): Promise<Array<{ kind: 'endpoint' | 'suite'; source_key: string; source_name: string; source_group: string; stale_after_seconds: number; advisory: number }>>
}
export type ActionRecord = { id: string; endpoint_id: string; endpoint_fingerprint: string; enabled: number; version: number }
export type ActionJob = { id: string; action_id: string; action_version: number; check_id: string; check_version: number; scheduled_at: number; status: 'up' | 'degraded' | 'down'; transition_generation: number; link_id: string | null }
export type ActionResult = 'completed' | 'unavailable' | 'uncertain' | 'deferred'
export type CredentialVersion = { secretId: number; vaultId: number; version: number; nonce: string }
export type ActionClaim = { createdAt: number; maintenanceExempt: number; nextMaintenance: number | null }
export interface ActionJobStorage {
  action(id: string, version: number): Promise<ActionRecord | null>
  ready(id: string, now: number): Promise<boolean>
  active(job: ActionJob): Promise<boolean>
  verifyClaim(job: ActionJob, claimedAt: number, credential: CredentialVersion, now: number): Promise<ActionClaim | null>
  due(now: number): Promise<ActionJob[]>
  claim(job: ActionJob, now: number): Promise<boolean>
  renamed(job: ActionJob, claimedAt: number): Promise<boolean>
  finish(job: ActionJob, claimedAt: number, result: ActionResult, now: number): Promise<void>
}
export interface CredentialStorage {
  action(key: string | undefined, actionId: string, version: number): Promise<(CredentialVersion & { value: string }) | null>
  channel(key: string | undefined, channelId: string, version: number): Promise<(CredentialVersion & { value: string }) | null>
  monitor(key: string | undefined, checkId: string, version: number): Promise<(CredentialVersion & { username: string; password: string }) | null>
  headers(key: string | undefined, checkId: string, version: number): Promise<Record<string, CredentialVersion & { value: string }> | null>
}
export type VaultActor = { id: string; email: string; version: number }
export type SealedValue = { nonce: string; ciphertext: string }
export type VaultMetadata = { id: number; name: string; type: 'local'; createdAt: number; updatedAt: number }
export type SecretMetadata = { id: number; vaultId: number; name: string; type: string; createdAt: number; updatedAt: number; version: number }
export type EncryptedSecret = SealedValue & { type: string; version: number }
export interface VaultStorage {
  verifier(): Promise<SealedValue | null>
  hasSecrets(): Promise<boolean>
  initializeVerifier(value: SealedValue): Promise<void>
  encryptedSecret(vaultId: number, secretId: number, type: string): Promise<EncryptedSecret | null>
  monitorConfiguration(checkId: string, version: number): Promise<string | null>
  integrationReference(kind: 'channel' | 'action', id: string, version: number): Promise<{ vaultId: unknown; secretId: unknown } | null>
  listVaults(): Promise<VaultMetadata[]>
  vault(id: number): Promise<VaultMetadata | null>
  createVault(id: number, name: string, now: number, actor: VaultActor): Promise<VaultMetadata | null>
  deleteVault(id: number, actor: VaultActor): Promise<boolean>
  listSecrets(vaultId: number): Promise<SecretMetadata[]>
  createSecret(input: { id: number; vaultId: number; name: string; type: string; sealed: SealedValue; now: number; actor: VaultActor }): Promise<SecretMetadata | null>
  secretInfo(vaultId: number, secretId: number): Promise<{ type: string; version: number } | null>
  deleteSecret(vaultId: number, secretId: number, version: number, actor: VaultActor): Promise<boolean>
  rotateSecret(input: { vaultId: number; secretId: number; version: number; sealed: SealedValue; now: number; actor: VaultActor }): Promise<{ updated: boolean; record: SecretMetadata | null }>
}
export type ActionConfiguration = { id: string; name: string; endpointId: string; vaultId: number; secretId: number; enabled: number; triggerStatus: string; version: number; createdAt: number; updatedAt: number; checkIds: string[] }
export type ActionCheckSnapshot = { id: string; componentId: string; configVersion: number }
export type ActionLink = { actionId: string; onStatus: 'up' | 'down'; delayMinutes: number; cooldownMinutes: number }
export type ActionEditState = { name: string; endpoint_id: string; endpoint_fingerprint: string; vault_id: number; secret_id: number; enabled: number; trigger_status: string; checkIds: string[] }
export type ActionWrite = { id: string; name: string; endpointId: string; fingerprint: string; vaultId: number; secretId: number; enabled: boolean; triggerStatus: string; checks: string[]; snapshots: ActionCheckSnapshot[]; actor: VaultActor; now: number; version: number; creating: boolean; equivalent: boolean; unchanged: boolean }
export interface ActionConfigurationStorage {
  list(): Promise<ActionConfiguration[]>
  checks(): Promise<Array<ActionCheckSnapshot & { name: string }>>
  runs(): Promise<Array<Record<string, unknown>>>
  monitorLinks(componentId: string): Promise<{ managed: boolean; links: ActionLink[]; version: number } | null>
  saveMonitorLinks(input: { componentId: string; version: number; actor: VaultActor; links: ActionLink[]; changedIds: string[] }): Promise<boolean>
  delete(id: string, version: number, actor: VaultActor): Promise<boolean>
  editState(id: string, version: number): Promise<ActionEditState | null>
  save(input: ActionWrite): Promise<boolean>
}
export type ChannelItem = { id: string; name: string; enabled: number; version: number; associationVersion: number; createdAt: number; updatedAt: number; checkIds: string[] } & ({ type: 'email'; recipientId: string | null } | { type: 'webhook'; endpointId: string; vaultId: number; secretId: number })
export type ChannelCheckSnapshot = { id: string; componentId: string; version: number }
export type ChannelEditState = { name: string; channel_type: string; endpoint_id: string; endpoint_fingerprint: string; vault_id: number; secret_id: number; enabled: number; recipient_id: string | null; email_fingerprint: string | null }
export type ChannelWrite = { id: string; name: string; type: 'email' | 'webhook'; endpointId: string; fingerprint: string; vaultId: number; secretId: number; enabled: boolean; recipientId: string | null; emailFingerprint: string | null; actor: VaultActor; checks: string[]; expectedCheckIds: string[]; snapshots: ChannelCheckSnapshot[]; expectedAssociation: number; version: number; now: number; creating: boolean; carryQueued: boolean }
export interface ChannelConfigurationStorage {
  list(): Promise<ChannelItem[]>
  checks(): Promise<Array<{ id: string; name: string; componentId: string; version: number }>>
  deliveries(): Promise<Array<Record<string, unknown> & { errorCode: unknown }>>
  exists(id: string, version: number): Promise<boolean>
  auditTest(id: string, actor: VaultActor): Promise<void>
  recordTest(id: string, version: number, result: NotificationResult): Promise<boolean>
  delete(id: string, version: number, association: number, actor: VaultActor): Promise<boolean>
  checkAvailable(id: string): Promise<boolean>
  editState(id: string, version: number): Promise<ChannelEditState | null>
  save(input: ChannelWrite): Promise<boolean>
}
export type NotificationResult = 'sent' | 'unavailable' | 'delivery_failed' | 'deferred'
export type NotificationChannel = { id: string; endpoint_id: string; endpoint_fingerprint: string; enabled: number; version: number; channel_type: 'webhook' | 'email'; recipient_id: string | null; email_fingerprint: string | null }
export type NotificationEvent = { checkId?: string; checkVersion?: number; status?: 'up' | 'degraded' | 'down'; scheduledAt?: number; deliveryId?: string; leaseToken?: string }
export type NotificationLease = { createdAt: number; leaseUntil: number; maintenanceExempt: number; nextMaintenance: number | null }
export interface NotificationDeliveryStorage {
  channel(id: string, version: number): Promise<NotificationChannel | null>
  linked(channelId: string, checkId: string, checkVersion: number | undefined): Promise<boolean>
  active(channelId: string, version: number, requireEnabled: boolean, channelType: 'email' | 'webhook'): Promise<boolean>
  monitorName(channelId: string, event: NotificationEvent, now: number): Promise<string | null>
  emailLease(channelId: string, version: number, event: NotificationEvent, now: number): Promise<NotificationLease | null>
  webhookLease(channelId: string, version: number, event: NotificationEvent, credential: CredentialVersion, now: number): Promise<NotificationLease | null>
  credentialCurrent(channelId: string, version: number, credential: CredentialVersion): Promise<boolean>
}
export type NotificationJob = { id: string; channel_id: string; channel_version: number; check_id: string; check_version: number; scheduled_at: number; status: 'up' | 'degraded' | 'down'; attempts: number; manual_retry: number; transition_generation: number; channel_type: 'webhook' | 'email'; association_version: number }
export interface NotificationJobStorage {
  due(now: number, emailAvailable: boolean): Promise<NotificationJob[]>
  claim(job: NotificationJob, lease: string, now: number): Promise<boolean>
  renamed(job: NotificationJob, lease: string): Promise<boolean>
  blocked(job: NotificationJob, lease: string, now: number): Promise<boolean>
  finish(job: NotificationJob, lease: string, result: NotificationResult, now: number): Promise<void>
}
export type MonitorConfiguration = { endpointId: string; expectedStatus: number; version: number; advancedConfig: string | null; gatusComponent: string | null }
export type MonitorMutation = { id: string; componentId: string; endpointId: string; enabled: boolean; intervalMinutes: 1 | 5; expectedStatus: number; actorEmail: string; receipt: ReceiptClaim | null }
export type StoredCheck = { id: string; endpoint_id: string; enabled: number; interval_minutes: number; expected_status: number; config_version: number; advanced_config: string | null }
export type EditorCheck = { id: string; endpointId: string; enabled: boolean; intervalMinutes: number; expectedStatus: number; advancedConfig: string | null; changed: boolean }
export type EditorMutation = {
  componentId: string; creating: boolean; componentVersion: number; name: string; manualStatus: string; position: number; tags: string | null
  actor: User; receipt: ReceiptClaim; channelIds?: string[]; expectedChannelIds?: string[]; dependencyIds?: string[]
  current: StoredCheck | null; check: EditorCheck | null
}
export interface MonitorStorage {
  configuration(id: string): Promise<MonitorConfiguration | null>
  isGatusComponent(id: string): Promise<boolean>
  isGatusCheck(id: string): Promise<boolean>
  create(input: MonitorMutation): Promise<Receipt | null>
  update(input: MonitorMutation & { version: number }): Promise<Receipt | null>
  updateAdvanced(input: { id: string; version: number; advancedConfig: string | null; unchanged: boolean; actorEmail: string; receipt: ReceiptClaim | null }): Promise<Receipt | null>
  checkForComponent(componentId: string): Promise<StoredCheck | null>
  saveEditor(input: EditorMutation): Promise<Receipt>
  list(): Promise<Array<{ id: string; componentId: string; endpointId: string; enabled: number; intervalMinutes: number; expectedStatus: number; version: number; advancedConfig: string | null }>>
}

export type HistoryKind = 'notifications' | 'actions'
export type HistoryRow = { id: string; state: string; errorCode?: string | null; canRetry?: number | boolean; [key: string]: unknown }
export interface DeliveryHistoryStorage {
  available(): Promise<boolean>
  endpointForChannel(id: unknown): Promise<{ endpointId: string; fingerprint: string } | null>
  endpointForDelivery(id: string): Promise<{ endpointId: string; fingerprint: string } | null>
  item(kind: HistoryKind, id: string): Promise<HistoryRow | null>
  attempts(id: string): Promise<Record<string, unknown>[]>
  page(kind: HistoryKind, filters: Record<string, string>, limit: number, offset: number): Promise<{ items: HistoryRow[]; total: number; filters: { id: string; name: string }[] }>
  retry(id: string, actor: VaultActor, channel: { endpointId: string; fingerprint: string }, now: number): Promise<boolean>
}

export interface GatusCatalogStorage {
  sync(catalog: readonly GatusCatalogEntry[], now: number): Promise<void>
}

export interface ApplicationStorage {
  identities: IdentityStorage
  scheduler: SchedulerStorage
  records: RecordStorage
  components: ComponentStorage
  receipts: ReceiptStorage
  monitors: MonitorStorage
  auxiliary: AuxiliaryStorage
  actionJobs: ActionJobStorage
  credentials: CredentialStorage
  notificationJobs: NotificationJobStorage
  notificationDelivery: NotificationDeliveryStorage
  vault: VaultStorage
  actions: ActionConfigurationStorage
  channels: ChannelConfigurationStorage
  history: DeliveryHistoryStorage
  gatus: GatusCatalogStorage
}
