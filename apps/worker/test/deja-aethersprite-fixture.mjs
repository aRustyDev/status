import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL, URL } from 'node:url'

const { Headers, Request, Response } = globalThis

const producerUrl = 'https://aethersprite.internal/api/v1/event'
const receiverUrl = 'https://deja-receiver.example.test/publication'
const signerUrl = 'https://deja-signer.example.test/v1/secret/data/deja/local'
const alertUrl = 'https://deja-receiver.example.test/test-alert'
const randomToken = () => randomBytes(32).toString('base64url')

export async function createAetherspriteFixture({ source, port, password }) {
  assert.match(port ?? '', /^\d+$/)
  assert.match(password ?? '', /^[0-9a-f]{40}$/)
  const load = (file) => import(pathToFileURL(join(source, file)).href)
  const [{ default: pg }, { default: producer }, { default: background }, { receiverHandler }] = await Promise.all([
    load('node_modules/pg/lib/index.js'), load('producer.mjs'), load('background.mjs'), load('receiver.mjs'),
  ])
  const pools = []
  const db = (database, user = 'fixture', secret = password) => {
    const pool = new pg.Pool({ host: '127.0.0.1', port: Number(port), database, user, password: secret,
      connectionTimeoutMillis: 3_000, statement_timeout: 3_000 })
    pools.push(pool)
    return pool
  }
  const close = () => Promise.all(pools.map((pool) => pool.end()))
  try {
    const origin = db('origin')
    const effects = db('receiver')
    const passwords = Object.fromEntries(['admit', 'dispatch', 'receiver', 'verify'].map((role) =>
      [role, randomBytes(20).toString('hex')]))
    const role = (name) => 'aethersprite_trial_' + name
    const connectionString = (name) => ({
      connectionString: `postgresql://${role(name)}:${passwords[name]}@127.0.0.1:${port}/origin`,
    })
    for (const [name, secret] of Object.entries(passwords)) {
      await origin.query(`CREATE ROLE ${role(name)} LOGIN PASSWORD '${secret}'`)
    }
    const sql = (file) => readFile(join(source, file), 'utf8')
    await origin.query(await sql('../outbound-local/origin.sql'))
    await origin.query(await sql('origin-grants.sql'))
    await effects.query(await sql('receiver.sql'))
    await effects.query(await sql('receiver-grants.sql'))
    await effects.query(`CREATE TABLE test_alert_effect (receipt uuid PRIMARY KEY);
      GRANT INSERT ON test_alert_effect TO aethersprite_trial_receiver;
      GRANT SELECT ON test_alert_effect TO aethersprite_trial_verify`)
    const originRead = db('origin', role('verify'), passwords.verify)
    const effectsRead = db('receiver', role('verify'), passwords.verify)
    const receiverWriter = db('receiver', role('receiver'), passwords.receiver)

    const app = randomUUID(), token = randomToken(), foreignToken = randomToken(), signerToken = randomToken()
    const alertToken = randomToken()
    const key = randomBytes(32).toString('base64')
    const route = new URL(receiverUrl).pathname, leaf = new URL(signerUrl).pathname
    const producerEnv = {
      ORIGIN: connectionString('admit'), SCOPE_A: app, SCOPE_B: randomUUID(),
      PRODUCER_TOKEN_A: token, PRODUCER_TOKEN_B: foreignToken,
    }
    await origin.query(`INSERT INTO subscription(id, application_id, event_type, required_labels, receiver, key_ref, key_version)
      VALUES ('deja-local', $1, 'status.page.published', '{"source":"deja"}', $2, $3, 1)`, [app, receiverUrl, leaf])

    const receiver = receiverHandler({ pool: receiverWriter, route, keys: [{ version: 1, secret: key }] })
    const admissions = [], hintQueue = [], receiverReceipts = []
    let dropAdmission = true, dropDelivery = true, receiverDown = true
    const deliver = {
      async fetch(input, init) {
        assert.equal(input, receiverUrl)
        if (receiverDown) return new Response(null, { status: 503 })
        const response = await receiver(new Request(input, init))
        assert.equal(response.status, 200)
        receiverReceipts.push((await response.clone().json()).receipt)
        if (dropDelivery) {
          dropDelivery = false
          throw new Error('fixture lost the acknowledgment after the receiver committed')
        }
        return response
      },
    }
    const backgroundEnv = {
      ORIGIN: connectionString('dispatch'), RECEIVER: deliver, RECEIVER_URL: receiverUrl,
      SIGNING_SCOPE: app, SIGNER_TOKEN: signerToken, SIGNER_URL: signerUrl,
      SIGNER: { fetch(input, init) {
        assert.equal(input, signerUrl + '?version=1')
        assert.equal(new Headers(init.headers).get('x-vault-token'), signerToken)
        return Response.json({ data: { metadata: { version: 1 }, data: { key } } }, { headers: { 'cache-control': 'no-store' } })
      } },
      HINTS: { async send(hint) { hintQueue.push(hint) } },
    }
    async function dispatchDue() {
      await background.scheduled({}, backgroundEnv)
      const hints = hintQueue.splice(0)
      await background.queue({ messages: hints.map((body) => ({ body, ack() {}, retry() { assert.fail('unexpected queue retry') } })) },
        backgroundEnv)
    }
    const producerBinding = async (request) => {
      assert.equal(request.url, producerUrl)
      const raw = await request.text()
      const response = await producer.fetch(new Request(request.url, { method: request.method, headers: request.headers, body: raw }), producerEnv)
      const { id } = await response.clone().json()
      admissions.push({ raw, status: response.status, id })
      if (dropAdmission && response.status === 201) {
        dropAdmission = false
        return new Response(null, { status: 503 })
      }
      return response
    }
    const alertBinding = async (request) => {
      assert.equal(request.url, alertUrl)
      assert.equal(request.method, 'POST')
      assert.equal(request.headers.get('authorization'), 'Bearer ' + alertToken)
      assert.deepEqual(await request.json(), { event: 'test' })
      await receiverWriter.query('INSERT INTO test_alert_effect VALUES ($1)', [randomUUID()])
      return new Response(null, { status: 204 })
    }

    return {
      app, token, alertToken, alertUrl, producerBinding, alertBinding, close, admissions,
      async prove({ eventId, wireBody, readBoard, log }) {
        const attempts = async () => (await originRead.query(
          'SELECT id, state FROM attempt WHERE event_id=$1 ORDER BY id', [eventId])).rows
        const readEffects = async () => (await effectsRead.query(
          'SELECT sha, receipt, key_version FROM effect WHERE event_id=$1', [eventId])).rows
        const admission = await originRead.query('SELECT event_id, application_id FROM event WHERE event_id=$1', [eventId])
        assert.deepEqual(admission.rows, [{ event_id: eventId, application_id: app }])
        assert.deepEqual(admissions, [{ raw: wireBody, status: 201, id: undefined },
          { raw: wireBody, status: 409, id: 'EventAlreadyIngested' }])
        assert.equal((await attempts()).length, 1)
        await dispatchDue()
        assert.deepEqual((await attempts()).map(({ state }) => state), ['retried', 'pending'])
        assert.deepEqual(await readEffects(), [])
        await readBoard()
        log('receiver-outage-retains-obligation', { eventId, pendingAttempts: 1 })

        receiverDown = false
        await origin.query("UPDATE attempt SET due_at=0 WHERE event_id=$1 AND state='pending'", [eventId])
        await dispatchDue()
        assert.deepEqual((await attempts()).map(({ state }) => state), ['retried', 'leased'])
        const [firstEffect] = await readEffects()
        const sha = createHash('sha256').update(JSON.parse(wireBody).payload).digest('hex')
        assert.equal(firstEffect.sha, sha)
        assert.equal(firstEffect.key_version, 1)
        await origin.query("UPDATE attempt SET lease_until=0 WHERE event_id=$1 AND state='leased'", [eventId])
        await origin.query(`UPDATE outbox SET published_at=0 WHERE attempt_id IN
          (SELECT id FROM attempt WHERE event_id=$1 AND state='leased')`, [eventId])
        await dispatchDue()
        assert.deepEqual((await attempts()).map(({ state }) => state), ['retried', 'succeeded'])
        assert.deepEqual(await readEffects(), [firstEffect])
        assert.deepEqual(receiverReceipts, [firstEffect.receipt, firstEffect.receipt])
        log('signed-effect-and-lost-delivery-ack', { eventId, effects: 1, sha, keyVersion: 1 })
      },
      async deliverVisibleCreate(eventId) {
        await dispatchDue()
        assert.equal((await originRead.query("SELECT id FROM attempt WHERE event_id=$1 AND state='succeeded'", [eventId])).rowCount, 1)
        assert.equal((await effectsRead.query('SELECT receipt FROM effect WHERE event_id=$1', [eventId])).rowCount, 1)
      },
      async verifyAlert() {
        assert.equal((await effectsRead.query('SELECT receipt FROM test_alert_effect')).rowCount, 1)
      },
      async revoke(wireBody) {
        producerEnv.PRODUCER_TOKEN_A = randomToken()
        const request = (credential) => new Request(producerUrl, {
          method: 'POST', body: wireBody, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + credential },
        })
        assert.equal((await producer.fetch(request(token), producerEnv)).status, 401)
        assert.equal((await producer.fetch(request(foreignToken), producerEnv)).status, 403)
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}
