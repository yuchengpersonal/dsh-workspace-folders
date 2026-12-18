import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { apply } from '../index.js'
import {
  FolderError,
  addStoredPath,
  folderRecordSchema,
  removeStoredPath,
  renderFolderContext,
} from '../lib/core.js'

function endpoint(sessionId) {
  return `/api/workspace-folders?sessionId=${encodeURIComponent(sessionId)}`
}

async function requestJson(harness, { method = 'GET', path: requestPath = endpoint('s1'), body, peerKind = 'owner' } = {}) {
  const peer = peerKind === null ? undefined : { principal: { kind: peerKind } }
  const server = http.createServer((req, res) => {
    Promise.resolve(harness.route.handler(req, res, peer)).catch(() => {
      if (!res.headersSent) res.statusCode = 500
      res.end()
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    const payload = body === undefined ? undefined : JSON.stringify(body)
    return await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: address.port,
        path: requestPath,
        method,
        headers: payload === undefined
          ? {}
          : {
              'content-type': 'application/json',
              'content-length': Buffer.byteLength(payload),
            },
      }, res => {
        const chunks = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json
          try {
            json = JSON.parse(text)
          } catch {
            json = { raw: text }
          }
          resolve({ status: res.statusCode, json })
        })
      })
      req.on('error', reject)
      if (payload !== undefined) req.write(payload)
      req.end()
    })
  } finally {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
}

async function createWorld() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-workspace-folders-'))
  const primary = path.join(base, 'workspace')
  const dirs = {
    shared: path.join(base, 'shared'),
    other: path.join(base, 'other'),
    alpha: path.join(base, 'alpha'),
    beta: path.join(base, 'beta'),
  }
  await fs.mkdir(primary)
  for (const directory of Object.values(dirs)) await fs.mkdir(directory)
  const file = path.join(base, 'not-a-folder.txt')
  await fs.writeFile(file, 'not a directory\n')
  const domainData = new Map()

  async function createHarness({
    sessions = ['s1'],
    workspaceId = 'ws-test',
    workspacePath = primary,
    workspaceTitle = 'Test workspace',
  } = {}) {
    const agents = sessions.map(id => ({
      id,
      session: { id, header: { cwd: workspacePath } },
    }))
    const workspace = {
      id: workspaceId,
      path: workspacePath,
      title: workspaceTitle,
      get sessionIds() {
        return agents.map(agent => agent.id)
      },
    }
    const activeGrants = new Map()
    const grantEvents = []
    const contexts = []
    const cleanups = []
    const listeners = new Map()
    const routes = []
    const warnings = []
    let closed = false

    const table = {
      get(key) {
        return domainData.get(key)
      },
      async put(key, value) {
        if (closed) throw new Error('closed')
        folderRecordSchema.parse(value)
        domainData.set(key, value)
      },
      async delete(key) {
        if (closed) throw new Error('closed')
        const had = domainData.has(key)
        domainData.delete(key)
        return had
      },
    }

    const ctx = {
      get(name) {
        if (name === 'workspaceRegistry') {
          return {
            list: () => [workspace],
            get: id => id === workspace.id ? workspace : undefined,
          }
        }
        if (name === 'workspaceFiles') return undefined
        if (name === 'workingDirectory') return { get: session => session._cwd ?? workspacePath }
        return undefined
      },
      agents: {
        list: () => agents.slice(),
        get: id => agents.find(agent => agent.id === id),
      },
      storageDomain: {
        async open(spec) {
          assert.equal(spec.name, 'workspace_folders')
          for (const record of domainData.values()) spec.tables.folders.valueSchema.parse(record)
          return {
            table(name) {
              assert.equal(name, 'folders')
              return table
            },
            async close() {
              closed = true
            },
          }
        },
      },
      webServer: {
        register(route) {
          routes.push(route)
          return () => {}
        },
      },
      sandboxPolicy: {
        registerWritableRoot(session, directory) {
          const key = `${session.id}\0${directory}`
          // The real service allows independent duplicate registrations; the
          // plugin should nevertheless never create one for the same path.
          if (activeGrants.has(key)) throw new Error(`duplicate test grant: ${key}`)
          activeGrants.set(key, { sessionId: session.id, directory })
          grantEvents.push({ kind: 'grant', sessionId: session.id, directory })
          let disposed = false
          return () => {
            if (disposed) return
            disposed = true
            activeGrants.delete(key)
            grantEvents.push({ kind: 'revoke', sessionId: session.id, directory })
          }
        },
      },
      systemPrompt: {
        getContextOrder(name) {
          return name === 'WORKING_DIRECTORY' ? 100 : name === 'SANDBOX_POLICY' ? 110 : 0
        },
        context(definition) {
          contexts.push(definition)
          return () => {}
        },
      },
      logger: {
        warn(message) {
          warnings.push(message)
        },
      },
      effect(callback) {
        const cleanup = callback()
        if (typeof cleanup === 'function') cleanups.push(cleanup)
        return () => {}
      },
      on(event, callback) {
        const list = listeners.get(event) ?? []
        list.push(callback)
        listeners.set(event, list)
        return () => {
          const current = listeners.get(event) ?? []
          const index = current.indexOf(callback)
          if (index >= 0) current.splice(index, 1)
        }
      },
    }

    await apply(ctx)
    assert.equal(routes.length, 1)
    assert.equal(routes[0].path, '/api/workspace-folders')
    assert.equal(routes[0].auth, 'required')
    assert.equal(contexts.length, 1)

    const harness = {
      ctx,
      route: routes[0],
      context: contexts[0],
      agents,
      activeGrants,
      grantEvents,
      warnings,
      hasGrant(sessionId, directory) {
        return activeGrants.has(`${sessionId}\0${directory}`)
      },
      async emit(event, payload) {
        for (const listener of [...(listeners.get(event) ?? [])]) {
          await listener(payload)
        }
      },
      async addAgent(id) {
        const agent = { id, session: { id, header: { cwd: workspacePath } } }
        agents.push(agent)
        await this.emit('agent/created', { agent, source: 'startup' })
        return agent
      },
      async close() {
        for (const cleanup of cleanups.reverse()) {
          try {
            await cleanup()
          } catch {
            // Best-effort teardown only.
          }
        }
        for (const [key] of [...activeGrants]) {
          activeGrants.delete(key)
        }
      },
    }
    return harness
  }

  return { base, primary, dirs, file, domainData, createHarness }
}

