import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function loadClient() {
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
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.ok(captured, 'client.js registers a module')
  assert.equal(captured.id, '@local/dsh-workspace-folders')

  const reactStub = {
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

function applyClient(plugin, sandbox) {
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
  assert.deepEqual([...plugin.inject], ['slots', 'locale', 'uiWorkspace', 'contextMenus'])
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
  assert.ok(en['dialog.primaryHint'].includes('New sessions'))
  assert.ok(zh['status.primary'].includes('{name}'))

  // Every locale effect, style effect, and menu contribution cleans up.
  assert.ok(runtime.effects.length >= 3)
  assert.equal(runtime.removed(), 0)
  for (const dispose of runtime.effects) {
    if (typeof dispose === 'function') dispose()
  }
  assert.equal(runtime.removed(), 1)
})

test('client uses the DSH modal pattern, theme tokens, and direct picker add flow', () => {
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
