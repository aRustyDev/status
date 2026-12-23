import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createBranchConfigs, deployBranchWorkers } from './branch-workers.mjs'
import { installation } from './installation.mjs'
import { createFixtureSchedulingConfigs } from './fixture-scheduling-config.mjs'
import { isolatedFallbackSettings, settingsForFixture } from './fixture-policy.mjs'

const settings = { d1DatabaseId: 'id', d1DatabaseName: 'db', accessTeamDomain: 'access', accessAud: 'aud', previewBrowserOrigin: 'https://stage.example', previewBrowserClientId: 'browser.access', endpoints: '[]', apiVars: { SUBSCRIBERS_READY: 'true' } }
const selector = 'branch-' + 'a'.repeat(24)
const sha = 'b'.repeat(40)

test('creates a private release stack with the selected database and disabled schedules', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'branch-workers-test-'))
  try {
    const { names, order } = createBranchConfigs({ settings, selector, sha, branchDir: '/feature', dir })
    assert.equal(order.at(-1), 'gateway')
    assert.equal(new Set(Object.values(names)).size, order.length)
    for (const name of order) {
      const config = JSON.parse(readFileSync(path.join(dir, `${name}.json`)))
      if (['api', 'statusApi', 'monitoring'].includes(name)) {
        assert.equal(config.vars.DEPLOYMENT_ENVIRONMENT, 'staging')
        assert.equal(config.vars.PREVIEW_BROWSER_ORIGIN, 'https://stage.example')
        assert.equal(config.vars.PREVIEW_BROWSER_CLIENT_ID, 'browser.access')
      }
      assert.equal(config.workers_dev, false)
      assert.equal(config.preview_urls, false)
      assert.ok(names[name].length <= 63)
      if (config.d1_databases) assert.equal(config.d1_databases[0].database_id, 'id')
      assert.deepEqual(config.triggers?.crons ?? [], [])
    }
    const api = JSON.parse(readFileSync(path.join(dir, 'api.json')))
    assert.equal(api.vars.SUBSCRIBERS_READY, 'false')
    assert.equal(api.vars.SUBSCRIBER_EMAIL_READY, 'false')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('ordinary schema previews ignore inherited delivery settings and shared bindings', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'schema-delivery-off-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const inheritedVars = { EMAIL_READY: 'true', CHANNELS_READY: 'true', ACTIONS_READY: 'true', CHANNEL_ENDPOINTS: '[{}]', ACTION_ENDPOINTS: '[{}]' }
  const inherited = {
    ...settings,
    endpoints: '[{}]',
    apiVars: { ...inheritedVars },
    probeVars: { ...inheritedVars },
    extraServices: { probe: [{ binding: 'CAS_PROBE', service: 'status-cas-probe-staging' }] },
    vpcServices: [{ binding: 'GRAFANA_HEALTH', service_id: 'shared' }],
    resourceBindings: { api: { send_email: [{ name: 'EMAIL' }] } },
  }
  const schema = createBranchConfigs({ settings: { ...inherited, previewEnvironment: 'schema' }, selector, sha, branchDir: '/feature', dir })
  const read = id => JSON.parse(readFileSync(path.join(dir, `${id}.json`)))
  assert.equal(schema.order.length, 7)
  for (const id of schema.order) {
    const config = read(id)
    assert.deepEqual(config.triggers.crons, [])
    assert.equal(config.send_email, undefined)
    assert.equal(config.vpc_services, undefined)
    assert.ok(config.services.every(service => Object.values(schema.names).includes(service.service)))
    for (const name of ['EMAIL_READY', 'CHANNELS_READY', 'ACTIONS_READY', 'SUBSCRIBERS_READY', 'SUBSCRIBER_EMAIL_READY']) assert.equal(config.vars[name], 'false')
    for (const name of ['ENDPOINTS', 'CHANNEL_ENDPOINTS', 'ACTION_ENDPOINTS']) assert.equal(config.vars[name], '[]')
  }
  assert.equal(read('api').vars.ACCESS_AUD, settings.accessAud)
  assert.equal(read('api').d1_databases[0].database_id, settings.d1DatabaseId)
  for (const previewEnvironment of ['dev', 'stage']) {
    createBranchConfigs({ settings: { ...inherited, previewEnvironment }, selector, sha, branchDir: '/feature', dir })
    assert.equal(read('api').vars.EMAIL_READY, 'true')
    assert.deepEqual(read('api').send_email, inherited.resourceBindings.api.send_email)
    assert.deepEqual(read('probe').vpc_services, inherited.vpcServices)
    assert.deepEqual(read('probe').services, inherited.extraServices.probe)
  }
})

