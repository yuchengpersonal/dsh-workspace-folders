import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function loadClient({ backend, react } = {}) {
  let captured
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(spec) {
          captured = spec
        },
      },
    },
  }
  sandbox.globalThis = sandbox
  if (backend !== undefined) sandbox.__DSH_DIRECTORY_PICKER_BACKEND__ = { kind: backend }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.ok(captured, 'client.js registers a module')
  assert.equal(captured.id, '@yuchengpersonal/dsh-workspace-folders')

  const reactStub = react ?? {
    createElement: () => null,
    useCallback: callback => callback,
    useEffect: () => {},
    useId: () => 'test-id',
    useLayoutEffect: () => {},
    useRef: () => ({ current: null }),
    useState: value => [value, () => {}],
    useSyncExternalStore: (subscribe, getSnapshot) => getSnapshot(),
  }
  return {
    plugin: captured.factory(id => {
      assert.equal(id, 'react')
      return reactStub
    }),
    sandbox,
  }
}

function applyClient(plugin, sandbox, services = {}) {
  const effects = []
  const dictionaries = []
  const slots = []
  const slotInjections = []
  const menuContributions = []
  const notifications = []
  let css = ''
  let removed = 0
  let boundNamespace
  let translator
  const sandboxDocument = {
    createElement() {
      return {
        dataset: {},
        textContent: '',
        remove() {
          removed += 1
        },
      }
    },
    head: {
      appendChild(element) {
        css = element.textContent
      },
    },
  }
  const ctx = {
    remote: services.remote,
    get(name) {
      return services[name]
    },
    effect(factory) {
      const disposer = factory()
      effects.push(disposer)
      return disposer
    },
    slots: {
      inject(name, callback) {
        slotInjections.push(name)
        callback()
        return () => {}
      },
      register(meta, component) {
        slots.push({ meta, component })
        return () => {}
      },
    },
    locale: {
      register(namespace, dicts) {
        dictionaries.push({ namespace, ...dicts })
        boundNamespace = namespace
        return () => {}
      },
      bind(namespace) {
        boundNamespace = namespace
        translator = (key, params) => key
        return translator
      },
    },
    contextMenus: {
      register(contribution) {
        menuContributions.push(contribution)
        return () => {}
      },
      notify(text, success) {
        notifications.push({ text, success })
      },
    },
    uiWorkspace: {
      pickDirectory() {
        return Promise.resolve(null)
      },
    },
  }
  // Expose a minimal DOM only for the style effect. It is set on the vm
  // sandbox object (the factory's own global), not on the test process.
  sandbox.document = sandboxDocument
  plugin.apply(ctx)
  return {
    effects,
    dictionaries,
    slots,
    slotInjections,
    menuContributions,
    notifications,
    css,
    removed: () => removed,
    boundNamespace,
    translator,
  }
}