test('record validation and pure add/remove rules are strict', () => {
  assert.deepEqual(folderRecordSchema.parse({ version: 1, paths: ['/a', '/b', '/a'] }), {
    version: 1,
    paths: ['/a', '/b'],
  })
  assert.throws(() => folderRecordSchema.parse({ version: 2, paths: [] }), /version/)
  assert.throws(() => folderRecordSchema.parse({ version: 1, paths: ['relative'] }), /absolute/)
  assert.throws(() => folderRecordSchema.parse({ version: 1, paths: [42] }), /non-empty strings/)

  assert.deepEqual(addStoredPath(['/a'], '/b', '/root'), ['/a', '/b'])
  assert.throws(() => addStoredPath(['/a'], '/a', '/root'), error => error instanceof FolderError && error.code === 'folder_duplicate')
  assert.throws(() => addStoredPath([], '/root', '/root'), error => error instanceof FolderError && error.code === 'folder_is_primary')
  assert.throws(
    () => addStoredPath([], path.parse(process.cwd()).root, '/root'),
    error => error instanceof FolderError && error.code === 'folder_is_root',
  )
  assert.deepEqual(removeStoredPath(['/a', '/b'], '/a'), ['/b'])
  assert.throws(() => removeStoredPath(['/a'], '/missing'), error => error instanceof FolderError && error.code === 'folder_not_listed')

  const text = renderFolderContext(['/repo/backend'], '/repo/frontend')
  assert.match(text, /Additional workspace folders/)
  assert.match(text, /"\/repo\/backend"/)
  assert.match(text, /"\/repo\/frontend"/)
  assert.match(text, /glob and grep/)
  assert.match(text, /read-only/)
})