test('stale fixture fallback creates a side-effect-free stack with no shared bindings', () => {
  const dir=mkdtempSync(path.join(tmpdir(),'branch-fallback-test-'))
  try {
    const unsafe={...settings,previewEnvironment:'schema',endpoints:'shared',apiVars:{ACTIONS_READY:'true',SUBSCRIBERS_READY:'true',EMAIL_READY:'true'},extraServices:{api:[{binding:'GATUS',service:'shared-stage'}]},resourceBindings:{api:{send_email:[{name:'EMAIL'}],r2_buckets:[{binding:'R2',bucket_name:'shared'}]}},vpcServices:[{binding:'VPC',service_id:'shared'}]}
    const safe=isolatedFallbackSettings(unsafe)
    const {names,order}=createBranchConfigs({settings:safe,selector,sha,branchDir:'/feature',dir})
    for(const id of order){
      const config=JSON.parse(readFileSync(path.join(dir,`${id}.json`)))
      assert.equal(config.send_email,undefined)
      assert.equal(config.r2_buckets,undefined)
      assert.ok(!(config.vpc_services||[]).length)
      assert.ok((config.services||[]).every(service=>Object.values(names).includes(service.service)))
      assert.deepEqual(config.triggers.crons,[])
      assert.ok(!Object.entries(config.vars||{}).some(([key,value])=>key.endsWith('_READY')&&value==='true'))
    }
    const api=JSON.parse(readFileSync(path.join(dir,'api.json')))
    assert.equal(api.vars.ENDPOINTS,'[]')
  } finally {rmSync(dir,{recursive:true,force:true})}
})