test('client contributes a workspace menu action and its editor overlay (not a composer dock)', () => {
  const { plugin, sandbox } = loadClient()
  assert.deepEqual([...plugin.inject], ['slots', 'locale', 'uiWorkspace', 'contextMenus', 'remote', 'remote.workspace'])
  assert.ok(plugin.inject.includes('remote.workspace'), 'nested Remote namespace requires its own Cordis inject')
  assert.equal(typeof plugin.apply, 'function')
  const runtime = applyClient(plugin, sandbox)

  assert.ok(!runtime.slotInjections.includes('conversation.input.dock'))
  assert.deepEqual([...runtime.slotInjections].sort(), ['contextMenu.icon', 'shell.overlay'].sort())
  assert.equal(runtime.slots.length, 2)

  const overlay = runtime.slots.find(slot => slot.meta.name === 'shell.overlay')
  assert.ok(overlay, 'editor registers in shell.overlay')
  assert.equal(overlay.meta.id, 'workspace-folders-editor')
  assert.equal(overlay.meta.locale, 'workspaceFolders')
  assert.equal(typeof overlay.component, 'function')

  const icon = runtime.slots.find(slot => slot.meta.name === 'contextMenu.icon')
  assert.ok(icon, 'folder menu icon registers')
  assert.equal(icon.meta.key, 'workspace.folders')

  assert.equal(runtime.menuContributions.length, 1)
  const contribution = runtime.menuContributions[0]
  assert.equal(contribution.id, 'workspace.folders')
  assert.equal(contribution.target, 'workspace')
  assert.equal(contribution.order, 150)
  assert.equal(typeof contribution.resolve, 'function')
  assert.equal(typeof contribution.observe, 'function')
  const actions = contribution.resolve({ workspaceId: 'ws-1', path: '/tmp/primary', displayTitle: 'Demo' })
  assert.equal(actions.length, 1)
  assert.equal(actions[0].id, 'edit')
  assert.equal(actions[0].label, 'menu.edit')
  assert.equal(actions[0].icon.key, 'workspace.folders')
  assert.equal(typeof actions[0].run, 'function')
  // Executing the menu callback only opens the local overlay store; it performs
  // no network request until the overlay is rendered.
  actions[0].run()

  assert.equal(runtime.dictionaries.length, 1)
  const dictionaries = runtime.dictionaries[0]
  assert.equal(dictionaries.namespace, 'workspaceFolders')
  assert.equal(runtime.boundNamespace, 'workspaceFolders')
  const en = dictionaries.en
  const zh = dictionaries.zh
  assert.deepEqual([...Object.keys(en)].sort(), [...Object.keys(zh)].sort())

  const literalKeys = new Set([...source.matchAll(/\bt\('([a-zA-Z0-9_.]+)'/g)].map(match => match[1]))
  for (const key of literalKeys) {
    assert.ok(Object.hasOwn(en, key), `English dictionary lacks literal key ${key}`)
    assert.ok(Object.hasOwn(zh, key), `Chinese dictionary lacks literal key ${key}`)
  }
  assert.ok(en['dialog.remove'].includes('{path}'))
  assert.ok(zh['dialog.remove'].includes('{path}'))
  assert.ok(en['menu.edit'].length > 0)
  assert.ok(en['dialog.title'].length > 0)
  assert.equal(en['menu.edit'], 'Manage folders')
  assert.equal(zh['menu.edit'], '管理文件夹')
  assert.equal(zh['dialog.hint'], '由此工作区的所有会话共享。')
  assert.equal(en['dialog.makePrimary'], 'Make primary')
  assert.equal(zh['dialog.makePrimary'], '设为主文件夹')
  assert.equal(en['dialog.primaryHint'], undefined)
  assert.equal(zh['dialog.primaryHint'], undefined)
  assert.ok(!source.includes('新会话从主文件夹开始'))
  assert.ok(zh['status.primary'].includes('{name}'))

  // Every locale effect, style effect, and menu contribution cleans up.
  assert.ok(runtime.effects.length >= 3)
  assert.equal(runtime.removed(), 0)
  for (const dispose of runtime.effects) {
    if (typeof dispose === 'function') dispose()
  }
  assert.equal(runtime.removed(), 1)
})

test('client uses the DSH modal pattern, theme tokens, and multi-folder add flow', () => {
  const { plugin, sandbox } = loadClient()
  const runtime = applyClient(plugin, sandbox)
  const css = runtime.css
  assert.ok(!source.includes('conversation.input.dock'))
  assert.ok(!source.includes('dsh-composer-side-clearance'))
  for (const token of [
    '--dsh-frame-overlay-top',
    '--dsw-alias-bg-mask-1',
    '--dsw-mask-blur',
    '--dsw-elevation-prominent',
    '--dsw-radius-panel',
    '--dsw-radius-md',
    '--dsw-focus-ring-color',
    '--dsw-alias-bg-layer-2',
    '--dsw-alias-bg-layer-1',
    '--dsw-alias-state-error-primary',
  ]) {
    assert.ok(css.includes(token), `CSS should use DSH token ${token}`)
  }
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/)
  assert.doesNotMatch(css, /\brgba?\(/)
  assert.doesNotMatch(css, /\bhsla?\(/)
  assert.ok(!source.includes('@deepseek-ai/dsh-client-ui-primitives'))
  assert.ok(!source.includes('document.body.appendChild'))
  for (const marker of [
    "role: 'dialog'",
    "'aria-modal': true",
    "'aria-labelledby'",
    "'aria-describedby'",
    "'aria-live'",
    "role: 'status'",
    "'aria-busy'",
    "event.key === 'Escape'",
    "event.key !== 'Tab'",
  ]) {
    assert.ok(source.includes(marker), `missing accessible marker: ${marker}`)
  }
  assert.ok(source.includes("action: 'preview'"))
  assert.ok(source.includes("action: 'replace'"))
  assert.match(source, /function makePrimary\(folder\)/)
  assert.match(source, /const previousPrimary = draftPrimary/)
  assert.match(source, /primary: draftPrimary,[\s\S]*?paths: draftFolders\.map/)
  assert.ok(source.includes('state.primaryAvailable'))
  assert.ok(source.includes('dialog.makePrimaryLabel'))
  assert.match(source, /async function addFolder\(\)[\s\S]*await pickFolders\(\)/)
  assert.ok(source.includes('status.addedMany'))
  assert.ok(source.includes('picker_unsupported'))
  const listStart = source.indexOf("h('ul', { className: 'wsf-editor-list' },")
  const listEnd = source.indexOf('...draftFolders.map', listStart)
  const primaryRowSource = source.slice(listStart, listEnd)
  assert.ok(primaryRowSource.includes('draftPrimary'))
  assert.ok(!primaryRowSource.includes('state.primary'))
  assert.ok(source.includes('draftPrimaryAvailable'))
  assert.match(source, /throw makeError\('picker_failed'\)/)
  assert.match(source, /async function addFolder\(\)[\s\S]*await pickDirectory\(\)[\s\S]*action: 'preview'/)
  // The add-folder control opens the native folder chooser directly: no
  // editable path field, no separate "add to list" step.
  assert.ok(!source.includes("type: 'text'"))
  assert.ok(!source.includes('wsf-editor-add-panel'))
  assert.ok(!source.includes('dialog.pathPlaceholder'))
  assert.ok(!source.includes('dialog.addConfirm'))
})


test('native directory flow adds multi-folder workspace selection without replacing the browse backend', () => {
  const names = [
    'sidebar.workspaces.directoryFlow',
    'workspace.picker.directoryFlow',
    'conversation.hero.workspace.directoryFlow',
  ]
  const { plugin, sandbox } = loadClient({ backend: 'native' })
  const accessCalls = []
  const remoteAccess = {
    whenAccess(action, callback) {
      accessCalls.push(action)
      const disposers = callback()
      assert.equal(disposers.length, 3)
      assert.ok(disposers.every(dispose => typeof dispose === 'function'))
      return () => {}
    },
  }
  const runtime = applyClient(plugin, sandbox, { remoteAccess })
  assert.deepEqual(accessCalls, ['directoryPicker/pick'])
  for (const name of names) {
    assert.ok(runtime.slotInjections.includes(name), `native flow injects ${name}`)
    const entry = runtime.slots.find(slot => slot.meta.name === name)
    assert.ok(entry, `native flow registers ${name}`)
    assert.equal(entry.meta.priority, -100)
    assert.equal(entry.meta.locale, 'workspaceFolders')
    assert.equal(typeof entry.component, 'function')
  }
  assert.equal(runtime.slots.length, 5)

  const denied = loadClient({ backend: 'native' })
  const deniedRuntime = applyClient(denied.plugin, denied.sandbox, {
    remoteAccess: { whenAccess: () => () => {} },
  })
  assert.deepEqual([...deniedRuntime.slotInjections].sort(), ['contextMenu.icon', 'shell.overlay'].sort())

  const browse = loadClient({ backend: 'browse' })
  const browseRuntime = applyClient(browse.plugin, browse.sandbox)
  assert.deepEqual([...browseRuntime.slotInjections].sort(), ['contextMenu.icon', 'shell.overlay'].sort())
})

function createHookRuntime() {
  const refs = []
  const states = []
  const effects = []
  const effectDeps = []
  let index = 0
  const depsChanged = (previous, next) => {
    if (previous === undefined || !Array.isArray(next)) return true
    return previous.length !== next.length || previous.some((value, position) => !Object.is(value, next[position]))
  }
  const react = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children }
    },
    useCallback(callback) {
      index += 1
      return callback
    },
    useEffect(effect, deps) {
      const position = index++
      if (depsChanged(effectDeps[position], deps)) effects.push({ position, deps, effect })
      return () => {}
    },
    useId() {
      const id = `id-${index}`
      index += 1
      return id
    },
    useLayoutEffect() {
      index += 1
    },
    useRef(initial) {
      const position = index++
      if (!(position in refs)) refs[position] = { current: initial }
      return refs[position]
    },
    useState(initial) {
      const position = index++
      if (!(position in states)) states[position] = typeof initial === 'function' ? initial() : initial
      const value = states[position]
      return [value, next => { states[position] = typeof next === 'function' ? next(value) : next }]
    },
    useSyncExternalStore(subscribe, getSnapshot) {
      return getSnapshot()
    },
  }
  return {
    react,
    run(component, props) {
      index = 0
      effects.length = 0
      const output = component(props)
      for (const task of effects.splice(0)) {
        effectDeps[task.position] = task.deps === undefined ? undefined : [...task.deps]
        task.effect()
      }
      return output
    },
  }
}

