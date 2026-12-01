import { useState, useEffect, useRef } from 'react'
import { api } from '../../api/client'
import { DEFAULT_CERT_WARN_DAYS, DEFAULT_EXPIRY_WARN_DAYS, DEFAULT_LATENCY_ALERT, supportsLatencyAlert } from '@bsp/shared'
import type { Action, HttpAssertion, Monitor, MonitorAction, MonitorType, NotificationChannel, MonitorTag } from '@bsp/shared'
import { ModalFooter, ModalHeader, ModalShell } from '@better-forge/ui'
import { YamlViewModal } from '../YamlViewModal'
import { AuthSection, readAuth } from './AuthSection'
import { CloudflareSideTabStrip } from './CloudflareSideTabStrip'
import { SidePanelFrame, SideTabStrip, type SideTab } from '@better-forge/ui'
import { ActionsSection, ChannelsSection, CloudflareRequestSection, CredentialsSection, DependenciesSection, PANEL_META, RequestSection, hasAccountCredentials, hasDatabaseCredentials, usesCredentials, type ChannelOption, type RequestPolicy, type SidePanelKey } from './MonitorSidePanel'
import { HttpAssertionsFields } from './HttpAssertionsFields'
import { StatusRangesFields, statusRangesProblem, type StatusRange } from './StatusRangesFields'
import { MonitorTypeConfigFields } from './MonitorTypeConfigFields'
import { Field, type SecretSummary, type VaultSummary } from '@better-forge/ui'
import { DATABASE_DEFAULT_PORTS, DATABASE_DEFAULT_QUERIES, isDatabaseType } from './monitorTypes'
import { MonitorTypePicker } from './MonitorTypePicker'
import { ScheduleSection } from './ScheduleSection'
import { AutoIncidentSection, type AutoIncidentValues } from './AutoIncidentSection'
import { LatencyAlertSection, type LatencyAlertValues } from './LatencyAlertSection'
import { TagsSection } from './TagsSection'
import { GroupCombobox } from './GroupCombobox'
import { TestResultPanel, type TestResult } from './TestResultPanel'
import { Alert } from '@better-forge/ui'

export interface CloudflareProfile {
  isAdmin: boolean
  monitorAuth?: boolean
  monitorRequest?: boolean
  monitorAlerts?: boolean
  monitorActions?: boolean
  actionsPanel?: React.ReactNode
  monitorDependencies?: boolean
  dependencyMonitors?: { id: number; name: string }[]
  dependsOnIds?: number[]
  alertChannels?: ChannelOption<string>[]
  alertChannelIds?: string[]
  listVaults?: () => Promise<VaultSummary[]>
  listVaultSecrets?: (vaultId: number) => Promise<SecretSummary[]>
  statusUnavailable?: boolean | undefined
  settingsUnavailable?: boolean | undefined
  alertSettingsUnavailable?: boolean | undefined
  retrySettings?: (() => void) | undefined
  endpoints: { id: string; name: string; requestPolicy?: RequestPolicy; authProviders?: { oauth2?: { id: string; name: string }; cas?: { id: string; name: string } } }[]
  check?: { id: string; version: number; endpointId: string; enabled: boolean | number; intervalMinutes: number; expectedStatus: number; advancedConfig?: Record<string, unknown> | null; advancedConfigInvalid?: boolean } | undefined
  manualStatus: string
  position: number
  history?: React.ReactNode
  save: (draft: { name: string; manualStatus: string; position: number; tags: MonitorTag[]; channelIds?: string[]; expectedChannelIds?: string[]; dependsOnIds?: number[]; check?: Record<string, unknown> }) => Promise<void>
  test: (draft: { endpointId: string; expectedStatus: number; advancedConfig: Record<string, unknown>; checkId?: string; checkVersion?: number }) => Promise<TestResult>
}

interface Props {
  cloudflare?: CloudflareProfile | undefined
  monitor: Monitor | null
  /** Type preselected when creating a monitor; ignored when editing. */
  initialType?: MonitorType | undefined
  allTags?: MonitorTag[]
  allGroups?: string[]
  onClose: () => void
  onSaved: () => void
}

const defaultConfigs: Record<MonitorType, Record<string, unknown>> = {
  https:     { url: 'https://', method: 'GET', expectedStatus: 200 },
  ping:      { host: '', mode: 'tcp', port: 80 },
  dns:       { hostname: '', recordType: 'A' },
  sqlserver: { host: '', port: 1433, database: '', user: '', password: '', tls: 'verify', query: 'SELECT 1' },
  postgresql: { host: '', port: 5432, database: '', user: '', password: '', tls: 'verify', query: 'SELECT 1' },
  mysql:     { host: '', port: 3306, database: '', user: '', password: '', tls: 'verify', query: 'SELECT 1' },
  mongodb:   { host: '', port: 27017, database: '', user: '', password: '', tls: 'verify', query: '{"ping":1}' },
  oracle:    { host: '', port: 1521, database: '', user: '', password: '', tls: 'verify', query: 'SELECT 1 FROM DUAL' },
  redis:     { host: '', port: 6379 },
  mail:      { protocol: 'smtp', host: '', port: 587, security: 'starttls' },
  ssh:       { host: '', port: 22 },
  tls:       { host: '', port: 443, warnDays: DEFAULT_CERT_WARN_DAYS },
  domain:    { domain: '', warnDays: DEFAULT_EXPIRY_WARN_DAYS },
  docker:    { endpoint: 'unix:///var/run/docker.sock', container: '' },
  webhook:   {},
}

/** The links the server would refuse, found before anything is saved. */
function actionLinkProblem(links: MonitorAction[] | null): string | null {
  if (!links) return null
  const seen = new Set<string>()
  for (const link of links) {
    const key = `${link.actionId}:${link.onStatus}`
    if (seen.has(key)) return 'An action can be linked once per status.'
    seen.add(key)
    for (const minutes of [link.delayMinutes, link.cooldownMinutes]) {
      if (!Number.isInteger(minutes) || minutes < 0 || minutes > 10080) return 'Action delay and cooldown must be whole minutes from 0 to 10080.'
    }
  }
  return null
}