test('runs every dry run before deployment and stops after a secret failure', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'branch-workers-test-'))
  const events = []
  try {
    await assert.rejects(deployBranchWorkers({ settings, selector, sha, branchDir: '/feature', dir,
      run: async args => events.push(args.includes('--dry-run') ? 'dry' : 'deploy'),
      installSecrets: async name => { events.push(`secret:${name}`); throw new Error('secret failed') },
    }), /secret failed/)
    assert.deepEqual(events.slice(0, 7), Array(7).fill('dry'))
    assert.deepEqual(events.slice(7), ['deploy', 'secret:probe'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('isolated fixtures use only release-owned Workers and the owned database', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'branch-workers-test-'))
  try {
    const app=installation(),ref='refs/heads/schema/fixture', select=`branch-${app.branchKey(ref)}`,stem=app.workerStem(select,sha)
    const scheduling=createFixtureSchedulingConfigs({ref,selector:select,sha,database:{id:'id',name:app.schemaStem(ref,sha)+'-upgrade',owned:true},inventoryDatabase:{id:'inventory',name:'inventory'},sharedDatabaseIds:['dev','stage','prod'],flagshipAppId:'flagship',runtimeDir:'/trusted/runtime',probeName:`${stem}-probe`,dir,expiresAt:Date.now()+60000})
    // Schema snapshots may inherit shared service and resource bindings. The
    // fixture controller must strip these before adding its trusted bindings.
    const snapshotSettings = { ...settings, endpoints:'shared', extraServices:{probe:[{binding:'GATUS',service:'shared'}]}, resourceBindings:{api:{send_email:[{name:'EMAIL'}]},probe:{r2_buckets:[{binding:'SHARED',bucket_name:'shared'}]}}, vpcServices:[{binding:'SHARED',service_id:'shared'}], apiVars:{ACTIONS_READY:'true',EMAIL_READY:'true'}, statusApiVars:{EMAIL_READY:'true'},monitoringVars:{MONITOR_AUTH_READY:'true'},probeVars:{ACTIONS_READY:'true'} }
    const fixtureSettings = { ...settingsForFixture(snapshotSettings,{enabled:true}), databaseOwned: true, isolatedFixture: { source: '/trusted/fixture.mjs', casSource: '/feature/workers/cas.mjs',expiresAt:Number(scheduling.configs.fence.vars.PREVIEW_FIXTURE_EXPIRES_AT),wrappers:{fixture:path.join(dir,'trusted-fixture.mjs')} },internalScheduling:scheduling }
    const { names, order } = createBranchConfigs({ settings: fixtureSettings, selector:select, sha, branchDir: '/feature', dir })
    for (const id of order) {
      const config=JSON.parse(readFileSync(path.join(dir,`${id}.json`)))
      assert.equal(config.send_email,undefined)
      assert.equal(config.r2_buckets,undefined)
      assert.ok(!(config.vpc_services||[]).length)
      assert.ok((config.services||[]).every(service=>Object.values(names).includes(service.service)))
    }
    assert.deepEqual(order.slice(0, 4), ['fence', 'fixture', 'cas', 'probe'])
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'cas.json'))).observability,
      { enabled: false, logs: { enabled: false }, traces: { enabled: false } })
    for (const id of ['fixture', 'cas']) {
      const config = JSON.parse(readFileSync(path.join(dir, `${id}.json`)))
      assert.equal(config.name, names[id])
      assert.equal(config.workers_dev, false)
      assert.equal(config.preview_urls, false)
      assert.deepEqual(config.triggers.crons, [])
      assert.equal(config.d1_databases[0].database_id, settings.d1DatabaseId)
      assert.equal(config.routes, undefined)
    }
    const probe = JSON.parse(readFileSync(path.join(dir, 'probe.json')))
    const api = JSON.parse(readFileSync(path.join(dir, 'api.json')))
    assert.deepEqual(probe.services.filter(s => ['PREVIEW_FIXTURE', 'CAS_PROBE'].includes(s.binding)), [{ binding: 'PREVIEW_FIXTURE', service: names.fixture }, { binding: 'CAS_PROBE', service: names.cas }])
    assert.equal(api.vars.ACTIONS_READY, 'true')
    assert.equal(api.vars.ACCESS_TEAM_DOMAIN,'access')
    assert.equal(api.vars.ACCESS_AUD,'aud')
    assert.equal(JSON.parse(api.vars.ACTION_ENDPOINTS)[0].serviceId, names.fixture)
    assert.equal(JSON.parse(api.vars.ENDPOINTS)[1].authProviders.cas.url, 'https://preview-fixture.invalid/cas/v1/tickets')
    assert.equal(api.vars.OAUTH2_PROVIDERS, undefined)
    assert.equal(api.vars.MONITOR_OAUTH2_READY, undefined)
    const oauthSettings = { ...fixtureSettings, isolatedFixture: {...fixtureSettings.isolatedFixture, oauth2:true} }
    createBranchConfigs({ settings:oauthSettings, selector:select, sha, branchDir:'/feature', dir })
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'cas.json'))).observability,
      { enabled: false, logs: { enabled: false }, traces: { enabled: false } })
    for (const id of ['api', 'statusApi', 'monitoring', 'probe', 'cas']) {
      const config = JSON.parse(readFileSync(path.join(dir, `${id}.json`)))
      assert.equal(JSON.parse(config.vars.OAUTH2_PROVIDERS)[0].serviceId, names.fixture)
      assert.equal(JSON.parse(config.vars.ENDPOINTS).at(-1).authProviders.oauth2.providerRef, 'preview-oauth2-provider')
      assert.equal(config.vars.MONITOR_AUTH_READY, 'true')
      assert.equal(config.vars.MONITOR_OAUTH2_READY, 'true')
      assert.ok(config.services.some(service => service.binding === 'PREVIEW_FIXTURE' && service.service === names.fixture))
    }
    assert.throws(() => createBranchConfigs({ settings:{...fixtureSettings,isolatedFixture:{...fixtureSettings.isolatedFixture,oauth2:'true'}}, selector:select, sha, branchDir:'/feature', dir }), /fixture source/)
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir,'fixture.json'))).services,[{binding:'PREVIEW_FENCE',service:names.fence}])
    assert.throws(() => createBranchConfigs({ settings: { ...fixtureSettings, databaseOwned: false }, selector:select, sha, branchDir: '/feature', dir }), /owned database/)
    assert.throws(() => createBranchConfigs({ settings: { ...fixtureSettings, isolatedFixture: { ...fixtureSettings.isolatedFixture, casSource: '/other/cas.mjs' } }, selector:select, sha, branchDir: '/feature', dir }), /feature artifact/)
    assert.throws(() => createBranchConfigs({ settings: { ...fixtureSettings, extraServices: { api: [{ binding: 'EVIL', service: 'shared' }] } }, selector:select, sha, branchDir: '/feature', dir }), /external services/)
    assert.throws(() => createBranchConfigs({ settings: { ...fixtureSettings, resourceBindings: { api: { r2_buckets: [] } } }, selector:select, sha, branchDir: '/feature', dir }), /shared resources/)
    assert.throws(() => createBranchConfigs({ settings: { ...fixtureSettings, resourceBindings: { api: { send_email: [] } } }, selector:select, sha, branchDir: '/feature', dir }), /shared resources/)
    assert.throws(() => createBranchConfigs({ settings: fixtureSettings, selector:select, sha, branchDir: '/feature', dir, subscriber: { sender:'a@example.test', recipient:'b@example.test' }, appId:'flagship' }), /mutually exclusive/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('installs isolated CAS secrets but no fixture secrets', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'branch-workers-test-'))
  const installed = []
  try {
    const app=installation(),ref='refs/heads/schema/fixture',select=`branch-${app.branchKey(ref)}`,stem=app.workerStem(select,sha)
    const scheduling=createFixtureSchedulingConfigs({ref,selector:select,sha,database:{id:'id',name:app.schemaStem(ref,sha)+'-upgrade',owned:true},inventoryDatabase:{id:'inventory',name:'inventory'},sharedDatabaseIds:['dev','stage','prod'],flagshipAppId:'flagship',runtimeDir:'/trusted/runtime',probeName:`${stem}-probe`,dir,expiresAt:Date.now()+60000})
    await deployBranchWorkers({ settings: { ...settings, databaseOwned: true, isolatedFixture: { source: '/trusted/fixture.mjs', casSource: '/feature/workers/cas.mjs',expiresAt:Number(scheduling.configs.fence.vars.PREVIEW_FIXTURE_EXPIRES_AT),wrappers:{fixture:path.join(dir,'trusted-fixture.mjs')} },internalScheduling:scheduling }, selector:select, sha, branchDir: '/feature', dir,
      run: async () => {}, installSecrets: async (component, name) => installed.push([component, name]),
    })
    assert.equal(installed.some(([component]) => component === 'fixture'), false)
    assert.equal(installed.filter(([component]) => component === 'cas').length, 1)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('owned scheduled fixtures deploy their fence first and scheduler last without exposing control D1', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'branch-workers-test-'))
  const app = installation(), ref = 'refs/heads/feat/scheduled', select = `branch-${app.branchKey(ref)}`, stem = app.workerStem(select, sha)
  const scheduling = createFixtureSchedulingConfigs({ ref, selector: select, sha, database: { id: 'id', name: app.schemaStem(ref,sha)+'-upgrade', owned: true }, inventoryDatabase: { id: 'inventory', name: 'inventory' }, sharedDatabaseIds: ['dev','stage','prod'], flagshipAppId: 'flagship', runtimeDir: '/trusted/runtime', probeName: `${stem}-probe`, dir, expiresAt:Date.now()+60000 })
  const fixtureSettings = { ...settings, databaseOwned: true, isolatedFixture: { source: '/trusted/fixture.mjs', probe:true, expiresAt:Number(scheduling.configs.fence.vars.PREVIEW_FIXTURE_EXPIRES_AT), wrappers:{fixture:path.join(dir,'trusted-fixture.mjs'),probe:path.join(dir,'trusted-probe.mjs'),probeScheduler:path.join(dir,'trusted-probeScheduler.mjs')} }, internalScheduling: { names: scheduling.names, configs: scheduling.configs } }
  try {
    const { names, order } = createBranchConfigs({ settings: fixtureSettings, selector: select, sha, branchDir: '/feature', dir })
    assert.equal(order[0], 'fence')
    assert.equal(order.at(-1), 'probeScheduler')
    assert.ok(order.indexOf('probeScheduler') > order.indexOf('probe'))
    assert.equal(names.fence, `${stem}-fence`)
    assert.equal(names.probeScheduler, `${stem}-probe-scheduler`)
    for (const id of Object.keys(app.manifest.components)) {
      const config = JSON.parse(readFileSync(path.join(dir, `${id}.json`)))
      assert.ok(!(config.d1_databases || []).some(d => d.database_id === 'inventory' || d.binding === 'INVENTORY'))
      assert.deepEqual(config.triggers.crons, [])
    }
    const installed=[]
    await deployBranchWorkers({ settings: fixtureSettings, selector: select, sha, branchDir: '/feature', dir, run: async () => {}, installSecrets: async id => installed.push(id) })
    assert.equal(installed.includes('fence'), false)
    assert.equal(installed.includes('fixture'), false)
    assert.equal(installed.at(-1), 'probeScheduler')
    assert.throws(() => createBranchConfigs({ settings: { ...fixtureSettings, isolatedFixture: undefined }, selector: select, sha, branchDir: '/feature', dir }), /isolated fixture/)
    assert.throws(() => createBranchConfigs({ settings: { ...fixtureSettings, internalScheduling: { ...fixtureSettings.internalScheduling, names: { ...scheduling.names, fence: 'shared-worker' } } }, selector: select, sha, branchDir: '/feature', dir }), /scheduled Worker names/)
    assert.throws(() => createBranchConfigs({ settings: { ...fixtureSettings, internalScheduling: { ...fixtureSettings.internalScheduling, configs: { ...scheduling.configs, probeScheduler: { ...scheduling.configs.probeScheduler, routes: ['example.com/*'] } } } }, selector: select, sha, branchDir: '/feature', dir }), /scheduled Worker configuration/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('approved OAuth2 trace fixtures trace only the monitoring API, probe and scheduler', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'branch-workers-traces-test-'))
  try {
    const app = installation(), ref = 'refs/heads/schema/oauth2-traces'
    const selector = `branch-${app.branchKey(ref)}`, stem = app.workerStem(selector, sha)
    const expiresAt = Date.now() + 60000
    const scheduling = createFixtureSchedulingConfigs({ ref, selector, sha,
      database: { id:'id', name:app.schemaStem(ref,sha)+'-upgrade', owned:true },
      inventoryDatabase:{id:'inventory',name:'inventory'}, sharedDatabaseIds:['dev','stage','prod'],
      flagshipAppId:'flagship', runtimeDir:'/trusted/runtime', probeName:`${stem}-probe`, dir, expiresAt })
    const isolatedFixture = {source:'/trusted/fixture.mjs',oauth2:true,probe:true,expiresAt,
      wrappers:Object.fromEntries(['fixture','probe','probeScheduler'].map(id=>[id,path.join(dir,`trusted-${id}.mjs`)]))}
    const workerSettings = { ...settings, previewEnvironment:'schema', databaseOwned:true, internalScheduling:scheduling, isolatedFixture }
    const configure = options => createBranchConfigs({ settings:options, selector, sha, branchDir:'/feature', dir })
    const config = id => JSON.parse(readFileSync(path.join(dir, `${id}.json`)))

    const {order} = configure(workerSettings)
    assert.ok(order.every(id => config(id).observability.traces === undefined))
    assert.equal(config('fixture').vars, undefined)
    configure({...workerSettings,isolatedFixture:{...isolatedFixture,oauth2Traces:true}})
    const traced = order.filter(id=>config(id).observability.traces !== undefined)
    assert.deepEqual(traced.sort(), ['monitoring','probe','probeScheduler'])
    for (const id of traced) {
      assert.deepEqual(config(id).observability.traces, { enabled:true, head_sampling_rate:1 })
      assert.equal(config(id).workers_dev,false)
      assert.equal(config(id).preview_urls,false)
    }
    assert.equal(config('fixture').vars.PREVIEW_OAUTH2_TRACE_FIXTURE,'true')
    assert.equal(config('probe').vars.CHANNELS_READY,'false')
    assert.equal(config('probe').vars.EMAIL_READY,'false')
    assert.throws(() => configure({...workerSettings, previewEnvironment:'stage',
      isolatedFixture:{...isolatedFixture,oauth2Traces:true}}), /OAuth2-only schema preview/)
  } finally { rmSync(dir, {recursive:true,force:true}) }
})