function elementsOfType(node, type, found = []) {
  if (node === null || node === undefined || typeof node !== 'object') return found
  if (node.type === type) found.push(node)
  for (const child of node.children ?? []) elementsOfType(child, type, found)
  return found
}

test('native Add workspace multi-select opens a create draft and submits the created workspace + extras', async () => {
  const hooks = createHookRuntime()
  const { plugin, sandbox } = loadClient({ backend: 'native', react: hooks.react })
  const createdWith = []
  const deletedWith = []
  const remote = {
    workspace: {
      async create(input) {
        createdWith.push(input.path)
        return { ok: true, value: { workspace: { workspaceId: 'ws-created', path: input.path }, created: true } }
      },
    },
  }
  const workspaces = {
    async delete(workspaceId) {
      deletedWith.push(workspaceId)
    },
  }
  const runtime = applyClient(plugin, sandbox, { remote, workspaces })
  const overlay = runtime.slots.find(slot => slot.meta.id === 'workspace-folders-editor')
  const flowSlot = runtime.slots.find(slot => slot.meta.name === 'sidebar.workspaces.directoryFlow')
  assert.ok(overlay)
  assert.ok(flowSlot)

  const fetches = []
  sandbox.fetch = async (url, options = {}) => {
    const body = options.body === undefined ? null : JSON.parse(options.body)
    if (url === '/api/workspace-folders/pick-folders') {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          folders: [
            { path: '/private/tmp/one', name: 'one', available: true },
            { path: '/private/tmp/two', name: 'two', available: true },
          ],
        }),
      }
    }
    fetches.push({ url, body })
    return { ok: true, json: async () => ({ ok: true, state: {} }) }
  }

  const picked = []
  const cancelled = []
  const errors = []
  const flowElement = flowSlot.component({
    open: true,
    t: key => key,
    onPicked: path => picked.push(path),
    onCancel: () => cancelled.push(true),
    onError: message => errors.push(message),
  })
  hooks.run(flowElement.type, flowElement.props)
  await new Promise(resolve => setTimeout(resolve, 30))

  // The flow uses the multi-folder pick and hands all but the first selected
  // directory to the existing editor store as a workspace-creation draft.
  const store = overlay.component({ t: key => key }).props.store
  const draft = store.getSnapshot()
  assert.equal(draft.mode, 'create')
  assert.equal(draft.primary, '/private/tmp/one')
  assert.deepEqual(draft.folders.map(folder => folder.path), ['/private/tmp/two'])
  assert.deepEqual(picked, [])
  assert.deepEqual(cancelled, [])
  assert.deepEqual(errors, [])

  const overlayElement = overlay.component({ t: key => key })
  const overlayOutput = hooks.run(overlayElement.type, overlayElement.props)
  assert.equal(overlayOutput.type.name, 'WorkspaceFoldersEditorDialog')

  const dialogTree = hooks.run(overlayOutput.type, overlayOutput.props)
  const buttons = elementsOfType(dialogTree, 'button')
  const createButton = buttons.find(button => JSON.stringify(button.children).includes('dialog.create'))
  assert.ok(createButton)
  assert.equal(createButton.props.disabled, false)

  createButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 50))

  assert.deepEqual(createdWith, ['/private/tmp/one'])
  assert.deepEqual(deletedWith, [])
  assert.deepEqual(fetches, [{
    url: '/api/workspace-folders',
    body: {
      action: 'replace',
      workspaceId: 'ws-created',
      primary: '/private/tmp/one',
      paths: ['/private/tmp/two'],
    },
  }])
  assert.deepEqual(picked, ['/private/tmp/one'])
  assert.deepEqual(runtime.notifications, [{ text: 'status.created', success: true }])
  assert.equal(store.getSnapshot(), null)
})