function validExpectedStatus(value: string): boolean {
  const number = Number(value)
  return /^\d+$/.test(value) && Number.isInteger(number) && number >= 100 && number <= 599
}

export default function MonitorFormModal({ monitor, initialType = 'https', allTags = [], allGroups = [], onClose, onSaved, cloudflare }: Props) {
  const isEdit = !!monitor
  // The form fields are initialized once; its optimistic revision must come
  // from the same snapshot even if a background query later refreshes.
  const [initialCloudflareCheck] = useState(cloudflare?.check)
  const [manualStatus, setManualStatus] = useState(cloudflare?.manualStatus ?? 'operational')
  const [position, setPosition] = useState(cloudflare?.position ?? 0)
  const [endpointId, setEndpointId] = useState(cloudflare?.check?.endpointId ?? '')
  const [enabled, setEnabled] = useState(Boolean(cloudflare?.check?.enabled))
  const [showYaml, setShowYaml] = useState(false)
  const [name, setName]               = useState(monitor?.name ?? '')
  const [type, setType]               = useState<MonitorType>(monitor?.type as MonitorType ?? initialType)
  const [intervalSecs, setIntervalSecs] = useState(cloudflare?.check ? cloudflare.check.intervalMinutes * 60 : monitor?.intervalSecs ?? 60)
  const [timeoutMs, setTimeoutMs]     = useState(cloudflare?.check ? Number(cloudflare.check.advancedConfig?.timeoutMs ?? (cloudflare.check.advancedConfig == null ? 5000 : 10000)) : monitor?.timeoutMs ?? 10000)
  const [config, setConfig]           = useState<Record<string, unknown>>(
    cloudflare ? { method: 'GET', expectedStatus: cloudflare.check?.expectedStatus ?? 200, ...cloudflare.check?.advancedConfig } : monitor ? (monitor.config as unknown as Record<string, unknown>) : (defaultConfigs[initialType] as Record<string, unknown>),
  )
  const [expectedStatusDraft, setExpectedStatusDraft] = useState(String(cloudflare?.check?.expectedStatus ?? 200))
  const [showExpectedStatusError, setShowExpectedStatusError] = useState(false)
  const expectedStatusRef = useRef<HTMLInputElement>(null)
  const [retries, setRetries]           = useState(cloudflare?.check ? Number(cloudflare.check.advancedConfig?.attempts ?? 1) : monitor?.retries ?? 1)
  const [failureThreshold, setFailureThreshold]   = useState(monitor?.failureThreshold ?? 1)
  const [recoveryThreshold, setRecoveryThreshold] = useState(monitor?.recoveryThreshold ?? 1)
  const [autoIncident, setAutoIncident] = useState<AutoIncidentValues>({
    autoIncidentMinutes: monitor?.autoIncidentMinutes ?? null,
    autoIncidentMode: monitor?.autoIncidentMode ?? 'draft',
    autoIncidentTemplateId: monitor?.autoIncidentTemplateId ?? null,
  })
  const [latencyAlert, setLatencyAlert] = useState<LatencyAlertValues>({
    latencyAlertFactor: monitor?.latencyAlertFactor ?? null,
    latencyAlertWindowMinutes: monitor?.latencyAlertWindowMinutes ?? DEFAULT_LATENCY_ALERT.windowMinutes,
    latencyAlertMinDeltaMs: monitor?.latencyAlertMinDeltaMs ?? DEFAULT_LATENCY_ALERT.minDeltaMs,
    latencyAlertSustain: monitor?.latencyAlertSustain ?? DEFAULT_LATENCY_ALERT.sustain,
  })
  const [tags, setTags]                 = useState<MonitorTag[]>(monitor?.tags ?? [])
  const [group, setGroup]               = useState(monitor?.group ?? '')
  // A new database monitor cannot work without credentials, so their panel starts open.
  const [sidePanel, setSidePanel] = useState<SidePanelKey | null>(!monitor && isDatabaseType(initialType) ? 'credentials' : null)
  const [webhookToken, setWebhookToken] = useState<string | null>(monitor?.webhookToken ?? null)
  const [resettingToken, setResettingToken] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError]     = useState('')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<TestResult | null>(null)
  const testRevision = useRef(0)

  const [vaults, setVaults]                 = useState<VaultSummary[]>([])
  const [secretsByVault, setSecretsByVault] = useState<Record<number, SecretSummary[]>>({})
  const [vaultError, setVaultError] = useState(false)
  const [channels, setChannels]             = useState<NotificationChannel[]>([])
  const [selectedChannelIds, setSelectedChannelIds] = useState<Set<number>>(new Set())
  const [initialAlertChannelIds] = useState(() => cloudflare?.alertChannelIds ?? [])
  const [selectedAlertChannelIds, setSelectedAlertChannelIds] = useState<Set<string>>(() => new Set(initialAlertChannelIds))
  // Actions are managed by admins only: for anyone else the list does not load and the tab stays hidden.
  const [availableActions, setAvailableActions] = useState<Action[] | null>(null)
  const [actionLinks, setActionLinks]           = useState<MonitorAction[] | null>(monitor ? null : [])
  const [allMonitors, setAllMonitors]       = useState<{ id: number; name: string }[]>([])
  const [initialDependsOnIds] = useState(() => cloudflare?.dependsOnIds ?? [])
  const [selectedDependsOnIds, setSelectedDependsOnIds] = useState<Set<number>>(() => new Set(initialDependsOnIds))

  useEffect(() => {
    if (cloudflare) return
    api.get<VaultSummary[]>('/admin/vaults').then(setVaults).catch(() => {})
    api.get<NotificationChannel[]>('/admin/notifications/channels').then(setChannels).catch(() => {})
    api.get<{ id: number; name: string }[]>('/admin/monitors').then(setAllMonitors).catch(() => {})
    api.get<Action[]>('/admin/actions').then(setAvailableActions).catch(() => {})
    if (monitor) {
      api.get<number[]>(`/admin/notifications/monitor/${monitor.id}/channels`)
        .then((ids) => setSelectedChannelIds(new Set(ids)))
        .catch(() => {})
      api.get<MonitorAction[]>(`/admin/actions/monitor/${monitor.id}`).then(setActionLinks).catch(() => {})
      api.get<{ dependsOnIds: number[] }>(`/admin/monitors/${monitor.id}/dependencies`)
        .then((r) => setSelectedDependsOnIds(new Set(r.dependsOnIds)))
        .catch(() => {})
    }
  }, [monitor, cloudflare])

  useEffect(() => {
    if (!cloudflare?.monitorAuth || !cloudflare.listVaults) return
    cloudflare.listVaults().then(setVaults).catch(() => setVaultError(true))
    const auth = cloudflare.check?.advancedConfig?.auth as {basic?: {vault?: {vaultId?: number}}; oauth2?: {vault?: {vaultId?: number}}; cas?: {vault?: {vaultId?: number}}} | undefined
    const refs = cloudflare.check?.advancedConfig?.vaultHeaders as Record<string, {vaultId: number}> | undefined
    const vaultIds = new Set([auth?.basic?.vault?.vaultId, auth?.oauth2?.vault?.vaultId, auth?.cas?.vault?.vaultId, ...Object.values(refs ?? {}).map(ref => ref.vaultId)])
    for (const vaultId of vaultIds) if (vaultId && cloudflare.listVaultSecrets) cloudflare.listVaultSecrets(vaultId).then(secrets => setSecretsByVault(prev => ({ ...prev, [vaultId]: secrets }))).catch(() => setVaultError(true))
  // Initial configuration and picker state belong to this editor instance.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Pre-load secrets for any vault already configured in the monitor being edited
  // The initial monitor configuration is immutable for the lifetime of the modal.
  useEffect(() => {
    if (!monitor || cloudflare) return
    const cfg = monitor.config as unknown as Record<string, unknown>
    const authCfg = cfg['auth'] as Record<string, unknown> | undefined
    const ids = [
      (authCfg?.['basic'] as Record<string, unknown> | undefined)?.['vault'],
      (authCfg?.['oauth2'] as Record<string, unknown> | undefined)?.['vault'],
      (authCfg?.['cas'] as Record<string, unknown> | undefined)?.['vault'],
      cfg['vault'],
    ]
      .filter(Boolean)
      .map((v) => (v as { vaultId: number }).vaultId)
      .filter((id) => id > 0)
    for (const id of ids) loadSecrets(id)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function loadSecrets(vaultId: number) {
    if (secretsByVault[vaultId]) return
    try {
      const secrets = cloudflare?.listVaultSecrets ? await cloudflare.listVaultSecrets(vaultId) : await api.get<SecretSummary[]>(`/admin/vaults/${vaultId}/secrets`)
      setSecretsByVault((prev) => ({ ...prev, [vaultId]: secrets }))
    } catch { if (cloudflare) setVaultError(true) }
  }

  function handleTypeChange(newType: MonitorType) {
    invalidateCloudflareTest()
    setType(newType)
    setConfig(defaultConfigs[newType] as Record<string, unknown>)
    if (isDatabaseType(newType)) setSidePanel('credentials')
    else if (sidePanel === 'latency' && !supportsLatencyAlert(newType)) setSidePanel(null)
    else if ((sidePanel === 'credentials' && !usesCredentials(newType)) || (newType !== 'https' && (sidePanel === 'auth' || sidePanel === 'request' || sidePanel === 'checks'))) setSidePanel(null)
  }

  /** Switches the engine of a Database monitor, keeping what was typed; only a default port and test query follow the engine. */
  function handleEngineChange(engine: MonitorType) {
    const oldPort = DATABASE_DEFAULT_PORTS[type]
    const oldQuery = DATABASE_DEFAULT_QUERIES[type]
    setType(engine)
    setConfig((prev) => ({
      ...prev,
      ...(prev['port'] === oldPort ? { port: DATABASE_DEFAULT_PORTS[engine] } : {}),
      ...(prev['query'] === oldQuery ? { query: DATABASE_DEFAULT_QUERIES[engine] } : {}),
    }))
  }

  function updateConfig(key: string, value: unknown) {
    invalidateCloudflareTest()
    if (cloudflare && key === 'acceptedStatusRanges' && Array.isArray(value) && value.length > 0) {
      setExpectedStatusDraft(String(config['expectedStatus'] ?? 200))
      setShowExpectedStatusError(false)
    }
    setConfig((prev) => ({ ...prev, [key]: value }))
  }

  function validateExpectedStatus(): boolean {
    if (!cloudflare || !cloudflare.isAdmin || !endpointId || (Array.isArray(config['acceptedStatusRanges']) && config['acceptedStatusRanges'].length > 0)) return true
    if (validExpectedStatus(expectedStatusDraft)) return true
    setShowExpectedStatusError(true)
    expectedStatusRef.current?.focus()
    return false
  }

  function useExpectedStatus() {
    invalidateCloudflareTest()
    setConfig((prev) => {
      const { acceptedStatusRanges: _ranges, ...rest } = prev
      return rest
    })
  }

  function invalidateCloudflareTest() {
    if (!cloudflare) return
    testRevision.current += 1
    setTestResult(null)
  }

  /** Errors propagate so the webhook section can show why the token was not rotated. */
  async function handleResetToken() {
    if (!monitor) return
    setResettingToken(true)
    try {
      const updated = await api.post<{ webhookToken: string }>(`/admin/monitors/${monitor.id}/reset-token`, {})
      setWebhookToken(updated.webhookToken)
    } finally {
      setResettingToken(false)
    }
  }

  async function handleTest() {
    if (!isTestable) return
    if (cloudflare) {
      if (!validateExpectedStatus()) return
      const requestError = requestProblem()
      if (requestError) { setError(requestError); setSidePanel('request'); return }
      const problem = statusRangesProblem((config['acceptedStatusRanges'] as StatusRange[] | undefined) ?? [])
      if (problem) { setError(problem); setSidePanel('checks'); return }
      if (config['method'] === 'HEAD' && (config['keyword'] || ((config['assertions'] as HttpAssertion[] | undefined) ?? []).some(assertion => assertion.type === 'json'))) {
        setError('HEAD responses have no body. Remove the keyword and JSON checks or use GET.')
        setSidePanel('checks')
        return
      }
      setError('')
    }
    const revision = testRevision.current
    setTesting(true)
    setTestResult(null)
    try {
      // monitorId lets the server test with the stored value of a secret the form only shows masked.
      const result = cloudflare ? await cloudflare.test({ endpointId, expectedStatus: Number(config['expectedStatus'] ?? 200), advancedConfig: cloudflareConfig(), ...(initialCloudflareCheck ? { checkId: initialCloudflareCheck.id, checkVersion: initialCloudflareCheck.version } : {}) }) : await api.post<TestResult>('/admin/monitors/test', { type, config, timeoutMs, ...(isEdit ? { monitorId: monitor.id } : {}) })
      if (!cloudflare || revision === testRevision.current) setTestResult(result)
    } catch (err) {
      if (!cloudflare || revision === testRevision.current) setTestResult({ overall: 'error', steps: [{ label: 'Test request failed', status: 'error', detail: err instanceof Error ? err.message : String(err) }], totalMs: 0 })
    } finally {
      setTesting(false)
    }
  }

  /** Skipped when the links did not load: saving an empty list would wipe the ones the monitor already has. */
  async function saveActionLinks(monitorId: number) {
    if (availableActions === null || actionLinks === null) return
    if (!isEdit && actionLinks.length === 0) return
    await api.put(`/admin/actions/monitor/${monitorId}`, { actions: actionLinks })
  }

  function comparable(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(comparable).join(',')}]`
    if (value && typeof value === 'object') return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${comparable(item)}`).join(',')}}`
    return JSON.stringify(value) ?? 'null'
  }

  function cloudflareConfig(): Record<string, unknown> {
    const { expectedStatus: _expectedStatus, ...advanced } = config
    return { ...advanced, timeoutMs, attempts: retries }
  }

  function requestProblem(): string | null {
    if (!cloudflare) return null
    if (!cloudflare.monitorRequest && initialCloudflareCheck) {
      const previous = initialCloudflareCheck
      const previousAdvanced = { method: 'GET', ...previous.advancedConfig, timeoutMs: Number(previous.advancedConfig?.timeoutMs ?? (previous.advancedConfig == null ? 5000 : 10000)), attempts: Number(previous.advancedConfig?.attempts ?? 1) }
      if (endpointId === previous.endpointId && enabled === Boolean(previous.enabled) && intervalSecs === previous.intervalMinutes * 60 && Number(config['expectedStatus'] ?? 200) === previous.expectedStatus && comparable(cloudflareConfig()) === comparable(previousAdvanced)) return null
    }
    const method = String(config['method'] ?? 'GET').toUpperCase()
    const policy = cloudflare.endpoints.find(endpoint => endpoint.id === endpointId)?.requestPolicy
    const headers = (config['headers'] as Record<string, string> | undefined) ?? {}
    const refs = (config['vaultHeaders'] as Record<string, {vaultId: number; secretId: number}> | undefined) ?? {}
    const body = config['body'] as string | undefined
    if (method === 'POST' && !policy?.allowPost) return 'POST is unavailable for this destination.'
    if (method === 'POST' && retries !== 1) return 'POST checks require one attempt.'
    if (body !== undefined) {
      if (method !== 'POST') return 'Remove the request body or select POST.'
      if (new TextEncoder().encode(body).length > 16 * 1024) return 'The request body must be at most 16 KiB.'
      try { JSON.parse(body) } catch { return 'Enter a valid JSON request body.' }
    }
    const allowed = (name: string, names: string[] | undefined) => names?.some(item => item.toLowerCase() === name.toLowerCase())
    if (Object.keys(headers).some(name => !allowed(name, policy?.plaintextHeaders))) return 'Remove plaintext headers that are unavailable for this destination.'
    if (Object.keys(refs).some(name => !allowed(name, policy?.vaultHeaders))) return 'Remove Vault headers that are unavailable for this destination.'
    if (Object.values(refs).some(ref => !ref.vaultId || !ref.secretId)) return 'Select a Secure Value Vault secret for every Vault header.'
    if (config['auth'] && Object.keys(refs).some(name => name.toLowerCase() === 'authorization')) return 'Choose authentication or an Authorization Vault header.'
    const values = Object.values(headers)
    if (values.some(value => Array.from(value).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127))) return 'Header values cannot contain control characters.'
    const sizes = values.map(value => new TextEncoder().encode(value).length)
    if (sizes.some(size => size > 2048)) return 'Each header value must be at most 2 KiB.'
    if (sizes.reduce((total, size) => total + size, 0) > 8192) return 'Header values must total at most 8 KiB.'
    if (body !== undefined && Object.entries(headers).some(([name, value]) => name.toLowerCase() === 'content-type' && value.toLowerCase() !== 'application/json')) return 'A JSON body requires Content-Type application/json.'
    return null
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    // "Done" after webhook creation — just close and refresh
    if (type === 'webhook' && !isEdit && webhookToken) { onSaved(); return }

    setError('')
    if (cloudflare) {
      if (!validateExpectedStatus()) return
      setLoading(true)
      try {
        const advanced = cloudflareConfig()
        const requestError = requestProblem()
        if (requestError) { setSidePanel('request'); throw new Error(requestError) }
        const selectedAuth = advanced.auth as { type?: 'basic' | 'oauth2' | 'cas'; basic?: { vault?: { vaultId?: number; secretId?: number } }; oauth2?: { providerId?: string; scope?: string; vault?: { vaultId?: number; secretId?: number } }; cas?: { providerId?: string; vault?: { vaultId?: number; secretId?: number } } } | undefined
        if (selectedAuth?.type) {
          const settings = selectedAuth[selectedAuth.type]
          if (!settings?.vault?.vaultId || !settings.vault.secretId) { setSidePanel('auth'); throw new Error('Select a User / Password Vault secret.') }
          if (selectedAuth.type !== 'basic' && cloudflare.endpoints.find(endpoint => endpoint.id === endpointId)?.authProviders?.[selectedAuth.type]?.id !== (settings as { providerId?: string }).providerId) { setSidePanel('auth'); throw new Error('Authentication is unavailable for this destination.') }
          if (selectedAuth.type === 'oauth2' && selectedAuth.oauth2?.scope && (selectedAuth.oauth2.scope.length > 1024 || Array.from(selectedAuth.oauth2.scope).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127))) { setSidePanel('auth'); throw new Error('Scope must be at most 1024 characters without control characters.') }
          if (selectedAuth.type === 'cas' && (String(config['method'] ?? 'GET').toUpperCase() !== 'GET' || config['body'] !== undefined || Object.keys((config['headers'] as object | undefined) ?? {}).length || Object.keys((config['vaultHeaders'] as object | undefined) ?? {}).length)) { setSidePanel('auth'); throw new Error('CAS requires GET without custom headers or a request body.') }
        }
        const rangeProblem = statusRangesProblem((config['acceptedStatusRanges'] as StatusRange[] | undefined) ?? [])
        if (rangeProblem) { setSidePanel('checks'); throw new Error(rangeProblem) }
        if (cloudflare.isAdmin && !endpointId && (config['auth'] || config['headers'] || config['vaultHeaders'] || config['body'] || ((config['acceptedStatusRanges'] as StatusRange[] | undefined) ?? []).length || config['keyword'] || ((config['assertions'] as HttpAssertion[] | undefined) ?? []).length || config['degradedAboveMs'] !== undefined)) {
          throw new Error('Select an approved destination to save check settings.')
        }
        if (timeoutMs * retries > 10000) throw new Error('Timeout multiplied by attempts must not exceed 10,000 ms.')
        if (config['method'] === 'HEAD' && (config['keyword'] || ((config['assertions'] as HttpAssertion[] | undefined) ?? []).some(assertion => assertion.type === 'json'))) throw new Error('HEAD responses have no body. Remove the keyword and JSON checks or use GET.')
        const previous = initialCloudflareCheck
        if (previous && !endpointId) throw new Error('Select an approved destination for this check.')
        const previousAdvanced = { method: 'GET', ...previous?.advancedConfig, timeoutMs: Number(previous?.advancedConfig?.timeoutMs ?? (previous?.advancedConfig == null ? 5000 : 10000)), attempts: Number(previous?.advancedConfig?.attempts ?? 1) }
        const advancedUnchanged = comparable(advanced) === comparable(previousAdvanced)
        const basicUnchanged = previous && endpointId === previous.endpointId && enabled === Boolean(previous.enabled) && intervalSecs === previous.intervalMinutes * 60 && Number(config['expectedStatus'] ?? 200) === previous.expectedStatus
        if (previous?.advancedConfigInvalid && !(basicUnchanged && advancedUnchanged)) throw new Error('Check settings are invalid. Contact an administrator to review the configuration.')
        const check = cloudflare.isAdmin && endpointId && !(basicUnchanged && advancedUnchanged) ? { ...(previous ? { id: previous.id, version: previous.version } : {}), endpointId, enabled, intervalMinutes: intervalSecs / 60, expectedStatus: Number(config['expectedStatus'] ?? 200), advancedConfig: previous && advancedUnchanged ? previous.advancedConfig ?? null : advanced } : undefined
        const channelIds = [...selectedAlertChannelIds]
        const alertsChanged = cloudflare.monitorAlerts && comparable([...channelIds].sort()) !== comparable([...initialAlertChannelIds].sort())
        const dependsOnIds = [...selectedDependsOnIds]
        const dependenciesChanged = cloudflare.monitorDependencies && comparable([...dependsOnIds].sort((a, b) => a - b)) !== comparable([...initialDependsOnIds].sort((a, b) => a - b))
        await cloudflare.save({ name, manualStatus, position, tags, ...(dependenciesChanged ? { dependsOnIds } : {}), ...(alertsChanged ? { channelIds, ...(isEdit ? { expectedChannelIds: initialAlertChannelIds } : {}) } : {}), ...(check ? { check } : {}) })
        onSaved()
      } catch (err) { setError(err instanceof Error ? err.message : 'Save failed') } finally { setLoading(false) }
      return
    }
    if (isDatabaseType(type) && !hasDatabaseCredentials(config)) {
      setSidePanel('credentials')
      setError(config['mode'] === 'connectionString' ? 'Choose the Vault secret that holds the connection string.' : 'Enter the database user and password, or choose a secret from Vault.')
      return
    }
    const linkProblem = actionLinkProblem(actionLinks)
    if (linkProblem) {
      setSidePanel('actions')
      setError(linkProblem)
      return
    }
    setLoading(true)
    try {
      const body = { name, type, intervalSecs, timeoutMs, retries, failureThreshold, recoveryThreshold, ...autoIncident, ...latencyAlert, ...(supportsLatencyAlert(type) ? {} : { latencyAlertFactor: null }), config, tags, group: group.trim() || null }
      if (isEdit) {
        await api.patch(`/admin/monitors/${monitor.id}`, body)
        await api.put(`/admin/notifications/monitor/${monitor.id}/channels`, { channelIds: [...selectedChannelIds] })
        await api.put(`/admin/monitors/${monitor.id}/dependencies`, { dependsOnIds: [...selectedDependsOnIds] })
        await saveActionLinks(monitor.id)
      } else {
        const created = await api.post<{ id: number; webhookToken?: string | null }>('/admin/monitors', body)
        if (created.webhookToken) setWebhookToken(created.webhookToken)
        await api.put(`/admin/notifications/monitor/${created.id}/channels`, { channelIds: [...selectedChannelIds] })
        await api.put(`/admin/monitors/${created.id}/dependencies`, { dependsOnIds: [...selectedDependsOnIds] })
        await saveActionLinks(created.id)
        if (created.webhookToken) setWebhookToken(created.webhookToken)
        if (type !== 'webhook') { onSaved(); return }
        // webhook: stay open so user can copy the URL before closing
        setLoading(false)
        return
      }
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setLoading(false)
    }
  }

  const auth = readAuth(config)
  const authType = auth.type ?? 'none'
  const headerCount = Object.keys((config['headers'] as Record<string, string> | undefined) ?? {}).length
  const assertions = (config['assertions'] as HttpAssertion[] | undefined) ?? []
  const degradedAboveMs = config['degradedAboveMs'] as number | undefined
  const keyword = (config['keyword'] as string | undefined) ?? ''
  const checkCount = assertions.length + (degradedAboveMs !== undefined ? 1 : 0) + (keyword ? 1 : 0)
  const vaultPicker = { vaults, secretsByVault, onLoadSecrets: loadSecrets }
  const isTestable = type !== 'webhook'
  const webhookCreated = type === 'webhook' && !isEdit && !!webhookToken

  const sideTabs: SideTab<SidePanelKey>[] = cloudflare ? (cloudflare.isAdmin ? [{ key: 'checks', badge: checkCount > 0 ? String(checkCount) : null }] : []) : [
    ...(usesCredentials(type) ? [
      { key: 'credentials' as const, badge: isDatabaseType(type) ? (hasDatabaseCredentials(config) ? '✓' : '!') : (hasAccountCredentials(config) ? '✓' : null) },
    ] : []),
    ...(type === 'https' ? [
      { key: 'auth' as const,    badge: authType !== 'none' ? authType.slice(0, 1).toUpperCase() : null },
      { key: 'request' as const, badge: headerCount > 0 ? String(headerCount) : null },
      { key: 'checks' as const,  badge: checkCount > 0 ? String(checkCount) : null },
    ] : []),
    { key: 'tags',         badge: tags.length > 0 ? String(tags.length) : null },
    { key: 'channels',     badge: selectedChannelIds.size > 0 ? String(selectedChannelIds.size) : null },
    ...(availableActions !== null && actionLinks !== null ? [{ key: 'actions' as const, badge: actionLinks.length > 0 ? String(actionLinks.length) : null }] : []),
    { key: 'dependencies', badge: selectedDependsOnIds.size > 0 ? String(selectedDependsOnIds.size) : null },
    { key: 'incident',     badge: autoIncident.autoIncidentMinutes !== null ? String(autoIncident.autoIncidentMinutes) : null },
    // Only a type whose response time is the time a service took to answer has something to compare.
    ...(supportsLatencyAlert(type) ? [{ key: 'latency' as const, badge: latencyAlert.latencyAlertFactor !== null ? `${latencyAlert.latencyAlertFactor}×` : null }] : []),
  ]

  return (
    <ModalShell align="top" onClose={onClose} label={isEdit ? 'Edit Monitor' : 'New Monitor'}>
      <div
        className="rounded-2xl my-8 flex flex-col lg:flex-row"
        style={{
          width: sidePanel ? 'min(1024px, calc(100vw - 32px))' : 'min(604px, calc(100vw - 32px))',
          background: 'var(--m3-surface-container-low)',
          border: '1px solid var(--m3-outline-variant)',
          transition: 'width 0.2s ease',
        }}
      >
      <div className={`flex-none min-w-0 w-full ${sidePanel ? 'lg:w-[560px]' : 'lg:w-[calc(100%-44px)]'}`}>
        {/* Header */}
        <ModalHeader icon="radio_button_checked" title={isEdit ? 'Edit Monitor' : 'New Monitor'} onClose={onClose} />

        {cloudflare?.statusUnavailable && <div className="p-6"><Alert tone="error">{cloudflare.alertSettingsUnavailable ? 'Alert channels are unavailable. Your draft is preserved.' : cloudflare.settingsUnavailable ? 'Check settings are unavailable. Your draft is preserved.' : 'Monitor status is unavailable. Your draft is preserved while the latest status is loaded.'}</Alert>{cloudflare.retrySettings && <button type="button" className="btn btn-secondary mt-2" onClick={cloudflare.retrySettings}>{cloudflare.alertSettingsUnavailable ? 'Retry alert channels' : 'Retry check settings'}</button>}</div>}
        <form onSubmit={handleSubmit} style={{ display: cloudflare?.statusUnavailable ? 'none' : undefined }}>
        <div className="p-6 space-y-4">
          {error && <Alert tone="error">{error}</Alert>}

          <Field label="Name">
            <input value={name} onChange={(e) => setName(e.target.value)} required className="input-sig" placeholder="My Service" />
          </Field>

          {!cloudflare && <Field label="Group">
            {({ id }) => <GroupCombobox id={id} value={group} groups={allGroups} onChange={setGroup} />}
          </Field>}


          {(!cloudflare || cloudflare.isAdmin) && <MonitorTypePicker value={type} onChange={handleTypeChange} allowedTypes={cloudflare ? ['https'] : undefined} />}

          {cloudflare ? <>
            <details><summary>Service settings</summary>
              <Field label="Manual health"><select value={manualStatus} onChange={e => setManualStatus(e.target.value)} className="input-sig"><option value="operational">Operational</option><option value="degraded">Degraded</option><option value="down">Down</option></select></Field>
              <Field label="Order"><input type="number" min={0} value={position} onChange={e => setPosition(Number(e.target.value))} className="input-sig" /></Field>
            </details>
            {cloudflare.check?.advancedConfigInvalid && <Alert tone="error">Check settings are invalid. Contact an administrator to review the configuration.</Alert>}
            {cloudflare.isAdmin && <>
              <Field label="Approved destination"><select value={endpointId} onChange={e => { invalidateCloudflareTest(); setEndpointId(e.target.value); if (e.target.value !== endpointId) setConfig(previous => ({ ...previous, auth: undefined })) }} className="input-sig"><option value="">No check</option>{cloudflare.endpoints.map(endpoint => <option key={endpoint.id} value={endpoint.id}>{endpoint.name}</option>)}</select></Field>
              {endpointId && <>
                <div className="grid grid-cols-2 gap-3"><Field label="Method"><select value={String(config['method'] ?? 'GET')} onChange={e => updateConfig('method', e.target.value)} className="input-sig"><option>GET</option><option>HEAD</option>{(cloudflare.monitorRequest && cloudflare.endpoints.find(endpoint => endpoint.id === endpointId)?.requestPolicy?.allowPost || config['method'] === 'POST') && <option>POST</option>}</select></Field>
                <Field label="Expected status" hint="Default: 200. Enter a whole number from 100 to 599." error={showExpectedStatusError ? 'Enter a whole number from 100 to 599.' : undefined}><input ref={expectedStatusRef} type="text" inputMode="numeric" aria-required={!(Array.isArray(config['acceptedStatusRanges']) && config['acceptedStatusRanges'].length > 0)} disabled={Array.isArray(config['acceptedStatusRanges']) && config['acceptedStatusRanges'].length > 0} value={expectedStatusDraft} onChange={e => { const value = e.target.value; setExpectedStatusDraft(value); setShowExpectedStatusError(false); invalidateCloudflareTest(); if (validExpectedStatus(value)) updateConfig('expectedStatus', Number(value)) }} onBlur={() => { if (!validExpectedStatus(expectedStatusDraft)) setShowExpectedStatusError(true) }} className="input-sig" /></Field></div>
                {Array.isArray(config['acceptedStatusRanges']) && config['acceptedStatusRanges'].length > 0 && <div className="text-sm space-y-2">
                  <p>This check accepts status ranges: {config['acceptedStatusRanges'].map((range: { min: number; max: number }) => `${range.min}–${range.max}`).join(', ')}. The expected status is not used while these ranges are configured.</p>
                  <button type="button" className="btn btn-secondary" onClick={useExpectedStatus}>Use a single expected status</button>
                </div>}
                <label><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} /> Enabled</label>
              </>}
            </>}
            {cloudflare.history}
          </> : <MonitorTypeConfigFields
            type={type} config={config} updateConfig={updateConfig} onEngineChange={handleEngineChange}
            webhook={{ token: webhookToken, canReset: isEdit, resetting: resettingToken, onReset: handleResetToken }} />}

          <div style={{ borderTop: '1px solid var(--m3-outline-variant)' }} />

          {(!cloudflare || (cloudflare.isAdmin && endpointId)) && <ScheduleSection
            cloudflare={!!cloudflare}
            values={{ intervalSecs, timeoutMs, retries, failureThreshold, recoveryThreshold }}
            onChange={(p) => {
              if (p.intervalSecs !== undefined) setIntervalSecs(p.intervalSecs)
              if (p.timeoutMs !== undefined) { invalidateCloudflareTest(); setTimeoutMs(p.timeoutMs) }
              if (p.retries !== undefined) { invalidateCloudflareTest(); setRetries(p.retries) }
              if (p.failureThreshold !== undefined) setFailureThreshold(p.failureThreshold)
              if (p.recoveryThreshold !== undefined) setRecoveryThreshold(p.recoveryThreshold)
            }}
          />}

          {/* ── Test result panel ─────────────────────────────────────────── */}
          {testResult && <TestResultPanel result={testResult} />}

        </div>

        <ModalFooter
          start={<>
            {isEdit && !cloudflare && (
              <button type="button" onClick={() => setShowYaml(true)} title="The saved monitor as YAML" className="btn btn-secondary">
                <span className="material-symbols-outlined" aria-hidden="true">data_object</span>
                YAML
              </button>
            )}
            {isTestable && (!cloudflare || (cloudflare.isAdmin && endpointId)) && (
              <button type="button" onClick={handleTest} disabled={testing || loading} className="btn btn-outline">
                {testing
                  ? <><span className="material-symbols-outlined animate-spin" aria-hidden="true">progress_activity</span> Testing…</>
                  : <><span className="material-symbols-outlined" aria-hidden="true">play_arrow</span> Test</>
                }
              </button>
            )}
          </>}
        >
          <button type="button" onClick={onClose} className="btn btn-secondary">
            {webhookCreated ? 'Close' : 'Cancel'}
          </button>
          <button type="submit" disabled={loading} className="btn btn-primary">
            {loading ? 'Saving…' : webhookCreated ? 'Done' : isEdit ? 'Save Changes' : 'Create Monitor'}
          </button>
        </ModalFooter>
        </form>
      </div>{/* inner scrollable column */}

      {/* ── Side panel ─────────────────────────────────────────────────── */}
      <SidePanelFrame meta={PANEL_META[sidePanel ?? 'tags']} layout="responsive" className={!sidePanel || cloudflare?.statusUnavailable ? 'hidden' : undefined}>
          {sidePanel === 'request' && (cloudflare ? <CloudflareRequestSection config={config} updateConfig={updateConfig} policy={cloudflare.endpoints.find(endpoint => endpoint.id === endpointId)?.requestPolicy} vaultPicker={vaultPicker} vaultReady={!!cloudflare.monitorAuth} vaultError={vaultError} /> : <RequestSection config={config} updateConfig={updateConfig} />)}
          {sidePanel === 'checks' && (
            <>
            {cloudflare && <StatusRangesFields ranges={(config['acceptedStatusRanges'] as StatusRange[] | undefined) ?? []} onChange={ranges => updateConfig('acceptedStatusRanges', ranges.length ? ranges : undefined)} />}
            {cloudflare && <p className="text-xs">HEAD responses have no body, so keyword and JSON checks require GET or POST. Redirects are not followed.</p>}
            <HttpAssertionsFields
              keyword={keyword}
              onKeywordChange={(value) => updateConfig('keyword', value)}
              assertions={assertions}
              degradedAboveMs={degradedAboveMs}
              onAssertionsChange={(list) => updateConfig('assertions', list.length > 0 ? list : undefined)}
              onDegradedAboveMsChange={(ms) => updateConfig('degradedAboveMs', ms)}
              followsRedirects={!cloudflare}
            />
            </>
          )}
          {sidePanel === 'credentials' && <CredentialsSection config={config} updateConfig={updateConfig} vaultPicker={vaultPicker} userKey={isDatabaseType(type) ? 'user' : 'username'} />}
          {sidePanel === 'auth' && <AuthSection auth={auth} onChange={(next) => updateConfig('auth', cloudflare && next.type === 'none' ? undefined : next)} vaultPicker={vaultPicker} cloudflare={!!cloudflare} vaultError={vaultError} authProviders={cloudflare?.endpoints.find(endpoint => endpoint.id === endpointId)?.authProviders} />}
          <div className={sidePanel === 'tags' ? undefined : 'hidden'}><TagsSection tags={tags} allTags={allTags} onChange={setTags} limits={cloudflare ? { count: 20, labelLength: 40 } : undefined} /></div>
          {sidePanel === 'channels' && (cloudflare ? <>
            <p className="text-xs">Alerts are sent when an HTTP check runs and its status changes.</p>
            <ChannelsSection channels={cloudflare.alertChannels ?? []} selected={selectedAlertChannelIds} onChange={setSelectedAlertChannelIds} />
            {initialAlertChannelIds.filter(id => !(cloudflare.alertChannels ?? []).some(channel => channel.id === id) && selectedAlertChannelIds.has(id)).map(id => <p key={id} role="alert">A selected channel is unavailable. <button type="button" className="underline" onClick={() => setSelectedAlertChannelIds(prev => { const next = new Set(prev); next.delete(id); return next })}>Remove unavailable channel</button></p>)}
          </> : <ChannelsSection channels={channels} selected={selectedChannelIds} onChange={setSelectedChannelIds} />)}
          {cloudflare?.monitorActions && <div className={sidePanel === 'actions' ? undefined : 'hidden'}>{cloudflare.actionsPanel}</div>}
          {!cloudflare && sidePanel === 'actions' && availableActions !== null && actionLinks !== null && (
            <ActionsSection actions={availableActions} links={actionLinks} onChange={setActionLinks} />
          )}
          {sidePanel === 'dependencies' && <>
            <DependenciesSection
              monitors={(cloudflare ? cloudflare.dependencyMonitors ?? [] : allMonitors).filter((m) => m.id !== monitor?.id)}
              selected={selectedDependsOnIds}
              onChange={setSelectedDependsOnIds}
              cloudflare={!!cloudflare}
            />
            {cloudflare && [...selectedDependsOnIds].filter(id => !(cloudflare.dependencyMonitors ?? []).some(item => item.id === id)).map(id => <p key={id} role="alert">A selected dependency is unavailable. <button type="button" className="underline" onClick={() => setSelectedDependsOnIds(prev => { const next = new Set(prev); next.delete(id); return next })}>Remove unavailable dependency</button></p>)}
          </>}
          {sidePanel === 'incident' && (
            <AutoIncidentSection values={autoIncident} onChange={(p) => setAutoIncident((prev) => ({ ...prev, ...p }))} />
          )}
          {sidePanel === 'latency' && (
            <LatencyAlertSection values={latencyAlert} onChange={(p) => setLatencyAlert((prev) => ({ ...prev, ...p }))} baselineMs={monitor?.latencyBaselineP95 ?? null} />
          )}
      </SidePanelFrame>

      {/* ── Vertical tab strip ──────────────────────────────────────────── */}
      {cloudflare
        ? <CloudflareSideTabStrip meta={PANEL_META} active={sidePanel} onToggle={setSidePanel} canEditChecks={cloudflare.isAdmin} canEditAuth={cloudflare.isAdmin && !!cloudflare.monitorAuth} canEditRequest={cloudflare.isAdmin && !!cloudflare.monitorRequest} canEditAlerts={cloudflare.isAdmin && !!cloudflare.monitorAlerts} canEditActions={cloudflare.isAdmin && !!cloudflare.monitorActions} canEditDependencies={cloudflare.isAdmin && !!cloudflare.monitorDependencies} dependencyCount={selectedDependsOnIds.size} checkCount={checkCount} tagCount={tags.length} alertCount={selectedAlertChannelIds.size} className={cloudflare.statusUnavailable ? 'hidden' : undefined} />
        : <SideTabStrip tabs={sideTabs} meta={PANEL_META} active={sidePanel} onToggle={setSidePanel} layout="responsive" />}

      </div>{/* outer flex row */}
      {showYaml && monitor && <YamlViewModal kind="Monitor" objectKey={monitor.key} title={monitor.name} onClose={() => setShowYaml(false)} />}
    </ModalShell>
  )
}
