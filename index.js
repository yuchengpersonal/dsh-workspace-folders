import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  FolderError,
  addStoredPath,
  expandHome,
  folderDisplayName,
  isFilesystemRoot,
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
const PICK_ROUTE = '/api/workspace-folders/pick-folders'
const CONTEXT_NAME = 'workspace-folders:current'
const MAX_BODY_BYTES = 64 * 1024

// The DSH native picker asks for one directory. This companion panel keeps
// the same macOS AppKit affordances (including a working Go to Folder field)
// but opts into the multiple selection that "Add workspace" needs.
const MAC_MULTI_PANEL = `
ObjC.import('AppKit');
function run(argv) {
  var app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  var mainMenu = $.NSMenu.alloc.init;
  mainMenu.addItem($.NSMenuItem.alloc.init);
  var editMenu = $.NSMenu.alloc.initWithTitle('Edit');
  var editItem = $.NSMenuItem.alloc.init;
  editItem.submenu = editMenu;
  mainMenu.addItem(editItem);
  editMenu.addItemWithTitleActionKeyEquivalent('Undo', 'undo:', 'z');
  editMenu.addItemWithTitleActionKeyEquivalent('Redo', 'redo:', 'Z');
  editMenu.addItemWithTitleActionKeyEquivalent('Cut', 'cut:', 'x');
  editMenu.addItemWithTitleActionKeyEquivalent('Copy', 'copy:', 'c');
  editMenu.addItemWithTitleActionKeyEquivalent('Paste', 'paste:', 'v');
  editMenu.addItemWithTitleActionKeyEquivalent('Select All', 'selectAll:', 'a');
  app.mainMenu = mainMenu;
  var panel = $.NSOpenPanel.openPanel;
  panel.canChooseFiles = false;
  panel.canChooseDirectories = true;
  panel.canCreateDirectories = true;
  panel.allowsMultipleSelection = true;
  panel.message = argv[0];
  $.NSOperationQueue.mainQueue.addOperationWithBlock(function() {
    app.activateIgnoringOtherApps(true);
  });
  if (panel.runModal !== $.NSModalResponseOK) return '';
  var urls = panel.URLs;
  var paths = [];
  for (var i = 0; i < urls.count; i++) paths.push(ObjC.unwrap(urls.objectAtIndex(i).path));
  return JSON.stringify(paths);
}
`

function runExecutable(command, args, signal) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { encoding: 'utf8', maxBuffer: 1024 * 1024, windowsHide: true, signal }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
  })
}