test('create draft refuses an existing workspace from the authoritative created flag, despite an empty client list', async () => {
  const hooks = createHookRuntime()
  const { plugin, sandbox } = loadClient({ backend: 'native', react: hooks.react })
  const remoteCalls = []
  const deletedWith = []
  const fetched = []
  const remote = {
    workspace: {
      async create(input) {
        remoteCalls.push(input.path)
        return {
          ok: true,
          value: { workspace: { workspaceId: 'ws-existing', path: input.path }, created: false },
        }
      },
    },
  }
  const runtime = applyClient(plugin, sandbox, {
    remote,
    workspaces: { async delete(workspaceId) { deletedWith.push(workspaceId) } },
  })
  const overlay = runtime.slots.find(slot => slot.meta.id === 'workspace-folders-editor')
  sandbox.fetch = async (...args) => {
    fetched.push(args)
    return { ok: true, json: async () => ({ ok: true, state: {} }) }
  }

  const store = overlay.component({ t: key => key }).props.store
  const picked = []
  store.open({
    mode: 'create',
    path: '/private/tmp/existing',
    primary: '/private/tmp/existing',
    primaryAvailable: true,
    folders: [{ path: '/private/tmp/extra', name: 'extra', available: true }],
    onPicked: path => picked.push(path),
    onCancel: () => {},
  })
  const overlayElement = overlay.component({ t: key => key })
  const dialogElement = hooks.run(overlayElement.type, overlayElement.props)
  let dialogTree = hooks.run(dialogElement.type, dialogElement.props)
  const createButton = elementsOfType(dialogTree, 'button')
    .find(button => JSON.stringify(button.children).includes('dialog.create'))
  assert.ok(createButton)
  createButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 50))
  dialogTree = hooks.run(dialogElement.type, dialogElement.props)

  assert.deepEqual(remoteCalls, ['/private/tmp/existing'])
  assert.deepEqual(fetched, [], 'a pre-existing workspace must never receive a folder replace')
  assert.deepEqual(deletedWith, [])
  assert.deepEqual(picked, [])
  assert.ok(JSON.stringify(dialogTree).includes('error.workspace_exists'))
  assert.ok(store.getSnapshot() !== null, 'the create draft stays open for correction')
})