test('subscriber fixtures keep the mail provider and fence in trusted private Workers', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'branch-workers-test-'))
  const app = installation(), ref = 'refs/heads/feat/subscriber', select = `branch-${app.branchKey(ref)}`, stem = app.workerStem(select, sha)
  const scheduling = createFixtureSchedulingConfigs({ ref, selector: select, sha, database: { id: 'id', name: app.schemaStem(ref,sha)+'-upgrade', owned: true }, inventoryDatabase: { id: 'inventory', name: 'inventory' }, sharedDatabaseIds: ['dev','stage','prod'], flagshipAppId: 'flagship', runtimeDir: '/trusted/runtime', probeName: `${stem}-probe`, dir, expiresAt:Date.now()+60000 })
  const fixtureSettings = { ...settings, databaseOwned:true, isolatedFixture:{source:'/trusted/fixture.mjs',subscriber:true,expiresAt:Number(scheduling.configs.fence.vars.PREVIEW_FIXTURE_EXPIRES_AT),wrappers:Object.fromEntries(['fixture','api','subscriberFeature','subscriberScheduler','mailer','authorization'].map(name=>[name,path.join(dir,`trusted-${name}.mjs`)]))}, internalScheduling:{names:scheduling.names,configs:scheduling.configs}, internalSubscriber:{from:'sender@example.test',to:'owner@example.test',publicUrl:'https://status.example.test'} }
  try {
    const { names,order } = createBranchConfigs({settings:fixtureSettings,selector:select,sha,branchDir:'/feature',dir})
    assert.deepEqual(order.slice(0,3),['fence','mailer','subscriberFeature'])
    assert.ok(order.indexOf('mailer') < order.indexOf('api'))
    assert.equal(order.at(-1), 'subscriberScheduler')
    assert.equal(names.probeScheduler, undefined)
    const mailer=JSON.parse(readFileSync(path.join(dir,'mailer.json')))
    const feature=JSON.parse(readFileSync(path.join(dir,'subscriberFeature.json')))
    const scheduler=JSON.parse(readFileSync(path.join(dir,'subscriberScheduler.json')))
    const authorization=JSON.parse(readFileSync(path.join(dir,'authorization.json')))
    const api=JSON.parse(readFileSync(path.join(dir,'api.json')))
    assert.deepEqual(mailer.send_email, [{name:'EMAIL',allowed_sender_addresses:['sender@example.test'],allowed_destination_addresses:['owner@example.test']}])
    assert.deepEqual(mailer.services,[{binding:'PREVIEW_FENCE',service:names.fence}])
    assert.equal(mailer.d1_databases[0].database_id,'id')
    assert.equal(mailer.vars.PREVIEW_DATABASE_ISOLATED,'true')
    assert.equal(api.vars.PREVIEW_BRANCH_DELIVERY_CONTEXT,'true')
    assert.equal(feature.vars.PREVIEW_BRANCH_DELIVERY_CONTEXT,'true')
    assert.equal(api.send_email,undefined)
    assert.equal(api.services.find(s=>s.binding==='PREVIEW_MAILER').service,names.mailer)
    assert.equal(api.services.find(s=>s.binding==='PREVIEW_AUTHORIZATION').service,names.authorization)
    assert.equal(api.services.some(s=>s.binding==='PREVIEW_FENCE'),false)
    assert.equal(api.main,fixtureSettings.isolatedFixture.wrappers.api)
    assert.equal(api.vars.SUBSCRIBERS_READY,'true')
    assert.equal(api.vars.SUBSCRIBER_PUBLIC_URL,'https://status.example.test')
    assert.equal(feature.d1_databases[0].database_id,'id')
    assert.equal(feature.send_email,undefined)
    assert.deepEqual(feature.services,[{binding:'PREVIEW_MAILER',service:names.mailer}])
    assert.deepEqual(feature.triggers.crons,[])
    assert.deepEqual(scheduler.triggers.crons,['* * * * *'])
    assert.equal(scheduler.d1_databases,undefined)
    assert.equal(scheduler.send_email,undefined)
    assert.deepEqual(scheduler.services,[{binding:'PREVIEW_FENCE',service:names.fence},{binding:'SUBSCRIBER_FEATURE',service:names.subscriberFeature}])
    assert.deepEqual(authorization.services,[{binding:'PREVIEW_FENCE',service:names.fence}])
    assert.equal(authorization.d1_databases[0].database_id,'id')
    assert.equal(authorization.send_email,undefined)
    assert.ok(order.indexOf('authorization') < order.indexOf('api'))
    const installed=[]
    await deployBranchWorkers({settings:fixtureSettings,selector:select,sha,branchDir:'/feature',dir,run:async()=>{},installSecrets:async id=>installed.push(id)})
    assert.equal(installed.includes('fence'),false)
    assert.equal(installed.includes('mailer'),false)
    assert.equal(installed.includes('authorization'),false)
    assert.ok(installed.includes('subscriberFeature') && installed.includes('subscriberScheduler'))
    for (const bad of [
      {...fixtureSettings,internalSubscriber:{...fixtureSettings.internalSubscriber,to:'attacker@example.test\nBCC: x'}},
      {...fixtureSettings,internalSubscriber:{...fixtureSettings.internalSubscriber,publicUrl:'https://status.example.test/'}},
      {...fixtureSettings,internalScheduling:undefined},
      {...fixtureSettings,isolatedFixture:{...fixtureSettings.isolatedFixture,wrappers:{...fixtureSettings.isolatedFixture.wrappers,api:'/branch/untrusted.mjs'}}},
    ]) assert.throws(()=>createBranchConfigs({settings:bad,selector:select,sha,branchDir:'/feature',dir}))
  } finally { rmSync(dir,{recursive:true,force:true}) }
})