async function pickFoldersNative(title, signal) {
  if (process.platform !== 'darwin') {
    throw new FolderError('picker_unsupported', 'This host has no multi-folder native picker.', 501)
  }
  const stdout = await runExecutable('/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_MULTI_PANEL, title], signal)
  if (stdout.trim().length === 0) return []
  let paths
  try {
    paths = JSON.parse(stdout)
  } catch {
    throw new FolderError('picker_failed', 'The folder chooser returned an unexpected result.', 500)
  }
  if (!Array.isArray(paths) || paths.some(item => typeof item !== 'string')) {
    throw new FolderError('picker_failed', 'The folder chooser returned an unexpected result.', 500)
  }
  return paths
}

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
  /** @type {Map<string, any>} */
  const boundProjects = new Map()
  /** @type {Map<string, Promise<void>>} */
  const projectLocks = new Map()
  /** @type {Map<string, Promise<void>>} */
  const sessionLocks = new Map()
  const disposedAgents = new WeakSet()
  let pickerRunning = false
  let activePickerController = null
  ctx.effect(() => () => {
    activePickerController?.abort()
    activePickerController = null
  }, 'workspace-folders: abort active folder chooser')

  const pathsOf = key => {
    const record = folders.get(key)
    return record === undefined ? [] : record.paths.slice()
  }

  function primaryOf(project) {
    const record = folders.get(project.key)
    return record?.primary ?? project.workspacePath
  }

  function sourcePathsOf(project) {
    const record = folders.get(project.key)
    return [primaryOf(project), ...(record?.paths ?? [])]
  }

  function isLiveAgent(agent) {
    return !disposedAgents.has(agent) && ctx.agents.get(agent.session.id) === agent
  }

  function workingDirectoryOf(agent, project) {
    return ctx.get('workingDirectory')?.get(agent.session)
      ?? agent.session.header?.cwd
      ?? primaryOf(project)
  }

  const activeGrantsOf = sessionId => [...(grants.get(sessionId)?.keys() ?? [])]

  async function workspaceProject(workspace) {
    return {
      key: `workspace:${workspace.id}`,
      workspaceId: workspace.id,
      workspaceTitle: workspace.title ?? null,
      workspacePath: await canonicalDirectory(workspace.path),
    }
  }

  async function directoryProject(directory) {
    const primary = await canonicalDirectory(directory)
    return {
      key: `directory:${primary}`,
      workspaceId: null,
      workspaceTitle: null,
      workspacePath: primary,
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
    boundProjects.delete(sessionId)
  }

  async function applyGrantsToAgent(agent, project) {
    const sessionId = agent.session.id
    if (!isLiveAgent(agent)) return false
    const previous = boundProjects.get(sessionId)
    if (previous !== undefined && previous.key !== project.key) releaseAgent(sessionId)
    boundProjects.set(sessionId, project)

    let registered = grants.get(sessionId)
    if (registered === undefined) {
      registered = new Map()
      grants.set(sessionId, registered)
    }

    // Every source folder is shared by the whole workspace. A session's own
    // working directory is already an implicit root; grant the remaining
    // sources. This also covers existing sessions after a primary change and
    // worktree sessions whose cwd is no longer the workspace's primary.
    const currentDirectory = await canonicalDirectory(workingDirectoryOf(agent, project))
    if (!isLiveAgent(agent)) return false
    const desired = new Set(sourcePathsOf(project).filter(folder => folder !== currentDirectory))

    for (const [folder, dispose] of [...registered]) {
      if (desired.has(folder)) continue
      try {
        dispose()
      } catch (error) {
        logWarn(ctx, `failed to release ${folder} for ${sessionId}`, error)
      }
      registered.delete(folder)
    }

    for (const folder of desired) {
      if (registered.has(folder)) continue
      if (!await isUsableDirectory(folder)) continue
      if (!isLiveAgent(agent)) return false
      try {
        const dispose = ctx.sandboxPolicy.registerWritableRoot(agent.session, folder)
        if (typeof dispose === 'function') registered.set(folder, dispose)
      } catch (error) {
        logWarn(ctx, `failed to register ${folder} for ${sessionId}`, error)
      }
    }

    if (registered.size === 0) grants.delete(sessionId)
    return true
  }

  async function syncProject(projectKey) {
    for (const agent of ctx.agents.list()) {
      const sessionId = agent.session.id
      try {
        await serializeSession(sessionId, async () => {
          if (!isLiveAgent(agent)) return
          const project = await projectForAgent(agent)
          if (project?.key === projectKey) {
            await applyPrimaryToAgent(agent, project)
            await applyGrantsToAgent(agent, project)
          } else if (boundProjects.get(sessionId)?.key === projectKey) {
            releaseAgent(sessionId)
          }
        })
      } catch (error) {
        logWarn(ctx, `failed to synchronize ${sessionId}`, error)
      }
    }
  }

  function serializeSession(sessionId, task) {
    const previous = sessionLocks.get(sessionId) ?? Promise.resolve()
    const result = previous.catch(() => {}).then(task)
    const tail = result.then(() => {}, () => {})
    sessionLocks.set(sessionId, tail)
    tail.finally(() => {
      if (sessionLocks.get(sessionId) === tail) sessionLocks.delete(sessionId)
    })
    return result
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

  async function writeSelection(project, paths, primary) {
    const override = primary === project.workspacePath ? undefined : primary
    if (paths.length === 0 && override === undefined) {
      await folders.delete(project.key)
    } else {
      await folders.put(project.key, makeRecord(paths, override))
    }
  }

  async function resolveRequestedPrimary(input, project) {
    if (input === undefined) return primaryOf(project)
    if (typeof input !== 'string' || input.trim().length === 0) {
      throw new FolderError('bad_request', 'primary must be a non-empty folder string.', 400)
    }
    if (project.workspaceId === null) {
      throw new FolderError('bad_request', 'primary can only be changed for a workspace.', 400)
    }
    const current = primaryOf(project)
    if (input === current) return current
    const resolved = await resolveExistingFolder(input, current)
    if (isFilesystemRoot(resolved)) {
      throw new FolderError('folder_is_root', 'A filesystem root cannot be used as the primary folder.', 400)
    }
    return resolved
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
    const primary = primaryOf(project)
    const folderStates = await Promise.all(paths.map(async folder => ({
      path: folder,
      name: folderDisplayName(folder),
      available: await isUsableDirectory(folder),
    })))
    const primaryAvailable = await isUsableDirectory(primary)
    const live = sessionId === undefined ? undefined : ctx.agents.get(sessionId)
    const workingDirectory = live === undefined
      ? primary
      : workingDirectoryOf(live, project)
    let activeGrants
    if (sessionId !== undefined) {
      activeGrants = activeGrantsOf(sessionId)
    } else {
      const known = new Set()
      for (const [id, registered] of grants) {
        if (boundProjects.get(id)?.key !== project.key) continue
        for (const folder of registered.keys()) known.add(folder)
      }
      activeGrants = [...known]
    }
    return {
      projectKey: project.key,
      workspaceId: project.workspaceId,
      workspaceTitle: project.workspaceTitle,
      workspacePath: project.workspacePath,
      primary,
      primaryAvailable,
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
        const primary = await resolveRequestedPrimary(body.primary, project)
        const resolved = await resolveExistingFolder(body.path, primary)
        // Reuse the same primary/root validation as an actual add without
        // persisting anything or checking against a draft the client owns.
        addStoredPath([], resolved, primary)
        sendJson(res, 200, {
          ok: true,
          folder: { path: resolved, name: folderDisplayName(resolved), available: true },
        })
        return
      }

      const state = await serializeProject(project.key, async () => {
        const current = pathsOf(project.key)
        let next
        let nextPrimary = primaryOf(project)
        if (body.action === 'add') {
          const resolved = await resolveExistingFolder(body.path, nextPrimary)
          next = addStoredPath(current, resolved, nextPrimary)
        } else if (body.action === 'remove') {
          const target = await matchStoredFolder(current, body.path, nextPrimary)
          next = removeStoredPath(current, target)
        } else {
          // A draft editor commits its whole visible source set at once.
          // Revalidate every path and the primary, then publish one record in
          // a single durable write. Omitting primary keeps the current value
          // for older clients.
          nextPrimary = await resolveRequestedPrimary(body.primary, project)
          let candidate = []
          for (const raw of body.paths) {
            const resolved = await resolveExistingFolder(raw, nextPrimary)
            candidate = addStoredPath(candidate, resolved, nextPrimary)
          }
          next = candidate
        }
        await writeSelection(project, next, nextPrimary)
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

  async function handlePickFoldersRequest(req, res, peer) {
    try {
      if (peer?.principal?.kind !== 'owner') {
        throw new FolderError('forbidden', 'Only the local workspace owner can choose workspace folders.', 403)
      }
      if (req.method !== 'POST') {
        res.setHeader('allow', 'POST')
        throw new FolderError('bad_request', 'Only POST is supported.', 405)
      }
      const body = await readJsonBody(req)
      let title = 'Select Workspace Folders'
      if (body.title !== undefined) {
        if (typeof body.title !== 'string') {
          throw new FolderError('bad_request', 'title must be a string.', 400)
        }
        if (body.title.trim().length > 0) title = body.title.trim().slice(0, 160)
      }
      if (pickerRunning) {
        throw new FolderError('picker_busy', 'A folder chooser is already open.', 409)
      }
      pickerRunning = true
      const controller = new AbortController()
      activePickerController = controller
      const abortIfResponseClosed = () => {
        // A page reload, HMR plugin unload, or aborted fetch closes the
        // response while the panel is still open. Do not leave osascript
        // behind in that case; ours is owned by this request.
        if (!res.writableEnded) controller.abort()
      }
      res.on('close', abortIfResponseClosed)
      let picked
      try {
        picked = await pickFoldersNative(title, controller.signal)
      } catch (error) {
        if (controller.signal.aborted) return
        if (error instanceof FolderError) throw error
        logWarn(ctx, 'multi-folder picker failed', error)
        throw new FolderError('picker_failed', 'The folder chooser could not be opened.', 500)
      } finally {
        res.off('close', abortIfResponseClosed)
        if (activePickerController === controller) activePickerController = null
        pickerRunning = false
      }
      if (res.writableEnded || res.destroyed) return
      const folders = []
      const seen = new Set()
      for (const raw of picked) {
        const resolved = await resolveExistingFolder(raw, raw)
        if (seen.has(resolved)) continue
        seen.add(resolved)
        folders.push({ path: resolved, name: folderDisplayName(resolved), available: true })
      }
      sendJson(res, 200, { ok: true, folders })
    } catch (error) {
      if (!(error instanceof FolderError)) logWarn(ctx, 'pick request failed', error)
      fail(res, error)
    }
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: PICK_ROUTE,
    auth: 'required',
    handler: handlePickFoldersRequest,
  }), 'workspace-folders: owner-only multi-folder picker API')

  function isTopLevelSession(agent) {
    const header = agent.session.header
    return header !== undefined
      && header.origin === undefined
      && (header.delegationDepth ?? 0) === 0
  }

  function isBlankSession(agent) {
    try {
      const boundary = ctx.agents.turnBoundaryOf?.(agent.session)
      return boundary !== undefined
        && boundary.openTurnStartSeq === null
        && boundary.lastTurn === 0
    } catch {
      return false
    }
  }

  // DSH "New chat" can reuse an existing blank Session. Blank means the Host's
  // own turn-boundary state (no turn/start), so a top-level blank has no
  // conversation content and follows the workspace primary on creation,
  // resume/reuse, and a primary change. Non-blank sessions and their worktrees
  // are never moved. The immutable header still identifies the workspace.
  async function applyPrimaryToAgent(agent, project) {
    if (project.workspaceId === null || !isTopLevelSession(agent) || !isBlankSession(agent)) return false
    if (!isLiveAgent(agent)) return false
    const primary = primaryOf(project)
    const workingDirectory = ctx.get('workingDirectory')
    if (workingDirectory === undefined || typeof workingDirectory.set !== 'function') return false
    const current = workingDirectory.get(agent.session) ?? agent.session.header?.cwd
    if (typeof current !== 'string') return false
    const currentDirectory = await canonicalDirectory(current)
    if (!isLiveAgent(agent)) return false
    if (currentDirectory === primary) return false
    // DSH Forge may enter a worktree before the first turn while the Session is
    // still blank. Only directories that are this project's workspace directory
    // or attached sources follow primary; a worktree path outside that set must
    // keep its cwd. This also preserves the previous primary across a switch
    // because it stays attached as a source.
    const allowed = new Set(sourcePathsOf(project))
    allowed.add(project.workspacePath)
    if (!allowed.has(currentDirectory)) return false
    if (!await isUsableDirectory(primary)) return false
    if (!isLiveAgent(agent)) return false
    try {
      await workingDirectory.set(agent, primary)
      return true
    } catch (error) {
      logWarn(ctx, `failed to apply the primary folder to ${agent.session.id}`, error)
      return false
    }
  }

  ctx.systemPrompt.context({
    name: CONTEXT_NAME,
    order: ctx.systemPrompt.getContextOrder('SANDBOX_POLICY') - 1,
    required: true,
    interpolate: false,
    text: ({ agent }) => {
      if (agent === undefined) return ''
      const project = boundProjects.get(agent.session.id)
      if (project === undefined) return ''
      const paths = pathsOf(project.key)
      const primary = primaryOf(project)
      if (paths.length === 0 && primary === project.workspacePath) return ''
      return renderFolderContext(primary, paths, workingDirectoryOf(agent, project))
    },
  })

  ctx.on('agent/created', async ({ agent }) => {
    const sessionId = agent.session.id
    try {
      await serializeSession(sessionId, async () => {
        if (!isLiveAgent(agent)) return
        const project = await projectForAgent(agent)
        if (project !== undefined) {
          await applyPrimaryToAgent(agent, project)
          await applyGrantsToAgent(agent, project)
        }
      })
    } catch (error) {
      logWarn(ctx, `failed to initialize ${sessionId}`, error)
    }
  })

  // A Host move (worktree enter/exit, recovery, or another plugin's change)
  // changes which source is implicit as the session root. Recompute the
  // remaining grants queued behind any in-flight session initialization.
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'workspace-root/change') return
    const agent = ctx.agents.get(session.id)
    const project = boundProjects.get(session.id)
    if (agent === undefined || project === undefined) return
    void serializeSession(session.id, async () => {
      if (!isLiveAgent(agent)) return
      const current = await projectForAgent(agent)
      if (current?.key !== project.key) return
      await applyGrantsToAgent(agent, current)
    }).catch(error => {
      logWarn(ctx, `failed to resynchronize ${session.id} after a directory change`, error)
    })
  })

  ctx.on('agent/disposed', async ({ agent }) => {
    disposedAgents.add(agent)
    await serializeSession(agent.session.id, () => releaseAgent(agent.session.id))
  })

  for (const agent of ctx.agents.list()) {
    const sessionId = agent.session.id
    try {
      await serializeSession(sessionId, async () => {
        if (!isLiveAgent(agent)) return
        const project = await projectForAgent(agent)
        if (project !== undefined) {
          await applyPrimaryToAgent(agent, project)
          await applyGrantsToAgent(agent, project)
        }
      })
    } catch (error) {
      logWarn(ctx, `failed to initialize existing session ${sessionId}`, error)
    }
  }
}
