window.__ModuleLoader__.load({
  id: '@yuchengpersonal/dsh-workspace-folders',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const {
      useCallback,
      useEffect,
      useId,
      useLayoutEffect,
      useRef,
      useState,
      useSyncExternalStore,
    } = React

    const NS = 'workspaceFolders'
    const KNOWN_ERROR_CODES = new Set([
      'bad_request',
      'folder_duplicate',
      'folder_is_primary',
      'folder_is_root',
      'folder_not_found',
      'not_a_directory',
      'folder_not_listed',
      'session_not_found',
      'workspace_not_found',
      'forbidden',
      'workspace_exists',
      'picker_busy',
    ])

    // These Host errors are raised before replace writes the folder record.
    // Network/unknown/internal errors are uncertain (the write may have
    // committed) so we keep the created workspace id and let a retry reuse it.
    const SAFE_ROLLBACK_CODES = new Set([
      'bad_request',
      'folder_duplicate',
      'folder_is_primary',
      'folder_is_root',
      'folder_not_found',
      'not_a_directory',
      'folder_not_listed',
      'session_not_found',
      'workspace_not_found',
      'forbidden',
    ])

    const en = {
      'menu.edit': 'Manage folders',
      'dialog.title': 'Edit workspace',
      'dialog.addWorkspaceTitle': 'Add workspace',
      'dialog.create': 'Create',
      'dialog.creating': 'Creating…',
      'dialog.creatingStatus': 'Creating this workspace…',
      'dialog.pickFoldersTitle': 'Select workspace folders',
      'dialog.close': 'Close dialog',
      'dialog.section': 'Source folders',
      'primary': 'Primary',
      'dialog.makePrimary': 'Make primary',
      'dialog.makePrimaryLabel': 'Make {name} ({path}) the primary folder',
      'dialog.loading': 'Loading folders…',
      'dialog.loadError': 'Could not load this workspace’s folders.',
      'dialog.retry': 'Retry',
      'dialog.add': 'Add folder',
      'dialog.cancel': 'Cancel',
      'dialog.checking': 'Adding folder…',
      'dialog.save': 'Save',
      'dialog.saving': 'Saving…',
      'dialog.hint': 'Shared by every session in this workspace.',
      'dialog.remove': 'Remove {name} from the workspace folder list ({path})',
      'dialog.removeTitle': 'Remove from the list',
      'dialog.unavailable': 'Unavailable',
      'dialog.unavailableTitle': 'This folder is missing or is no longer a regular directory.',
      'dialog.savingStatus': 'Saving workspace folders…',
      'status.added': 'Added {name} to the list. Choose Save to apply.',
      'status.removed': 'Removed {name} from the list. Choose Save to apply.',
      'status.primary': 'Set {name} as the primary folder. Choose Save to apply.',
      'status.addedCreate': 'Added {name} to the list. Choose Create to apply.',
      'status.addedManyCreate': 'Added {count} folders to the list. Choose Create to apply.',
      'status.addedMany': 'Added {count} folders to the list. Choose Save to apply.',
      'status.removedCreate': 'Removed {name} from the list. Choose Create to apply.',
      'status.primaryCreate': 'Set {name} as the primary folder. Choose Create to apply.',
      'status.saved': 'Workspace folders saved.',
      'status.created': 'Workspace created.',
      'error.bad_request': 'Check the folder path and try again.',
      'error.folder_duplicate': 'This folder is already on the list.',
      'error.folder_is_primary': 'The primary working directory is already part of the workspace.',
      'error.folder_is_root': 'Choose a folder below the filesystem root.',
      'error.folder_not_found': 'That folder does not exist or cannot be accessed.',
      'error.not_a_directory': 'That path is not a folder.',
      'error.folder_not_listed': 'That folder is not attached to this workspace.',
      'error.session_not_found': 'This session has no workspace folder set.',
      'error.workspace_not_found': 'This workspace no longer exists.',
      'error.forbidden': 'Only the local workspace owner can change folders.',
      'error.workspace_exists': 'This folder is already a workspace. Change the primary folder, or open the existing workspace.',
      'error.picker_busy': 'A folder chooser is already open. Finish or cancel it, then try again.',
      'error.picker_failed': 'The folder chooser could not be opened. Try again.',
      'error.network': 'Could not reach the workspace folder service.',
      'error.unknown': 'The folder could not be changed. Check the path and try again.',
    }

    const zh = {
      'menu.edit': '管理文件夹',
      'dialog.title': '编辑工作区',
      'dialog.addWorkspaceTitle': '添加工作区',
      'dialog.create': '创建',
      'dialog.creating': '正在创建…',
      'dialog.creatingStatus': '正在创建此工作区…',
      'dialog.pickFoldersTitle': '选择工作区文件夹',
      'dialog.close': '关闭对话框',
      'dialog.section': '源文件夹',
      'primary': '主文件夹',
      'dialog.makePrimary': '设为主文件夹',
      'dialog.makePrimaryLabel': '将 {name}（{path}）设为主文件夹',
      'dialog.loading': '正在加载文件夹…',
      'dialog.loadError': '无法加载此工作区的文件夹。',
      'dialog.retry': '重试',
      'dialog.add': '添加文件夹',
      'dialog.cancel': '取消',
      'dialog.checking': '正在添加文件夹…',
      'dialog.save': '保存',
      'dialog.saving': '正在保存…',
      'dialog.hint': '由此工作区的所有会话共享。',
      'dialog.remove': '从工作区文件夹列表移除 {name}（{path}）',
      'dialog.removeTitle': '从列表中移除',
      'dialog.unavailable': '不可用',
      'dialog.unavailableTitle': '该文件夹不存在或已不再是普通目录。',
      'dialog.savingStatus': '正在保存工作区文件夹…',
      'status.added': '已将 {name} 加入列表。点击“保存”后生效。',
      'status.removed': '已将 {name} 从列表移除。点击“保存”后生效。',
      'status.primary': '已将 {name} 设为主文件夹。点击“保存”后生效。',
      'status.addedCreate': '已将 {name} 加入列表。点击“创建”后生效。',
      'status.addedManyCreate': '已将 {count} 个文件夹加入列表。点击“创建”后生效。',
      'status.addedMany': '已将 {count} 个文件夹加入列表。点击“保存”后生效。',
      'status.removedCreate': '已将 {name} 从列表移除。点击“创建”后生效。',
      'status.primaryCreate': '已将 {name} 设为主文件夹。点击“创建”后生效。',
      'status.saved': '工作区文件夹已保存。',
      'status.created': '工作区已创建。',
      'error.bad_request': '请检查文件夹路径后重试。',
      'error.folder_duplicate': '该文件夹已经在列表中。',
      'error.folder_is_primary': '主工作目录已经属于此工作区。',
      'error.folder_is_root': '请选择文件系统根目录以下的文件夹。',
      'error.folder_not_found': '该文件夹不存在或无法访问。',
      'error.not_a_directory': '该路径不是文件夹。',
      'error.folder_not_listed': '该文件夹未添加到此工作区。',
      'error.session_not_found': '此会话没有可用的工作区文件夹设置。',
      'error.workspace_not_found': '此工作区已不存在。',
      'error.forbidden': '只有本地工作区所有者可以更改文件夹。',
      'error.workspace_exists': '该文件夹已经是工作区。请更换主文件夹，或直接打开已有工作区。',
      'error.picker_busy': '文件夹选择器已经在打开，请先完成或取消当前选择。',
      'error.picker_failed': '无法打开文件夹选择器，请重试。',
      'error.network': '无法连接工作区文件夹服务。',
      'error.unknown': '无法更改文件夹，请检查路径后重试。',
    }

    // Geometry and surfaces follow the installed DSH Modal primitive and the
    // app's own menu/elevation/focus tokens. All class names are local to this
    // plugin. Colors are theme-driven; there are no literal color values.
    const CSS = [
      '.wsf-editor-root { position: absolute; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: max(24px, var(--dsh-frame-overlay-top, 24px)) 24px; pointer-events: auto; box-sizing: border-box; }',
      '.wsf-editor-root *, .wsf-editor-root *::before, .wsf-editor-root *::after { box-sizing: border-box; }',
      '.wsf-editor-mask { position: absolute; inset: 0; background: var(--dsw-alias-bg-mask-1); backdrop-filter: var(--dsw-mask-blur); }',
      '.wsf-editor-dialog { position: relative; z-index: 1; display: flex; flex-direction: column; width: min(560px, 100%); max-height: min(720px, calc(100vh - 48px)); overflow: hidden; border: 0; border-radius: var(--dsw-radius-panel, 16px); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); box-shadow: var(--dsw-elevation-prominent); font-size: 14px; line-height: 22px; animation: wsfEditorEnter var(--ds-transition-duration, 160ms) var(--ds-ease-in-out, ease); }',
      '.wsf-editor-dialog:focus { outline: none; }',
      '@keyframes wsfEditorEnter { from { opacity: 0; } to { opacity: 1; } }',
      '.wsf-editor-header { flex: none; display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 22px 24px 12px; }',
      '.wsf-editor-heading { min-width: 0; }',
      '.wsf-editor-title { margin: 0; color: var(--dsw-alias-label-primary); font-size: 16px; font-weight: 500; line-height: 24px; }',
      '.wsf-editor-subtitle { margin: 4px 0 0; overflow: hidden; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 20px; text-overflow: ellipsis; white-space: nowrap; }',
      '.wsf-editor-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 8px 24px 4px; }',
      '.wsf-editor-section-head { display: flex; align-items: baseline; flex-wrap: wrap; justify-content: space-between; gap: 0 12px; margin: 0 0 8px; }',
      '.wsf-editor-section-title { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 13px; font-weight: 500; line-height: 20px; }',
      '.wsf-editor-list { overflow: hidden; margin: 0; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md, 12px); background: var(--dsw-alias-bg-layer-1); list-style: none; padding: 0; }',
      '.wsf-editor-row { display: flex; align-items: center; gap: 10px; min-width: 0; min-height: 52px; padding: 7px 10px 7px 12px; }',
      '.wsf-editor-row + .wsf-editor-row { border-top: 1px solid var(--dsw-alias-border-l1); }',
      '.wsf-editor-icon { flex: none; display: inline-flex; align-items: center; justify-content: center; color: var(--dsw-alias-label-secondary); }',
      '.wsf-editor-text { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }',
      '.wsf-editor-name-line { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; }',
      '.wsf-editor-name { min-width: 0; color: var(--dsw-alias-label-primary); font-size: 14px; font-weight: 500; line-height: 20px; overflow-wrap: anywhere; }',
      '.wsf-editor-path { overflow: hidden; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; text-overflow: ellipsis; white-space: nowrap; }',
      '.wsf-editor-badge { flex: none; padding: 0 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 999px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-size: 11px; font-weight: 500; line-height: 20px; }',
      '.wsf-editor-badge.wsf-editor-badge-warn { border-color: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-label-primary); }',
      '.wsf-editor-row.wsf-editor-row-warn { background: var(--dsw-alias-bg-base); }',
      '.wsf-editor-icon-btn { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--dsw-radius-sm, 6px); background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; }',
      '.wsf-editor-add-row { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 44px; border: 0; border-top: 1px solid var(--dsw-alias-border-l1); padding: 8px 12px; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 20px; text-align: left; cursor: pointer; }',
      '.wsf-editor-btn { flex: none; display: inline-flex; align-items: center; justify-content: center; min-height: 32px; padding: 4px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; font-weight: 500; line-height: 22px; cursor: pointer; white-space: nowrap; }',
      '.wsf-editor-primary-btn { border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-base); }',
      '.wsf-editor-make-primary { min-height: 28px; padding: 2px 8px; font-size: 12px; }',
      '.wsf-editor-btn:disabled, .wsf-editor-icon-btn:disabled, .wsf-editor-add-row:disabled { cursor: default; opacity: .45; }',
      '.wsf-editor-alert { margin: 8px 0 0; padding: 6px 10px; border: 1px solid var(--dsw-alias-state-error-primary); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-state-error-primary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }',
      '.wsf-editor-body > .wsf-editor-alert { margin-top: 10px; }',
      '.wsf-editor-status { flex: none; margin: 8px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }',
      '.wsf-editor-status:empty, .wsf-editor-spacer:empty { display: none; }',
      '.wsf-editor-loading { display: flex; align-items: center; gap: 8px; padding: 24px 0; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 20px; }',
      '.wsf-editor-footer { flex: none; display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 10px 16px; margin-top: 14px; padding: 14px 24px 18px; border-top: 1px solid var(--dsw-alias-border-l1); }',
      '.wsf-editor-footer-note { flex: 1 1 260px; min-width: 0; margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }',
      '.wsf-editor-actions { flex: none; display: flex; align-items: center; gap: 8px; margin-left: auto; }',
      '.wsf-editor-icon-btn:focus-visible, .wsf-editor-btn:focus-visible, .wsf-editor-add-row:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }',
      '@media (hover: hover) { .wsf-editor-icon-btn:hover:not(:disabled), .wsf-editor-add-row:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); } .wsf-editor-btn:hover:not(:disabled) { border-color: var(--dsw-alias-brand-primary); } }',
      '@media (prefers-reduced-motion: reduce) { .wsf-editor-dialog { animation: none; } }',
      '@media (max-width: 520px) { .wsf-editor-root { padding: 16px; } .wsf-editor-header { padding: 18px 18px 10px; } .wsf-editor-body { padding: 6px 18px 4px; } .wsf-editor-footer { padding: 12px 18px 16px; } }',
    ].join('\n')

    function basename(value) {
      const trimmed = String(value).replace(/[\\/]+$/u, '')
      const parts = trimmed.split(/[\\/]/u).filter(Boolean)
      return parts.length === 0 ? String(value) : parts[parts.length - 1]
    }

    function interpolate(template, params) {
      if (params === undefined) return template
      return String(template).replace(/\{([a-zA-Z0-9_]+)\}/gu, (whole, key) =>
        Object.hasOwn(params, key) ? String(params[key]) : whole)
    }

    function localTranslator(t) {
      return (key, params) => {
        if (typeof t === 'function') return t(key, params)
        return interpolate(en[key] ?? zh[key] ?? key, params)
      }
    }

    function makeError(code) {
      const error = new Error(code)
      error.code = code
      return error
    }

    async function fetchJson(url, options) {
      let response
      try {
        response = await fetch(url, options)
      } catch (error) {
        if (error?.name === 'AbortError') throw error
        throw makeError('network')
      }
      let body = null
      try {
        body = await response.json()
      } catch {
        // A non-JSON carrier error is reported as an unknown API failure.
      }
      if (!response.ok || body?.ok !== true) {
        const code = typeof body?.error?.code === 'string' ? body.error.code : 'unknown'
        throw makeError(code)
      }
      return body
    }

    function errorText(t, code) {
      if (KNOWN_ERROR_CODES.has(code)) return t(`error.${code}`)
      if (code === 'network' || code === 'picker_failed') return t(`error.${code}`)
      return t('error.unknown')
    }

    function FolderGlyph({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': true,
      },
      h('path', {
        d: 'M2.25 4.1c0-.64.52-1.16 1.16-1.16h2.2c.38 0 .74.18.97.49l.54.72h5.47c.64 0 1.16.52 1.16 1.16v6.58c0 .64-.52 1.16-1.16 1.16h-9.18c-.64 0-1.16-.52-1.16-1.16V4.1Z',
        stroke: 'currentColor',
        strokeWidth: 1.25,
        strokeLinejoin: 'round',
      }))
    }

    function PlusGlyph({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': true,
      }, h('path', {
        d: 'M8 3.5v9M3.5 8h9',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
      }))
    }

    function CloseGlyph({ size = 15 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': true,
      }, h('path', {
        d: 'm4 4 8 8M12 4l-8 8',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
      }))
    }

    function createEditorStore() {
      let request = null
      let sequence = 0
      const listeners = new Set()
      const emit = () => {
        for (const listener of [...listeners]) listener()
      }
      return {
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        getSnapshot() {
          return request
        },
        open(target) {
          sequence += 1
          request = Object.assign({}, target, { key: sequence })
          emit()
        },
        close(key) {
          if (request === null || request.key !== key) return
          request = null
          emit()
        },
      }
    }

    function WorkspaceFoldersEditorOverlay(props) {
      const { store, t, pickDirectory, pickFolders, notify, createWorkspace, deleteWorkspace } = props
      const request = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
      if (request === null) return null
      return h(WorkspaceFoldersEditorDialog, {
        key: request.key,
        request,
        t,
        pickDirectory,
        pickFolders,
        createWorkspace,
        deleteWorkspace,
        onClose: () => {
          store.close(request.key)
          if (request.mode === 'create') request.onCancel?.()
        },
        onSaved: (message, pickedPrimary) => {
          store.close(request.key)
          if (request.mode === 'create' && typeof pickedPrimary === 'string') request.onPicked?.(pickedPrimary)
          notify(message ?? t('status.saved'), true)
        },
      })
    }

    function WorkspaceFoldersEditorDialog({ request, t, pickDirectory, pickFolders, createWorkspace, deleteWorkspace, onClose, onSaved }) {
      const creating = request.mode === 'create'
      const initialFolders = creating
        ? request.folders.map(folder => ({
          path: folder.path,
          name: folder.name || basename(folder.path),
          available: folder.available !== false,
        }))
        : []
      const [state, setState] = useState(() => creating ? {
        workspaceId: null,
        workspaceTitle: null,
        workspacePath: request.primary,
        primary: request.primary,
        primaryAvailable: request.primaryAvailable !== false,
        workingDirectory: request.primary,
        folders: initialFolders,
        canManage: true,
        activeGrants: [],
      } : null)
      const [draftFolders, setDraftFolders] = useState(() => initialFolders)
      const [draftPrimary, setDraftPrimary] = useState(() => creating ? request.primary : '')
      const [draftPrimaryAvailable, setDraftPrimaryAvailable] = useState(() => creating ? request.primaryAvailable !== false : true)
      const [loading, setLoading] = useState(!creating)
      const [loadError, setLoadError] = useState(null)
      const [reloadNonce, setReloadNonce] = useState(0)
      const [validating, setValidating] = useState(false)
      const [saving, setSaving] = useState(false)
      const [addError, setAddError] = useState(null)
      const [saveError, setSaveError] = useState(null)
      const [status, setStatus] = useState({ sequence: 0, text: '' })
      const dialogRef = useRef(null)
      const addButtonRef = useRef(null)
      const previousFocusRef = useRef(null)
      const statusSequence = useRef(0)
      const mountedRef = useRef(true)
      const createdWorkspaceRef = useRef(null)
      const titleId = useId()
      const hintId = useId()

      const busy = saving || validating

      useEffect(() => {
        mountedRef.current = true
        return () => { mountedRef.current = false }
      }, [])

      useEffect(() => {
        if (request.mode === 'create') return
        setLoadError(null)
        setAddError(null)
        setSaveError(null)
        setStatus({ sequence: 0, text: '' })
        const controller = new AbortController()
        setState(null)
        setDraftFolders([])
        setDraftPrimary('')
        setDraftPrimaryAvailable(true)
        setLoading(true)
        fetchJson(
          `/api/workspace-folders?workspaceId=${encodeURIComponent(request.workspaceId)}`,
          { credentials: 'same-origin', headers: { accept: 'application/json' }, signal: controller.signal },
        ).then(body => {
          if (controller.signal.aborted) return
          setState(body.state)
          setDraftPrimary(body.state.primary)
          setDraftPrimaryAvailable(body.state.primaryAvailable !== false)
          setDraftFolders(body.state.folders.map(folder => ({
            path: folder.path,
            name: folder.name || basename(folder.path),
            available: folder.available !== false,
          })))
          setLoading(false)
        }).catch(error => {
          if (error?.name === 'AbortError' || controller.signal.aborted) return
          setLoadError(error?.code ?? 'unknown')
          setLoading(false)
        })
        return () => controller.abort()
      }, [request.mode, request.workspaceId, reloadNonce])

      const announce = useCallback(text => {
        statusSequence.current += 1
        setStatus({ sequence: statusSequence.current, text })
      }, [])

      const focusAddSoon = useCallback(() => {
        requestAnimationFrame(() => addButtonRef.current?.focus())
      }, [])

      // Focus ownership follows the shipped Modal primitive: initial focus on
      // the dialog, Tab/Shift+Tab contained, Escape requests close, and the
      // invoking control gets focus back after this dialog leaves the DOM.
      const onCloseRef = useRef(onClose)
      const busyRef = useRef(busy)
      onCloseRef.current = onClose
      busyRef.current = busy

      useLayoutEffect(() => {
        const dialog = dialogRef.current
        previousFocusRef.current = document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null
        dialog?.focus({ preventScroll: true })
        const focusable = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]'
        const onKeyDown = event => {
          if (event.defaultPrevented || event.isComposing) return
          if (event.key === 'Escape') {
            if (busyRef.current) return
            event.preventDefault()
            event.stopPropagation()
            onCloseRef.current()
            return
          }
          if (event.key !== 'Tab' || dialog === null) return
          const items = [...dialog.querySelectorAll(focusable)]
            .filter(item => !item.closest('[inert], [hidden]'))
          if (items.length === 0) {
            event.preventDefault()
            dialog.focus()
            return
          }
          const active = document.activeElement
          if (active === dialog || !dialog.contains(active)) {
            event.preventDefault()
            ;(event.shiftKey ? items[items.length - 1] : items[0]).focus()
            return
          }
          if (!event.shiftKey && active === items[items.length - 1]) {
            event.preventDefault()
            items[0].focus()
          } else if (event.shiftKey && active === items[0]) {
            event.preventDefault()
            items[items.length - 1].focus()
          }
        }
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('keydown', onKeyDown)
          const previous = previousFocusRef.current
          requestAnimationFrame(() => {
            if (previous instanceof HTMLElement && previous.isConnected) {
              previous.focus({ preventScroll: true })
            }
          })
        }
      }, [])

      const serverPaths = state === null ? [] : state.folders.map(folder => folder.path)
      const dirty = state !== null && (
        creating
        || draftPrimary !== state.primary
        || serverPaths.length !== draftFolders.length
        || draftFolders.some((folder, index) => folder.path !== serverPaths[index])
      )
      const title = creating ? '' : (state?.workspaceTitle || request.displayTitle || basename(request.path))

      async function addFolder() {
        if (busy) return
        setValidating(true)
        setAddError(null)
        setSaveError(null)
        try {
          let pickedFolders
          try {
            pickedFolders = await pickFolders()
          } catch (error) {
            if (error?.code !== 'picker_unsupported') throw error
            let picked
            try {
              picked = await pickDirectory()
            } catch {
              throw makeError('picker_failed')
            }
            pickedFolders = typeof picked === 'string' && picked.length > 0
              ? [{ path: picked, available: true }]
              : []
          }
          if (!Array.isArray(pickedFolders) || pickedFolders.length === 0) return
          const additions = []
          for (const candidate of pickedFolders) {
            const rawPath = typeof candidate === 'string' ? candidate : candidate?.path
            if (typeof rawPath !== 'string' || rawPath.length === 0) continue
            if (rawPath === draftPrimary) throw makeError('folder_is_primary')
            if (draftFolders.some(item => item.path === rawPath)
              || additions.some(item => item.path === rawPath)) {
              throw makeError('folder_duplicate')
            }
            if (creating) {
              additions.push({
                path: rawPath,
                name: (typeof candidate === 'object' && candidate?.name) || basename(rawPath),
                available: typeof candidate === 'object' ? candidate?.available !== false : true,
              })
              continue
            }
            const body = await fetchJson('/api/workspace-folders', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { accept: 'application/json', 'content-type': 'application/json' },
              body: JSON.stringify({ action: 'preview', workspaceId: request.workspaceId, path: rawPath, primary: draftPrimary }),
            })
            if (!mountedRef.current) return
            const folder = body.folder
            if (folder.path === draftPrimary) throw makeError('folder_is_primary')
            if (draftFolders.some(item => item.path === folder.path)
              || additions.some(item => item.path === folder.path)) {
              throw makeError('folder_duplicate')
            }
            additions.push({
              path: folder.path,
              name: folder.name || basename(folder.path),
              available: folder.available !== false,
            })
          }
          if (additions.length === 0) return
          setDraftFolders(current => [...current, ...additions])
          const name = additions[0].name
          if (creating) {
            announce(additions.length === 1
              ? t('status.addedCreate', { name })
              : t('status.addedManyCreate', { count: additions.length }))
          } else {
            announce(additions.length === 1
              ? t('status.added', { name })
              : t('status.addedMany', { count: additions.length }))
          }
        } catch (error) {
          if (mountedRef.current) setAddError(error?.code ?? 'unknown')
        } finally {
          if (mountedRef.current) {
            setValidating(false)
            focusAddSoon()
          }
        }
      }

      function removeDraft(folder) {
        if (busy) return
        const name = folder.name || basename(folder.path)
        setDraftFolders(current => current.filter(item => item.path !== folder.path))
        setSaveError(null)
        setAddError(null)
        announce(t(creating ? 'status.removedCreate' : 'status.removed', { name }))
        focusAddSoon()
      }

      function makePrimary(folder) {
        if (busy || folder.path === draftPrimary || !folder.available) return
        const previousPrimary = draftPrimary
        const previousAvailable = draftPrimaryAvailable
        setDraftFolders(current => {
          const index = current.findIndex(item => item.path === folder.path)
          const next = current.filter(item => item.path !== folder.path)
          const insertAt = index < 0 ? next.length : Math.min(index, next.length)
          next.splice(insertAt, 0, {
            path: previousPrimary,
            name: basename(previousPrimary),
            available: previousAvailable,
          })
          return next
        })
        setDraftPrimary(folder.path)
        setDraftPrimaryAvailable(folder.available !== false)
        setAddError(null)
        setSaveError(null)
        announce(t(creating ? 'status.primaryCreate' : 'status.primary', { name: folder.name || basename(folder.path) }))
        focusAddSoon()
      }

      async function save() {
        if (busy || !dirty) return
        setSaving(true)
        setSaveError(null)
        setStatus({ sequence: statusSequence.current, text: '' })
        try {
          if (creating) {
            let previous = createdWorkspaceRef.current
            if (previous !== null && previous.path !== draftPrimary) {
              // A failed save may have left a workspace created by this dialog.
              // Do not start another one until the old draft workspace is gone.
              await deleteWorkspace(previous.workspaceId)
              createdWorkspaceRef.current = null
              previous = null
            }
            let workspaceId = previous?.workspaceId
            if (workspaceId === undefined) {
              workspaceId = await createWorkspace(draftPrimary)
              createdWorkspaceRef.current = { workspaceId, path: draftPrimary }
            }
            try {
              await fetchJson('/api/workspace-folders', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { accept: 'application/json', 'content-type': 'application/json' },
                body: JSON.stringify({
                  action: 'replace',
                  workspaceId,
                  primary: draftPrimary,
                  paths: draftFolders.map(folder => folder.path),
                }),
              })
            } catch (error) {
              // Only a definite Host rejection proves the folder write did
              // not happen. On an uncertain transport/server failure the
              // write may have committed, so keep the id for an idempotent
              // retry instead of deleting a workspace that may be configured.
              if (SAFE_ROLLBACK_CODES.has(error?.code)) {
                try {
                  await deleteWorkspace(workspaceId)
                  createdWorkspaceRef.current = null
                } catch {
                  // Best-effort rollback; the saved workspaceId allows a retry.
                }
              }
              throw error
            }
            if (!mountedRef.current) return
            onSaved(t('status.created'), draftPrimary)
            return
          }
          await fetchJson('/api/workspace-folders', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { accept: 'application/json', 'content-type': 'application/json' },
            body: JSON.stringify({
              action: 'replace',
              workspaceId: request.workspaceId,
              primary: draftPrimary,
              paths: draftFolders.map(folder => folder.path),
            }),
          })
          if (!mountedRef.current) return
          onSaved()
        } catch (error) {
          if (mountedRef.current) setSaveError(error?.code ?? 'unknown')
        } finally {
          if (mountedRef.current) setSaving(false)
        }
      }

      function closeDialog() {
        if (busy) return
        onClose()
      }

      const loadErrorText = errorText(t, loadError ?? 'unknown')

      return h('div', { className: 'wsf-editor-root' },
        h('div', { className: 'wsf-editor-mask', 'aria-hidden': true, onClick: closeDialog }),
        h('div', {
          ref: dialogRef,
          className: 'wsf-editor-dialog',
          role: 'dialog',
          'aria-modal': true,
          'aria-labelledby': titleId,
          'aria-describedby': hintId,
          tabIndex: -1,
        },
        h('div', { className: 'wsf-editor-header' },
          h('div', { className: 'wsf-editor-heading' },
            h('h2', { id: titleId, className: 'wsf-editor-title' }, creating ? t('dialog.addWorkspaceTitle') : t('dialog.title')),
            title.length > 0 && h('p', { className: 'wsf-editor-subtitle', title }, title)),
          h('button', {
            type: 'button',
            className: 'wsf-editor-icon-btn',
            'aria-label': t('dialog.close'),
            title: t('dialog.close'),
            disabled: busy,
            onClick: closeDialog,
          }, h(CloseGlyph))),
        h('div', { className: 'wsf-editor-body', 'aria-busy': loading || busy ? true : undefined },
          loading
            ? h('div', { className: 'wsf-editor-loading', role: 'status' }, t('dialog.loading'))
            : loadError !== null
              ? h('div', null,
                h('div', { className: 'wsf-editor-alert', role: 'alert' }, loadErrorText),
                h('button', {
                  type: 'button',
                  className: 'wsf-editor-btn',
                  style: { marginTop: '10px' },
                  onClick: () => setReloadNonce(value => value + 1),
                }, t('dialog.retry')))
              : state !== null && h(React.Fragment, null,
                h('div', { className: 'wsf-editor-section-head' },
                  h('h3', { className: 'wsf-editor-section-title' }, t('dialog.section'))),
                h('ul', { className: 'wsf-editor-list' },
                  h('li', { className: `wsf-editor-row ${draftPrimaryAvailable === false ? 'wsf-editor-row-warn' : ''}` },
                    h('span', { className: 'wsf-editor-icon', 'aria-hidden': true }, h(FolderGlyph)),
                    h('span', { className: 'wsf-editor-text' },
                      h('span', { className: 'wsf-editor-name-line' },
                        h('span', { className: 'wsf-editor-name' }, basename(draftPrimary)),
                        h('span', { className: 'wsf-editor-badge' }, t('primary')),
                        draftPrimaryAvailable === false && h('span', {
                          className: 'wsf-editor-badge wsf-editor-badge-warn',
                          title: t('dialog.unavailableTitle'),
                        }, t('dialog.unavailable'))),
                      h('span', {
                        className: 'wsf-editor-path',
                        title: draftPrimaryAvailable === false
                          ? `${draftPrimary}\n${t('dialog.unavailableTitle')}`
                          : draftPrimary,
                      }, draftPrimary))),
                  ...draftFolders.map(folder => h('li', {
                    key: folder.path,
                    className: `wsf-editor-row ${folder.available ? '' : 'wsf-editor-row-warn'}`,
                  },
                  h('span', { className: 'wsf-editor-icon', 'aria-hidden': true }, h(FolderGlyph)),
                  h('span', { className: 'wsf-editor-text' },
                    h('span', { className: 'wsf-editor-name-line' },
                      h('span', { className: 'wsf-editor-name' }, folder.name || basename(folder.path)),
                      !folder.available && h('span', {
                        className: 'wsf-editor-badge wsf-editor-badge-warn',
                        title: t('dialog.unavailableTitle'),
                      }, t('dialog.unavailable'))),
                    h('span', {
                      className: 'wsf-editor-path',
                      title: folder.available ? folder.path : `${folder.path}\n${t('dialog.unavailableTitle')}`,
                    }, folder.path)),
                  h('button', {
                    type: 'button',
                    className: 'wsf-editor-btn wsf-editor-make-primary',
                    'aria-label': t('dialog.makePrimaryLabel', { name: folder.name || basename(folder.path), path: folder.path }),
                    title: folder.available
                      ? t('dialog.makePrimaryLabel', { name: folder.name || basename(folder.path), path: folder.path })
                      : t('dialog.unavailableTitle'),
                    disabled: busy || !folder.available,
                    onClick: () => makePrimary(folder),
                  }, t('dialog.makePrimary')),
                  h('button', {
                    type: 'button',
                    className: 'wsf-editor-icon-btn',
                    'aria-label': t('dialog.remove', { name: folder.name || basename(folder.path), path: folder.path }),
                    title: t('dialog.removeTitle'),
                    disabled: busy,
                    onClick: () => removeDraft(folder),
                  }, h(CloseGlyph)))),
                  h('li', null,
                    h('button', {
                      ref: addButtonRef,
                      type: 'button',
                      className: 'wsf-editor-add-row',
                      disabled: busy,
                      onClick: () => { void addFolder() },
                    }, h(PlusGlyph), validating ? t('dialog.checking') : t('dialog.add')))),
                addError !== null && h('div', {
                  className: 'wsf-editor-alert',
                  role: 'alert',
                }, errorText(t, addError)),
                h('p', {
                  className: 'wsf-editor-status',
                  role: 'status',
                  'aria-live': 'polite',
                  'aria-atomic': 'true',
                }, saving
                  ? (creating ? t('dialog.creatingStatus') : t('dialog.savingStatus'))
                  : validating
                    ? t('dialog.checking')
                    : status.text.length > 0
                      ? h('span', { key: status.sequence }, status.text)
                      : ''),
                saveError !== null && h('div', { className: 'wsf-editor-alert', role: 'alert' }, errorText(t, saveError)))),
        h('div', { className: 'wsf-editor-footer' },
          h('p', { id: hintId, className: 'wsf-editor-footer-note' }, t('dialog.hint')),
          h('div', { className: 'wsf-editor-actions' },
            h('button', {
              type: 'button',
              className: 'wsf-editor-btn',
              disabled: busy,
              onClick: closeDialog,
            }, t('dialog.cancel')),
            h('button', {
              type: 'button',
              className: 'wsf-editor-btn wsf-editor-primary-btn',
              disabled: busy || !dirty,
              onClick: () => { void save() },
            }, saving
                ? (creating ? t('dialog.creating') : t('dialog.saving'))
                : creating ? t('dialog.create') : t('dialog.save'))))))
    }

    function WorkspaceDirectoryFlow(props) {
      const { open, t, onPicked, onCancel, onError, pickFolders, pickDirectory, openCreate } = props
      const startedRef = useRef(false)
      useEffect(() => {
        if (!open) {
          startedRef.current = false
          return
        }
        if (startedRef.current) return
        startedRef.current = true
        let cancelled = false
        const run = async () => {
          let folders
          try {
            folders = await pickFolders()
          } catch (error) {
            if (cancelled) return
            if (error?.code !== 'picker_unsupported') {
              onError(errorText(t, error?.code ?? 'picker_failed'))
              return
            }
            // Native hosts on other platforms still have the original
            // single-folder dialogue. Keep Add workspace usable there instead
            // of leaving the flow impossible to finish; macOS uses the
            // multi-select panel above and reports a real failure directly.
            try {
              const picked = await pickDirectory()
              if (cancelled) return
              if (typeof picked === 'string' && picked.length > 0) onPicked(picked)
              else onCancel()
            } catch {
              if (!cancelled) onError(errorText(t, 'picker_failed'))
            }
            return
          }
          if (cancelled) return
          if (!Array.isArray(folders) || folders.length === 0) {
            onCancel()
            return
          }
          if (folders.length === 1) {
            onPicked(folders[0].path)
            return
          }
          openCreate({
            primary: folders[0],
            folders: folders.slice(1),
            onPicked,
            onCancel,
          })
        }
        void run()
        return () => { cancelled = true }
      }, [open])
      return null
    }

    return {
      inject: ['slots', 'locale', 'uiWorkspace', 'contextMenus', 'remote', 'remote.workspace'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        const store = createEditorStore()
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'workspace-folders: dictionaries')
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.dshWorkspaceFolders = 'true'
          style.textContent = CSS
          document.head.appendChild(style)
          return () => style.remove()
        }, 'workspace-folders: styles')

        const getWorkspaces = () => typeof ctx.get === 'function' ? ctx.get('workspaces') : undefined
        async function pickFoldersFromHost() {
          if (globalThis.__DSH_DIRECTORY_PICKER_BACKEND__?.kind !== 'native') {
            throw makeError('picker_unsupported')
          }
          const body = await fetchJson('/api/workspace-folders/pick-folders', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { accept: 'application/json', 'content-type': 'application/json' },
            body: JSON.stringify({ title: t('dialog.pickFoldersTitle') }),
          })
          return body.folders
        }
        async function createWorkspaceForFlow(pathValue) {
          // The Workspaces service drops the controller's authoritative
          // `created` flag. Use the generated Remote result directly so a
          // stale client list can never make us overwrite an existing
          // workspace's folder configuration.
          const remoteWorkspace = ctx.remote?.workspace
          const create = remoteWorkspace?.create
          if (typeof create !== 'function') throw makeError('unknown')
          const result = await create.call(remoteWorkspace, { path: pathValue })
          if (result?.ok !== true) {
            const code = result?.error?.code
            throw makeError(typeof code === 'string' ? code : 'unknown')
          }
          if (result.value?.created !== true) throw makeError('workspace_exists')
          const workspaceId = result.value?.workspace?.workspaceId
          if (typeof workspaceId !== 'string' || workspaceId.length === 0) throw makeError('unknown')
          return workspaceId
        }
        async function deleteWorkspaceForFlow(workspaceId) {
          const workspaces = getWorkspaces()
          if (workspaces === undefined || typeof workspaces.delete !== 'function') throw makeError('unknown')
          await workspaces.delete(workspaceId)
        }
        function openCreateDraft({ primary, folders, onPicked, onCancel }) {
          store.open({
            mode: 'create',
            path: primary.path,
            primary: primary.path,
            primaryAvailable: primary.available !== false,
            folders,
            onPicked,
            onCancel,
          })
        }

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'workspace-folders-editor',
          order: 100,
          locale: NS,
        }, props => h(WorkspaceFoldersEditorOverlay, {
          ...props,
          store,
          pickDirectory: () => ctx.uiWorkspace.pickDirectory(),
          pickFolders: pickFoldersFromHost,
          createWorkspace: createWorkspaceForFlow,
          deleteWorkspace: deleteWorkspaceForFlow,
          notify: (text, success) => { ctx.contextMenus.notify(text, success) },
        })))

        // The native directory-picker backend advertises itself on the page.
        // Only there do we replace its three directory-flow occupants with a
        // multi-folder chooser. On the in-app browse backend the shipped flow
        // remains untouched, so that environment keeps its working single picker.
        if (globalThis.__DSH_DIRECTORY_PICKER_BACKEND__?.kind === 'native') {
          const registerNativeFlow = () => [
            'sidebar.workspaces.directoryFlow',
            'workspace.picker.directoryFlow',
            'conversation.hero.workspace.directoryFlow',
          ].map(name => ctx.slots.inject(name, () => ctx.slots.register({
            name,
            priority: -100,
            locale: NS,
          }, props => h(WorkspaceDirectoryFlow, {
            ...props,
            pickFolders: pickFoldersFromHost,
            pickDirectory: () => ctx.uiWorkspace.pickDirectory(),
            openCreate: openCreateDraft,
          }))))
          const remoteAccess = typeof ctx.get === 'function' ? ctx.get('remoteAccess') : undefined
          if (remoteAccess !== undefined && typeof remoteAccess.whenAccess === 'function') {
            remoteAccess.whenAccess('directoryPicker/pick', registerNativeFlow)
          } else {
            registerNativeFlow()
          }
        }

        ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
          name: 'contextMenu.icon',
          key: 'workspace.folders',
        }, FolderGlyph))

        ctx.effect(() => ctx.contextMenus.register({
          id: 'workspace.folders',
          target: 'workspace',
          order: 150,
          observe: () => [ctx.locale],
          resolve: target => [{
            id: 'edit',
            label: t('menu.edit'),
            icon: { key: 'workspace.folders' },
            run: () => {
              store.open({
                workspaceId: target.workspaceId,
                displayTitle: target.displayTitle,
                path: target.path,
              })
            },
          }],
        }), 'workspace-folders: workspace menu action')
      },
    }
  },
})
