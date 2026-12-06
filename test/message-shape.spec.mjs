import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adoptSessionEvent } from '@deepseek-ai/dsh-session'

import { inspectPayload, MESSAGE_ROLE_BY_TYPE } from '../lib/shape.js'
import { shadowAppend, unshadowAppend } from '../lib/shadow.js'
import { apply, SERVICE } from '../lib/index.js'

/** A session stand-in whose `append` records what it accepted. */
function fakeSession() {
  const rows = []
  return {
    rows,
    append(...args) {
      if (Array.isArray(args[0])) for (const input of args[0]) rows.push({ type: input.type, data: input.data })
      else rows.push({ type: args[0], data: args[1] })
      return { seq: rows.length - 1 }
    },
  }
}

/** A plugin context stand-in that records listeners and the provided service. */
function fakeContext() {
  const state = { listeners: new Map(), provided: undefined, logs: [], existing: undefined }
  return {
    state,
    ctx: {
      on(event, listener) { state.listeners.set(event, listener); return () => state.listeners.delete(event) },
      logger: {
        info: m => state.logs.push(['info', m]),
        warn: m => state.logs.push(['warn', m]),
        debug: m => state.logs.push(['debug', m]),
      },
      provide(key, value) { state.provided = value },
      get(key) { return key === 'sessions' ? state.existing : undefined },
    },
  }
}

/** Mount the guard on a fresh context and hand back the session/created listener. */
function mount(config) {
  const { ctx, state } = fakeContext()
  apply(ctx, config)
  return { state, created: state.listeners.get('session/created'), disposed: state.listeners.get('session/disposed') }
}

const envelope = (type, data) => ({ type, seq: 0, data, surfaceOp: 'append' })
const reported = () => ({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } })

test('control: a complete message is left alone, and a non-message event is never judged', () => {
  const message = { id: 'm-1', role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }
  assert.equal(inspectPayload('user/message', message).kind, 'ok', 'a complete message must not be touched')
  assert.equal(inspectPayload('tool/call', { turn: 0 }).kind, 'ok', 'a non-message event must not be judged')
})

test('the reported shape is filled, and the filled row is one the restore path accepts', () => {
  assert.throws(
    () => adoptSessionEvent(structuredClone(envelope('user/message', reported()))),
    /lacks an identified message/,
    'premise: the offered shape is what restore rejects',
  )
  const verdict = inspectPayload('user/message', reported())
  assert.equal(verdict.kind, 'repair', 'an omitted identity must be repairable')
  assert.deepEqual([...verdict.filled].sort(), ['id', 'role'], 'both omitted fields are named')
  const repaired = verdict.repair()
  assert.equal(repaired.role, 'user', 'the role comes from the event type')
  assert.equal(typeof repaired.id, 'string', 'a fresh identity is minted')
  assert.doesNotThrow(
    () => adoptSessionEvent(structuredClone(envelope('user/message', repaired))),
    'the guard must never produce a row the restore path rejects',
  )
})

test('a declared value that is wrong is refused, never overwritten', () => {
  const wrongRole = inspectPayload('user/message',
    { id: 'm', role: 'assistant', content: [], source: { kind: 'user' } })
  assert.equal(wrongRole.kind, 'reject', 'a stated role is the producer speaking, not an omission')
  assert.equal(wrongRole.defect, 'role')

  const noSource = inspectPayload('user/message', { id: 'm', role: 'user', content: [] })
  assert.equal(noSource.kind, 'reject', 'attribution is never invented')
  assert.equal(noSource.defect, 'source')

  const badContent = inspectPayload('user/message', { id: 'm', role: 'user', content: 'text', source: { kind: 'user' } })
  assert.equal(badContent.defect, 'content', 'content is never invented')
})

test('every message event type is judged, each with the role its type declares', () => {
  for (const [type, role] of Object.entries(MESSAGE_ROLE_BY_TYPE)) {
    if (type === 'user/message') continue
    const verdict = inspectPayload(type, { message: { content: [], source: { kind: 'model' } } })
    assert.equal(verdict.kind, 'repair', `${type} carries its message at data.message`)
    assert.equal(verdict.repair().message.role, role, `${type} filled the role its type declares`)
  }
})

