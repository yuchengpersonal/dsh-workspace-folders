import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  FolderError,
  addStoredPath,
  expandHome,
  folderDisplayName,
  makeRecord,
  removeStoredPath,
  renderFolderContext,
  workspaceFoldersDomainSpec,
  TABLE_NAME,
} from './lib/core.js'

export const name = 'workspace-folders'
// Reloaded through the normal Cordis profile recomposition when this linked
// bundle changes; apply() must therefore reopen its own storage domain cleanly.

// These services are the core of the shipped Desktop/Web composition. Optional
// services (workspaceRegistry, workspaceFiles, workingDirectory) are read via
// ctx.get() so the plugin still activates in a narrower composition.
export const inject = ['storageDomain', 'webServer', 'sandboxPolicy', 'systemPrompt', 'agents']

const ROUTE_PATH = '/api/workspace-folders'
const CONTEXT_NAME = 'workspace-folders:current'
const MAX_BODY_BYTES = 64 * 1024

function logWarn(ctx, message, error) {
  const suffix = error === undefined ? '' : `: ${error instanceof Error ? error.message : String(error)}`
  try {
    ctx.logger?.warn?.(`[workspace-folders] ${message}${suffix}`)
  } catch {
    // Logging must never turn a contained background failure into a crash.
  }
}

async function canonicalDirectory(directory) {
  const absolute = path.resolve(directory)
  try {
    return await fs.realpath(absolute)
  } catch {
    return absolute
  }
}

async function isUsableDirectory(directory) {
  try {
    const stat = await fs.lstat(directory)
    return stat.isDirectory() && !stat.isSymbolicLink()
  } catch {
    return false
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function fail(res, error) {
  if (error instanceof FolderError) {
    sendJson(res, error.status, { ok: false, error: { code: error.code, message: error.message } })
    return
  }
  if (res.headersSent) {
    res.destroy()
    return
  }
  sendJson(res, 500, {
    ok: false,
    error: { code: 'internal_error', message: 'The workspace folder service could not complete the request.' },
  })
}

async function readJsonBody(req) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > MAX_BODY_BYTES) {
      throw new FolderError('bad_request', 'The request body is too large.', 413)
    }
    chunks.push(chunk)
  }
  if (bytes === 0) return {}
  let parsed
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new FolderError('bad_request', 'The request body must be valid JSON.', 400)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new FolderError('bad_request', 'The request body must be a JSON object.', 400)
  }
  return parsed
}

/**
 * Host half of the workspace-folders bundle. It:
 *  - persists per-workspace folder sets in a dedicated storage domain;
 *  - mirrors them into DSH's existing per-session sandbox grants;
 *  - contributes the current folder list as dynamic model context;
 *  - exposes an owner-only authenticated API used by the composer dock.
 */