test('create draft keeps an uncertain network failure and rolls back only a definite pre-write rejection before retry', async () => {
  const hooks = createHookRuntime()
  const { plugin, sandbox } = loadClient({ backend: 'native', react: hooks.react })
  const remoteCalls = []
  const deletedWith = []
  const replaces = []
  const remote = {
    workspace: {
      async create(input) {
        remoteCalls.push(input.path)
        return {
          ok: true,
          value: { workspace: { workspaceId: 'ws-created', path: input.path }, created: true },
        }
      },
    },
  }
  const runtime = applyClient(plugin, sandbox, {
    remote,
    workspaces: { async delete(workspaceId) { deletedWith.push(workspaceId) } },
  })
  const overlay = runtime.slots.find(slot => slot.meta.id === 'workspace-folders-editor')
  let replaceMode = 'network'
  sandbox.fetch = async (url, options = {}) => {
    const body = JSON.parse(options.body)
    assert.equal(url, '/api/workspace-folders')
    assert.equal(body.action, 'replace')
    replaces.push(body)
    if (replaceMode === 'network') throw new TypeError('network unavailable')
    if (replaceMode === 'reject') {
      return { ok: false, json: async () => ({ ok: false, error: { code: 'folder_not_found', message: 'gone' } }) }
    }
    return { ok: true, json: async () => ({ ok: true, state: {} }) }
  }

  const store = overlay.component({ t: key => key }).props.store
  const picked = []
  store.open({
    mode: 'create',
    path: '/private/tmp/new',
    primary: '/private/tmp/new',
    primaryAvailable: true,
    folders: [{ path: '/private/tmp/extra', name: 'extra', available: true }],
    onPicked: path => picked.push(path),
    onCancel: () => {},
  })
  const overlayElement = overlay.component({ t: key => key })
  const dialogElement = hooks.run(overlayElement.type, overlayElement.props)
  let dialogTree = hooks.run(dialogElement.type, dialogElement.props)
  let createButton = elementsOfType(dialogTree, 'button')
    .find(button => JSON.stringify(button.children).includes('dialog.create'))
  assert.ok(createButton)

  createButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 50))
  dialogTree = hooks.run(dialogElement.type, dialogElement.props)

  // A transport failure is uncertain: the Host may have committed the folder
  // replace. Do not delete the new workspace; retry against the same id.
  assert.deepEqual(remoteCalls, ['/private/tmp/new'])
  assert.deepEqual(deletedWith, [])
  assert.equal(replaces.length, 1)
  assert.deepEqual(picked, [])
  assert.ok(store.getSnapshot() !== null)

  replaceMode = 'reject'
  createButton = elementsOfType(dialogTree, 'button')
    .find(button => JSON.stringify(button.children).includes('dialog.create'))
  assert.ok(createButton)
  createButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 50))
  dialogTree = hooks.run(dialogElement.type, dialogElement.props)

  // A definite Host validation rejection proves the folder write did not
  // occur, so this newly created workspace is rolled back.
  assert.deepEqual(remoteCalls, ['/private/tmp/new'])
  assert.deepEqual(deletedWith, ['ws-created'])
  assert.equal(replaces.length, 2)
  assert.deepEqual(picked, [])
  assert.ok(JSON.stringify(dialogTree).includes('error.folder_not_found'))
  assert.ok(store.getSnapshot() !== null)

  replaceMode = 'success'
  createButton = elementsOfType(dialogTree, 'button')
    .find(button => JSON.stringify(button.children).includes('dialog.create'))
  assert.ok(createButton)
  createButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 50))
  hooks.run(dialogElement.type, dialogElement.props)

  assert.deepEqual(remoteCalls, ['/private/tmp/new', '/private/tmp/new'])
  assert.deepEqual(deletedWith, ['ws-created'])
  assert.equal(replaces.length, 3)
  assert.deepEqual(picked, ['/private/tmp/new'])
  assert.deepEqual(runtime.notifications, [{ text: 'status.created', success: true }])
  assert.equal(store.getSnapshot(), null)
})