test('an inbox splice is judged, because followup() enters the log through it', () => {
  const splice = { target: 'next-turn', start: 0, inserted: [reported()] }
  const verdict = inspectPayload('agent/inbox/spliced', splice)
  assert.equal(verdict.kind, 'repair', 'the spliced message is inspected')
  const repaired = verdict.repair()
  assert.equal(repaired.inserted[0].role, 'user', 'the queued message is filled')
  assert.equal(typeof repaired.inserted[0].id, 'string', 'and given an identity')
  assert.doesNotThrow(
    () => adoptSessionEvent(structuredClone(envelope('user/message', repaired.inserted[0]))),
    'the queued message becomes a row restore accepts',
  )
})

test('repair mode fixes the row on its way into the log', () => {
  const { created } = mount()
  const session = fakeSession()
  created(session)
  session.append('user/message', reported(), { surfaceOp: 'append' })
  const row = session.rows.at(-1)
  assert.equal(row.data.role, 'user', 'the stored row carries the role')
  assert.equal(typeof row.data.id, 'string', 'the stored row carries an identity')
  assert.doesNotThrow(
    () => adoptSessionEvent(structuredClone({ ...row, seq: 0, surfaceOp: 'append' })),
    'what the log now holds is storable AND restorable',
  )
})

test('reject mode refuses the append, so the producer sees its own mistake', () => {
  const { created, state } = mount({ mode: 'reject' })
  const session = fakeSession()
  created(session)
  assert.throws(
    () => session.append('user/message', reported(), { surfaceOp: 'append' }),
    /message-shape-guard refused an append to user\/message/,
    'the append is refused where the plugin can see it',
  )
  assert.equal(session.rows.length, 0, 'nothing was committed')
  assert.equal(state.provided.snapshot().refused, 1, 'and the refusal is counted')
})

test('observe mode changes nothing and still counts what it saw', () => {
  const { created, state } = mount({ mode: 'observe' })
  const session = fakeSession()
  created(session)
  const raw = reported()
  session.append('user/message', raw, { surfaceOp: 'append' })
  assert.equal(session.rows.at(-1).data.role, undefined, 'the payload is untouched')
  const snapshot = state.provided.snapshot()
  assert.equal(snapshot.filled, 1, 'the guard counted what it would have filled')
  assert.equal(snapshot.byDefect.id, 1, 'and which field it would have filled')
})

test('an append carrying the array overload is judged member by member', () => {
  const { created } = mount()
  const session = fakeSession()
  created(session)
  session.append([
    { type: 'user/message', data: reported() },
    { type: 'tool/call', data: { turn: 0 } },
  ])
  assert.equal(session.rows.length, 2, 'both members were appended')
  assert.equal(typeof session.rows[0].data.id, 'string', 'the message member was repaired')
  assert.deepEqual(session.rows[1].data, { turn: 0 }, 'the non-message member was passed through')
})

test('a wrapper another plugin installed first still runs', () => {
  const session = fakeSession()
  const seen = []
  const foreign = session.append
  session.append = (...args) => { seen.push('foreign'); return foreign(...args) }

  const outcome = shadowAppend(session, (type, data) => (type === 'user/message' ? { ...data, id: 'x', role: 'user' } : data))
  assert.equal(outcome, 'patched', 'the shadow installs over an existing wrapper')
  session.append('user/message', reported())
  assert.deepEqual(seen, ['foreign'], 'the other plugin still saw the append')
  assert.equal(session.rows.at(-1).data.id, 'x', 'and the guard repaired it')
})

test('a session that refuses the shadow is counted, not silently claimed', () => {
  const { created, state } = mount()
  const session = Object.freeze(fakeSession())
  created(session)
  const snapshot = state.provided.snapshot()
  assert.equal(snapshot.sessionsShadowed, 0, 'a frozen session is not reported as covered')
  assert.equal(snapshot.installRefused, 1, 'the refusal is visible instead of silent')
})

test('a disposed session is unshadowed', () => {
  const { created, disposed } = mount()
  const session = fakeSession()
  const original = session.append
  created(session)
  assert.notEqual(session.append, original, 'the shadow is in force while the session is live')
  disposed(session)
  session.append('user/message', reported())
  assert.equal(session.rows.at(-1).data.role, undefined, 'nothing is repaired after disposal')
})

test('sessions the store already holds at mount are covered too', () => {
  const preexisting = fakeSession()
  const { ctx, state } = fakeContext()
  state.existing = { list: () => [preexisting] }
  apply(ctx)
  preexisting.append('user/message', reported())
  assert.equal(typeof preexisting.rows.at(-1).data.id, 'string', 'a session that predates the mount is covered')
})