export async function apply(ctx) {
  const domain = await ctx.storageDomain.open(workspaceFoldersDomainSpec)
  const folders = domain.table(TABLE_NAME)

  ctx.effect(() => () => domain.close(), 'workspace-folders: close storage domain')

  /** @type {Map<string, Map<string, () => void>>} */
  const grants = new Map()
  /** @type {Map<string, string>} */
  const projectKeys = new Map()
  /** @type {Map<string, Promise<void>>} */
  const projectLocks = new Map()

  const pathsOf = key => {
    const record = folders.get(key)
    return record === undefined ? [] : record.paths.slice()
  }

  const activeGrantsOf = sessionId => [...(grants.get(sessionId)?.keys() ?? [])]

  async function workspaceProject(workspace) {
    return {
      key: `workspace:${workspace.id}`,
      workspaceId: workspace.id,
      workspaceTitle: workspace.title ?? null,
      primary: await canonicalDirectory(workspace.path),
    }
  }

  async function directoryProject(directory) {
    const primary = await canonicalDirectory(directory)
    return {
      key: `directory:${primary}`,
      workspaceId: null,
      workspaceTitle: null,
      primary,
    }
  }

  async function findWorkspaceForSession(sessionId, registry) {
    if (registry === undefined) return undefined
    try {
      return registry.list().find(workspace => workspace.sessionIds.includes(sessionId))
    } catch {
      return undefined
    }
  }

  async function projectForAgent(agent) {
    const sessionId = agent.session.id
    const registry = ctx.get('workspaceRegistry')
    const fromMembership = await findWorkspaceForSession(sessionId, registry)
    if (fromMembership !== undefined) return workspaceProject(fromMembership)

    const headerCwd = agent.session.header?.cwd
    if (registry !== undefined && headerCwd !== undefined) {
      const canonicalHeader = await canonicalDirectory(headerCwd)
      try {
        const matched = registry.list().find(workspace => workspace.path === canonicalHeader)
        if (matched !== undefined) return workspaceProject(matched)
      } catch {
        // A registry read failure falls through to the directory fallback.
      }
    }

    const workingDirectory = ctx.get('workingDirectory')
    const directory = headerCwd ?? workingDirectory?.get(agent.session)
    return directory === undefined ? undefined : directoryProject(directory)
  }

  async function projectForSession(sessionId) {
    const registry = ctx.get('workspaceRegistry')
    const fromMembership = await findWorkspaceForSession(sessionId, registry)
    if (fromMembership !== undefined) return workspaceProject(fromMembership)

    const live = ctx.agents.get(sessionId)
    if (live !== undefined) {
      const project = await projectForAgent(live)
      if (project !== undefined) return project
    }

    const workspaceFiles = ctx.get('workspaceFiles')
    if (workspaceFiles !== undefined && typeof workspaceFiles.scopeOf === 'function') {
      try {
        const scope = await workspaceFiles.scopeOf(sessionId)
        if (scope?.workspaceRoot !== undefined) {
          return await directoryProject(scope.workspaceRoot)
        }
      } catch {
        // Unknown Session falls through to the explicit not-found error below.
      }
    }
    return undefined
  }

  async function projectForWorkspaceId(workspaceId) {
    const registry = ctx.get('workspaceRegistry')
    if (registry === undefined || typeof registry.get !== 'function') return undefined
    let workspace
    try {
      workspace = registry.get(workspaceId)
    } catch {
      return undefined
    }
    return workspace === undefined ? undefined : workspaceProject(workspace)
  }

  async function resolveRequestTarget(target) {
    const workspaceId = typeof target.workspaceId === 'string' ? target.workspaceId : ''
    if (workspaceId.length > 0) {
      const project = await projectForWorkspaceId(workspaceId)
      if (project === undefined) {
        throw new FolderError('workspace_not_found', 'The workspace no longer exists.', 404)
      }
      return { project, sessionId: undefined }
    }
    const sessionId = typeof target.sessionId === 'string' ? target.sessionId : ''
    if (sessionId.length === 0) {
      throw new FolderError('bad_request', 'workspaceId or sessionId is required.', 400)
    }
    const project = await projectForSession(sessionId)
    if (project === undefined) {
      throw new FolderError('session_not_found', 'The session has no workspace.', 404)
    }
    return { project, sessionId }
  }

  function releaseAgent(sessionId) {
    const registered = grants.get(sessionId)
    if (registered !== undefined) {
      for (const dispose of registered.values()) {
        try {
          dispose()
        } catch (error) {
          logWarn(ctx, `failed to release a writable root for ${sessionId}`, error)
        }
      }
      grants.delete(sessionId)
    }
    projectKeys.delete(sessionId)
  }

  async function applyGrantsToAgent(agent, project) {
    const sessionId = agent.session.id
    const previous = projectKeys.get(sessionId)
    if (previous !== undefined && previous !== project.key) releaseAgent(sessionId)
    projectKeys.set(sessionId, project.key)

    let registered = grants.get(sessionId)
    if (registered === undefined) {
      registered = new Map()
      grants.set(sessionId, registered)
    }

    const currentPaths = pathsOf(project.key)
    const currentSet = new Set(currentPaths)

    for (const [folder, dispose] of [...registered]) {
      if (currentSet.has(folder)) continue
      try {
        dispose()
      } catch (error) {
        logWarn(ctx, `failed to release ${folder} for ${sessionId}`, error)
      }
      registered.delete(folder)
    }

    for (const folder of currentPaths) {
      if (registered.has(folder)) continue
      if (!await isUsableDirectory(folder)) continue
      try {
        const dispose = ctx.sandboxPolicy.registerWritableRoot(agent.session, folder)
        if (typeof dispose === 'function') registered.set(folder, dispose)
      } catch (error) {
        logWarn(ctx, `failed to register ${folder} for ${sessionId}`, error)
      }
    }

    if (registered.size === 0) grants.delete(sessionId)
  }

  async function syncProject(projectKey) {
    for (const agent of ctx.agents.list()) {
      const sessionId = agent.session.id
      try {
        const project = await projectForAgent(agent)
        if (project?.key === projectKey) {
          await applyGrantsToAgent(agent, project)
        } else if (projectKeys.get(sessionId) === projectKey) {
          releaseAgent(sessionId)
        }
      } catch (error) {
        logWarn(ctx, `failed to synchronize ${sessionId}`, error)
      }
    }
  }

  function serializeProject(projectKey, task) {
    const previous = projectLocks.get(projectKey) ?? Promise.resolve()
    const result = previous.catch(() => {}).then(task)
    const tail = result.then(() => {}, () => {})
    projectLocks.set(projectKey, tail)
    tail.finally(() => {
      if (projectLocks.get(projectKey) === tail) projectLocks.delete(projectKey)
    })
    return result
  }

  async function writePaths(projectKey, paths) {
    if (paths.length === 0) {
      await folders.delete(projectKey)
    } else {
      await folders.put(projectKey, makeRecord(paths))
    }
  }

  async function resolveExistingFolder(input, primary) {
    const expanded = expandHome(input, os.homedir())
    if (expanded.length === 0) {
      throw new FolderError('bad_request', 'A folder path is required.', 400)
    }
    const candidate = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(primary, expanded)
    let resolved
    try {
      resolved = await fs.realpath(candidate)
    } catch (error) {
      const code = error?.code
      throw new FolderError(
        'folder_not_found',
        code === 'EACCES' || code === 'EPERM'
          ? 'The folder cannot be accessed.'
          : 'The selected folder does not exist.',
        404,
      )
    }
    let stat
    try {
      stat = await fs.stat(resolved)
    } catch {
      throw new FolderError('folder_not_found', 'The selected folder cannot be inspected.', 404)
    }
    if (!stat.isDirectory()) {
      throw new FolderError('not_a_directory', 'The selected path is not a folder.', 400)
    }
    return path.resolve(resolved)
  }

  async function matchStoredFolder(paths, input, primary) {
    const expanded = expandHome(input, os.homedir())
    if (expanded.length === 0) {
      throw new FolderError('bad_request', 'A folder path is required.', 400)
    }
    const lexical = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(primary, expanded)
    const candidates = new Set([expanded, lexical])
    if (!path.isAbsolute(expanded)) candidates.add(path.normalize(expanded))
    try {
      candidates.add(await fs.realpath(lexical))
    } catch {
      // Removing a folder that disappeared from disk is still allowed.
    }
    for (const candidate of candidates) {
      if (paths.includes(candidate)) return candidate
    }
    throw new FolderError(
      'folder_not_listed',
      'That folder is not attached to this workspace.',
      404,
    )
  }

  async function stateFor(project, sessionId) {
    const paths = pathsOf(project.key)
    const folderStates = await Promise.all(paths.map(async folder => ({
      path: folder,
      name: folderDisplayName(folder),
      available: await isUsableDirectory(folder),
    })))
    const live = sessionId === undefined ? undefined : ctx.agents.get(sessionId)
    const workingDirectory = live === undefined
      ? project.primary
      : (ctx.get('workingDirectory')?.get(live.session) ?? project.primary)
    let activeGrants
    if (sessionId !== undefined) {
      activeGrants = activeGrantsOf(sessionId)
    } else {
      const known = new Set()
      for (const [id, registered] of grants) {
        if (projectKeys.get(id) !== project.key) continue
        for (const folder of registered.keys()) known.add(folder)
      }
      activeGrants = [...known]
    }
    return {
      projectKey: project.key,
      workspaceId: project.workspaceId,
      workspaceTitle: project.workspaceTitle,
      primary: project.primary,
      workingDirectory,
      folders: folderStates,
      canManage: true,
      activeGrants,
    }
  }

  async function handleRequest(req, res, peer) {
    try {
      if (peer?.principal?.kind !== 'owner') {
        throw new FolderError(
          'forbidden',
          'Only the local workspace owner can view or change additional folders.',
          403,
        )
      }

      const url = new URL(req.url ?? ROUTE_PATH, 'http://dsh.invalid')

      if (req.method === 'GET') {
        const { project, sessionId } = await resolveRequestTarget({
          workspaceId: url.searchParams.get('workspaceId') ?? undefined,
          sessionId: url.searchParams.get('sessionId') ?? undefined,
        })
        sendJson(res, 200, { ok: true, state: await stateFor(project, sessionId) })
        return
      }

      if (req.method !== 'POST') {
        res.setHeader('allow', 'GET, POST')
        throw new FolderError('bad_request', 'Only GET and POST are supported.', 405)
      }

      const body = await readJsonBody(req)
      if (body.action !== 'add' && body.action !== 'remove' && body.action !== 'replace' && body.action !== 'preview') {
        throw new FolderError('bad_request', 'action must be "add", "remove", "replace", or "preview".', 400)
      }
      if (body.action === 'replace') {
        if (!Array.isArray(body.paths) || body.paths.length > 256) {
          throw new FolderError('bad_request', 'paths must be an array of at most 256 folder strings.', 400)
        }
        if (body.paths.some(entry => typeof entry !== 'string' || entry.trim().length === 0)) {
          throw new FolderError('bad_request', 'paths must contain only non-empty folder strings.', 400)
        }
      } else if (typeof body.path !== 'string') {
        throw new FolderError('bad_request', 'path must be a string.', 400)
      }

      const { project, sessionId } = await resolveRequestTarget(body)

      if (body.action === 'preview') {
        const resolved = await resolveExistingFolder(body.path, project.primary)
        // Reuse the same primary/root validation as an actual add without
        // persisting anything or checking against a draft the client owns.
        addStoredPath([], resolved, project.primary)
        sendJson(res, 200, {
          ok: true,
          folder: { path: resolved, name: folderDisplayName(resolved), available: true },
        })
        return
      }

      const state = await serializeProject(project.key, async () => {
        const current = pathsOf(project.key)
        let next
        if (body.action === 'add') {
          const resolved = await resolveExistingFolder(body.path, project.primary)
          next = addStoredPath(current, resolved, project.primary)
        } else if (body.action === 'remove') {
          const target = await matchStoredFolder(current, body.path, project.primary)
          next = removeStoredPath(current, target)
        } else {
          // A draft editor commits its whole visible set at once. Revalidate
          // every path and publish one canonical array in a single write.
          let candidate = []
          for (const raw of body.paths) {
            const resolved = await resolveExistingFolder(raw, project.primary)
            candidate = addStoredPath(candidate, resolved, project.primary)
          }
          next = candidate
        }
        await writePaths(project.key, next)
        await syncProject(project.key)
        return stateFor(project, sessionId)
      })

      sendJson(res, 200, { ok: true, state })
    } catch (error) {
      if (!(error instanceof FolderError)) {
        logWarn(ctx, 'request failed', error)
      }
      fail(res, error)
    }
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE_PATH,
    auth: 'required',
    handler: handleRequest,
  }), 'workspace-folders: owner-only HTTP API')

  ctx.systemPrompt.context({
    name: CONTEXT_NAME,
    order: ctx.systemPrompt.getContextOrder('SANDBOX_POLICY') - 1,
    required: true,
    interpolate: false,
    text: ({ agent }) => {
      if (agent === undefined) return ''
      const projectKey = projectKeys.get(agent.session.id)
      if (projectKey === undefined) return ''
      const paths = pathsOf(projectKey)
      if (paths.length === 0) return ''
      const workingDirectory = ctx.get('workingDirectory')?.get(agent.session) ?? projectKey
      return renderFolderContext(paths, workingDirectory)
    },
  })

  ctx.on('agent/created', async ({ agent }) => {
    try {
      const project = await projectForAgent(agent)
      if (project !== undefined) await applyGrantsToAgent(agent, project)
    } catch (error) {
      logWarn(ctx, `failed to initialize ${agent.session.id}`, error)
    }
  })

  ctx.on('agent/disposed', ({ agent }) => {
    releaseAgent(agent.session.id)
  })

  for (const agent of ctx.agents.list()) {
    try {
      const project = await projectForAgent(agent)
      if (project !== undefined) await applyGrantsToAgent(agent, project)
    } catch (error) {
      logWarn(ctx, `failed to initialize existing session ${agent.session.id}`, error)
    }
  }
}