test('Host API adds, persists, removes, and reconciles live sandbox grants', async t => {
  const world = await createWorld()
  t.after(() => fs.rm(world.base, { recursive: true, force: true }))
  const harness = await world.createHarness()
  t.after(() => harness.close())

  const initial = await requestJson(harness)
  assert.equal(initial.status, 200)
  assert.equal(initial.json.ok, true)
  assert.equal(initial.json.state.primary, await fs.realpath(world.primary))
  assert.deepEqual(initial.json.state.folders, [])
  assert.deepEqual(initial.json.state.activeGrants, [])

  const added = await requestJson(harness, {
    method: 'POST',
    body: { action: 'add', sessionId: 's1', path: '../shared' },
  })
  assert.equal(added.status, 200)
  const shared = await fs.realpath(world.dirs.shared)
  assert.deepEqual(added.json.state.folders, [{ path: shared, name: 'shared', available: true }])
  assert.deepEqual(added.json.state.activeGrants, [shared])
  assert.equal(harness.hasGrant('s1', shared), true)
  assert.equal(harness.warnings.length, 0)
  assert.deepEqual([...world.domainData.keys()], ['workspace:ws-test'])
  assert.deepEqual(world.domainData.get('workspace:ws-test'), { version: 1, paths: [shared] })

  const text = harness.context.text({ agent: harness.agents[0] })
  assert.match(text, /Additional workspace folders/)
  assert.match(text, new RegExp(shared.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.match(text, /glob and grep/)

  const duplicate = await requestJson(harness, {
    method: 'POST',
    body: { action: 'add', sessionId: 's1', path: shared },
  })
  assert.equal(duplicate.status, 409)
  assert.equal(duplicate.json.error.code, 'folder_duplicate')

  const primary = await requestJson(harness, {
    method: 'POST',
    body: { action: 'add', sessionId: 's1', path: world.primary },
  })
  assert.equal(primary.status, 409)
  assert.equal(primary.json.error.code, 'folder_is_primary')

  const missing = await requestJson(harness, {
    method: 'POST',
    body: { action: 'add', sessionId: 's1', path: path.join(world.base, 'missing') },
  })
  assert.equal(missing.status, 404)
  assert.equal(missing.json.error.code, 'folder_not_found')

  const notDirectory = await requestJson(harness, {
    method: 'POST',
    body: { action: 'add', sessionId: 's1', path: world.file },
  })
  assert.equal(notDirectory.status, 400)
  assert.equal(notDirectory.json.error.code, 'not_a_directory')

  const rootPath = path.parse(world.primary).root
  const root = await requestJson(harness, {
    method: 'POST',
    body: { action: 'add', sessionId: 's1', path: rootPath },
  })
  assert.equal(root.status, 400)
  assert.equal(root.json.error.code, 'folder_is_root')

  // Concurrent requests are serialized per project, so both appends survive.
  const [alphaResult, betaResult] = await Promise.all([
    requestJson(harness, {
      method: 'POST',
      body: { action: 'add', sessionId: 's1', path: world.dirs.alpha },
    }),
    requestJson(harness, {
      method: 'POST',
      body: { action: 'add', sessionId: 's1', path: world.dirs.beta },
    }),
  ])
  assert.equal(alphaResult.status, 200)
  assert.equal(betaResult.status, 200)
  const latest = await requestJson(harness)
  const paths = latest.json.state.folders.map(folder => folder.path)
  assert.equal(paths.length, 3)
  assert.ok(paths.includes(shared))
  assert.ok(paths.includes(await fs.realpath(world.dirs.alpha)))
  assert.ok(paths.includes(await fs.realpath(world.dirs.beta)))
  assert.equal(paths[0], shared, 'insertion order is preserved')

  // A new session in the same workspace inherits all persisted folders.
  await harness.addAgent('s2')
  assert.equal(harness.hasGrant('s2', shared), true)
  assert.equal(harness.hasGrant('s2', await fs.realpath(world.dirs.alpha)), true)
  assert.match(
    harness.context.text({ agent: harness.agents.find(agent => agent.id === 's2') }),
    /Additional workspace folders/,
  )

  const removed = await requestJson(harness, {
    method: 'POST',
    body: { action: 'remove', sessionId: 's1', path: '../shared' },
  })
  assert.equal(removed.status, 200)
  assert.deepEqual(removed.json.state.folders.map(folder => folder.name).sort(), ['alpha', 'beta'])
  assert.equal(harness.hasGrant('s1', shared), false)
  assert.equal(harness.hasGrant('s2', shared), false)
  assert.equal(harness.hasGrant('s1', await fs.realpath(world.dirs.alpha)), true)
  assert.equal(harness.hasGrant('s2', await fs.realpath(world.dirs.beta)), true)
  assert.doesNotMatch(harness.context.text({ agent: harness.agents[0] }), /\/shared"/)

  const missingRemove = await requestJson(harness, {
    method: 'POST',
    body: { action: 'remove', sessionId: 's1', path: world.dirs.shared },
  })
  assert.equal(missingRemove.status, 404)
  assert.equal(missingRemove.json.error.code, 'folder_not_listed')

  // Non-owner peers cannot read local paths or change grants.
  const forbiddenGet = await requestJson(harness, { peerKind: 'viewer' })
  assert.equal(forbiddenGet.status, 403)
  assert.equal(forbiddenGet.json.error.code, 'forbidden')
  const forbiddenPost = await requestJson(harness, {
    method: 'POST',
    peerKind: 'viewer',
    body: { action: 'add', sessionId: 's1', path: world.dirs.other },
  })
  assert.equal(forbiddenPost.status, 403)
  assert.equal(harness.hasGrant('s1', await fs.realpath(world.dirs.other)), false)

  // The handler itself fails closed if webserver authentication were absent.
  const noPeer = await requestJson(harness, { peerKind: null })
  assert.equal(noPeer.status, 403)

  const noSession = await requestJson(harness, { path: endpoint('does-not-exist') })
  assert.equal(noSession.status, 404)
  assert.equal(noSession.json.error.code, 'session_not_found')

  const wrongMethod = await requestJson(harness, { method: 'PUT' })
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.json.error.code, 'bad_request')
})

test('folder records survive plugin reload and grants are rebuilt for existing sessions', async t => {
  const world = await createWorld()
  t.after(() => fs.rm(world.base, { recursive: true, force: true }))

  const first = await world.createHarness({ sessions: ['s1'] })
  const added = await requestJson(first, {
    method: 'POST',
    body: { action: 'add', sessionId: 's1', path: world.dirs.shared },
  })
  assert.equal(added.status, 200)
  const shared = await fs.realpath(world.dirs.shared)
  assert.equal(first.hasGrant('s1', shared), true)
  await first.close()
  assert.equal(first.activeGrants.size, 0)
  assert.equal(world.domainData.has('workspace:ws-test'), true)

  // A fresh Host instance reads the same durable domain and registers again
  // during activation, before any new session event is emitted.
  const second = await world.createHarness({ sessions: ['s1'] })
  t.after(() => second.close())
  assert.equal(second.hasGrant('s1', shared), true)
  const state = await requestJson(second)
  assert.deepEqual(state.json.state.folders.map(folder => folder.path), [shared])
  assert.deepEqual(state.json.state.activeGrants, [shared])
  assert.match(second.context.text({ agent: second.agents[0] }), /Additional workspace folders/)

  const removed = await requestJson(second, {
    method: 'POST',
    body: { action: 'remove', sessionId: 's1', path: shared },
  })
  assert.equal(removed.status, 200)
  assert.equal(second.hasGrant('s1', shared), false)
  assert.equal(world.domainData.has('workspace:ws-test'), false, 'empty records are deleted')

  const third = await world.createHarness({ sessions: ['s1'] })
  t.after(() => third.close())
  assert.equal(third.activeGrants.size, 0)
  assert.equal(third.context.text({ agent: third.agents[0] }), '')
})

test('a removed or replaced folder stays listed as unavailable and remains removable', async t => {
  const world = await createWorld()
  t.after(() => fs.rm(world.base, { recursive: true, force: true }))
  const harness = await world.createHarness()
  t.after(() => harness.close())

  const extra = path.join(world.base, 'ephemeral')
  await fs.mkdir(extra)
  const original = await fs.realpath(extra)
  const added = await requestJson(harness, {
    method: 'POST',
    body: { action: 'add', sessionId: 's1', path: extra },
  })
  assert.equal(added.status, 200)

  const moved = `${extra}-moved`
  await fs.rename(extra, moved)
  const unavailable = await requestJson(harness)
  assert.equal(unavailable.json.state.folders[0].available, false)
  assert.equal(unavailable.json.state.folders[0].path, original)

  const removed = await requestJson(harness, {
    method: 'POST',
    body: { action: 'remove', sessionId: 's1', path: original },
  })
  assert.equal(removed.status, 200)
  assert.deepEqual(removed.json.state.folders, [])
  assert.equal(harness.hasGrant('s1', original), false)
})

test('folder sets and grants stay isolated between workspaces, and worktree cwd keeps the workspace set', async t => {
  const world = await createWorld()
  t.after(() => fs.rm(world.base, { recursive: true, force: true }))
  const otherWorkspacePath = path.join(world.base, 'workspace-two')
  await fs.mkdir(otherWorkspacePath)

  const first = await world.createHarness({ sessions: ['first-session'] })
  const second = await world.createHarness({
    sessions: ['second-session'],
    workspaceId: 'ws-other',
    workspacePath: otherWorkspacePath,
    workspaceTitle: 'Other workspace',
  })
  t.after(() => first.close())
  t.after(() => second.close())

  const added = await requestJson(first, {
    method: 'POST',
    path: endpoint('first-session'),
    body: { action: 'add', sessionId: 'first-session', path: world.dirs.shared },
  })
  assert.equal(added.status, 200)
  const shared = await fs.realpath(world.dirs.shared)
  const secondState = await requestJson(second, { path: endpoint('second-session') })
  assert.equal(secondState.status, 200)
  assert.deepEqual(secondState.json.state.folders, [])
  assert.deepEqual(secondState.json.state.activeGrants, [])
  assert.equal(second.hasGrant('second-session', shared), false)
  assert.equal(second.context.text({ agent: second.agents[0] }), '')
  assert.match(first.context.text({ agent: first.agents[0] }), /Additional workspace folders/)

  // Entering a worktree changes the runtime cwd (and therefore relative path
  // resolution), but the original workspace membership still owns the set.
  first.agents[0].session._cwd = path.join(world.base, 'worktree')
  const worktreeState = await requestJson(first, { path: endpoint('first-session') })
  assert.equal(worktreeState.status, 200)
  assert.equal(worktreeState.json.state.primary, await fs.realpath(world.primary))
  assert.equal(worktreeState.json.state.workingDirectory, path.join(world.base, 'worktree'))
  assert.match(
    first.context.text({ agent: first.agents[0] }),
    new RegExp(`primary working directory is still "${path.join(world.base, 'worktree').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`),
  )
  assert.equal(first.hasGrant('first-session', shared), true)
})

test('agent disposal releases only that session and later agents are initialized again', async t => {
  const world = await createWorld()
  t.after(() => fs.rm(world.base, { recursive: true, force: true }))
  const harness = await world.createHarness({ sessions: ['s1'] })
  t.after(() => harness.close())

  const added = await requestJson(harness, {
    method: 'POST',
    body: { action: 'add', sessionId: 's1', path: world.dirs.shared },
  })
  assert.equal(added.status, 200)
  const shared = await fs.realpath(world.dirs.shared)
  assert.equal(harness.hasGrant('s1', shared), true)

  const second = await harness.addAgent('s2')
  assert.equal(harness.hasGrant('s2', shared), true)
  await harness.emit('agent/disposed', { agent: second })
  assert.equal(harness.hasGrant('s2', shared), false)
  assert.equal(harness.hasGrant('s1', shared), true)

  // A resumed/forked session is a new agent even when it reuses the id shape.
  await harness.addAgent('s2')
  assert.equal(harness.hasGrant('s2', shared), true)
})

test('workspace editor API previews paths and replaces the whole set atomically across live sessions', async t => {
  const world = await createWorld()
  t.after(() => fs.rm(world.base, { recursive: true, force: true }))
  const harness = await world.createHarness({ sessions: ['s1', 's2'] })
  t.after(() => harness.close())

  const shared = await fs.realpath(world.dirs.shared)
  const alpha = await fs.realpath(world.dirs.alpha)
  const beta = await fs.realpath(world.dirs.beta)
  const workspaceUrl = '/api/workspace-folders?workspaceId=ws-test'

  const initial = await requestJson(harness, { path: workspaceUrl })
  assert.equal(initial.status, 200)
  assert.equal(initial.json.state.workspaceId, 'ws-test')
  assert.equal(initial.json.state.workspaceTitle, 'Test workspace')
  assert.equal(initial.json.state.primary, await fs.realpath(world.primary))
  assert.deepEqual(initial.json.state.folders, [])

  // Preview validates and canonicalizes an existing folder without writing or
  // granting anything. The draft editor collects such a result locally.
  const preview = await requestJson(harness, {
    method: 'POST',
    body: { action: 'preview', workspaceId: 'ws-test', path: '../shared' },
  })
  assert.equal(preview.status, 200)
  assert.deepEqual(preview.json.folder, { path: shared, name: 'shared', available: true })
  assert.equal(world.domainData.size, 0)
  assert.equal(harness.activeGrants.size, 0)

  const previewPrimary = await requestJson(harness, {
    method: 'POST',
    body: { action: 'preview', workspaceId: 'ws-test', path: world.primary },
  })
  assert.equal(previewPrimary.status, 409)
  assert.equal(previewPrimary.json.error.code, 'folder_is_primary')

  const previewRoot = await requestJson(harness, {
    method: 'POST',
    body: { action: 'preview', workspaceId: 'ws-test', path: path.parse(world.primary).root },
  })
  assert.equal(previewRoot.status, 400)
  assert.equal(previewRoot.json.error.code, 'folder_is_root')

  // Saving the draft sends one canonical array, not separate add/remove calls.
  const saved = await requestJson(harness, {
    method: 'POST',
    body: { action: 'replace', workspaceId: 'ws-test', paths: ['../shared', world.dirs.alpha] },
  })
  assert.equal(saved.status, 200)
  assert.deepEqual(saved.json.state.folders.map(folder => folder.path), [shared, alpha])
  assert.deepEqual(world.domainData.get('workspace:ws-test'), { version: 1, paths: [shared, alpha] })
  for (const sessionId of ['s1', 's2']) {
    assert.equal(harness.hasGrant(sessionId, shared), true)
    assert.equal(harness.hasGrant(sessionId, alpha), true)
  }
  const savedState = await requestJson(harness, { path: workspaceUrl })
  assert.deepEqual([...savedState.json.state.activeGrants].sort(), [shared, alpha].sort())

  // A failed replace is validated before the single write: no path is lost.
  const failed = await requestJson(harness, {
    method: 'POST',
    body: { action: 'replace', workspaceId: 'ws-test', paths: ['../shared', '../missing'] },
  })
  assert.equal(failed.status, 404)
  assert.equal(failed.json.error.code, 'folder_not_found')
  assert.deepEqual(world.domainData.get('workspace:ws-test'), { version: 1, paths: [shared, alpha] })
  assert.equal(harness.hasGrant('s1', shared), true)
  assert.equal(harness.hasGrant('s1', alpha), true)

  const duplicate = await requestJson(harness, {
    method: 'POST',
    body: { action: 'replace', workspaceId: 'ws-test', paths: [alpha, shared, alpha] },
  })
  assert.equal(duplicate.status, 409)
  assert.equal(duplicate.json.error.code, 'folder_duplicate')
  assert.deepEqual(world.domainData.get('workspace:ws-test'), { version: 1, paths: [shared, alpha] })

  const cleared = await requestJson(harness, {
    method: 'POST',
    body: { action: 'replace', workspaceId: 'ws-test', paths: [] },
  })
  assert.equal(cleared.status, 200)
  assert.deepEqual(cleared.json.state.folders, [])
  assert.equal(world.domainData.has('workspace:ws-test'), false)
  assert.equal(harness.activeGrants.size, 0)

  const unknown = await requestJson(harness, {
    path: '/api/workspace-folders?workspaceId=missing-workspace',
  })
  assert.equal(unknown.status, 404)
  assert.equal(unknown.json.error.code, 'workspace_not_found')

  const unknownWrite = await requestJson(harness, {
    method: 'POST',
    body: { action: 'replace', workspaceId: 'missing-workspace', paths: [] },
  })
  assert.equal(unknownWrite.status, 404)
  assert.equal(unknownWrite.json.error.code, 'workspace_not_found')
})