test('edit workspace Add folder uses the host multi-picker and previews every selected folder before adding the batch', async () => {
  const hooks = createHookRuntime()
  const { plugin, sandbox } = loadClient({ backend: 'native', react: hooks.react })
  const runtime = applyClient(plugin, sandbox, {})
  const overlay = runtime.slots.find(slot => slot.meta.id === 'workspace-folders-editor')
  assert.ok(overlay)
  sandbox.requestAnimationFrame = () => 0
  sandbox.AbortController = globalThis.AbortController

  const workspaceId = 'ws-edit'
  const workspacePath = '/private/tmp/ws-edit'
  const calls = []
  sandbox.fetch = async (url, options = {}) => {
    const body = options.body === undefined ? null : JSON.parse(options.body)
    calls.push({ url, body })
    if (url === `/api/workspace-folders?workspaceId=${workspaceId}`) {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          state: {
            workspaceId,
            workspaceTitle: 'my_tools',
            workspacePath,
            primary: workspacePath,
            primaryAvailable: true,
            workingDirectory: workspacePath,
            folders: [],
            canManage: true,
            activeGrants: [],
          },
        }),
      }
    }
    if (url === '/api/workspace-folders/pick-folders') {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          folders: [
            { path: '/private/tmp/a', name: 'a', available: true },
            { path: '/private/tmp/b', name: 'b', available: true },
          ],
        }),
      }
    }
    if (url === '/api/workspace-folders' && body?.action === 'preview') {
      const name = body.path.split('/').filter(Boolean).pop()
      return { ok: true, json: async () => ({ ok: true, folder: { path: body.path, name, available: true } }) }
    }
    throw new Error(`unexpected fetch ${url}`)
  }

  const store = overlay.component({ t: key => key }).props.store
  store.open({ workspaceId, displayTitle: 'my_tools', path: workspacePath })
  const overlayElement = overlay.component({ t: key => key })
  const dialogElement = hooks.run(overlayElement.type, overlayElement.props)

  hooks.run(dialogElement.type, dialogElement.props)
  await new Promise(resolve => setTimeout(resolve, 30))
  let dialogTree = hooks.run(dialogElement.type, dialogElement.props)
  assert.ok(!JSON.stringify(dialogTree).includes('dialog.loading'), 'workspace state loaded before interaction')

  const addButton = elementsOfType(dialogTree, 'button')
    .find(button => JSON.stringify(button.children).includes('dialog.add'))
  assert.ok(addButton)
  addButton.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 60))

  const pickCalls = calls.filter(call => call.url === '/api/workspace-folders/pick-folders')
  const previewCalls = calls.filter(call => call.body?.action === 'preview')
  assert.equal(pickCalls.length, 1)
  assert.deepEqual(previewCalls.map(call => call.body), [
    { action: 'preview', workspaceId, path: '/private/tmp/a', primary: workspacePath },
    { action: 'preview', workspaceId, path: '/private/tmp/b', primary: workspacePath },
  ])

  dialogTree = hooks.run(dialogElement.type, dialogElement.props)
  const rendered = JSON.stringify(dialogTree)
  assert.ok(rendered.includes('/private/tmp/a'))
  assert.ok(rendered.includes('/private/tmp/b'))
  assert.ok(rendered.includes('status.addedMany'))
})
