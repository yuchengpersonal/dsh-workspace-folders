import path from 'node:path'

export const DOMAIN_NAME = 'workspace_folders'
export const TABLE_NAME = 'folders'
export const RECORD_VERSION = 1

/** A validation or user-facing error with a stable code for the HTTP API. */
export class FolderError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.name = 'FolderError'
    this.code = code
    this.status = status
  }
}

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Validate exactly the record written by this plugin. DSH calls parse() when
 * reopening a storage domain, so corrupted permissions data fails loudly here
 * instead of entering the runtime folder list silently.
 */
export const folderRecordSchema = {
  parse(value) {
    if (!isPlainRecord(value)) {
      throw new TypeError('workspace_folders record must be an object')
    }
    if (value.version !== RECORD_VERSION) {
      throw new TypeError(`workspace_folders record version must be ${RECORD_VERSION}`)
    }
    if (!Array.isArray(value.paths)) {
      throw new TypeError('workspace_folders record paths must be an array')
    }
    const seen = new Set()
    const paths = []
    for (const entry of value.paths) {
      if (typeof entry !== 'string' || entry.trim().length === 0) {
        throw new TypeError('workspace_folders record paths must be non-empty strings')
      }
      if (entry.includes('\0')) {
        throw new TypeError('workspace_folders record paths cannot contain NUL')
      }
      if (!path.isAbsolute(entry)) {
        throw new TypeError('workspace_folders record paths must be absolute')
      }
      if (!seen.has(entry)) {
        seen.add(entry)
        paths.push(entry)
      }
    }
    return { version: RECORD_VERSION, paths }
  },
}

/** Storage-domain declaration opened by the Host plugin. */
export const workspaceFoldersDomainSpec = {
  name: DOMAIN_NAME,
  version: 1,
  tables: {
    [TABLE_NAME]: { valueSchema: folderRecordSchema },
  },
}

/** Build a strictly validated, fresh durable record. */
export function makeRecord(paths) {
  return folderRecordSchema.parse({ version: RECORD_VERSION, paths })
}

/** Display name for a canonical folder path, including filesystem roots. */
export function folderDisplayName(folderPath) {
  return path.basename(folderPath) || folderPath
}

/** Whether a path is a filesystem root (or a drive root on Windows). */
export function isFilesystemRoot(folderPath) {
  return path.dirname(folderPath) === folderPath
}

/** Pure add rule shared by the Host and tests. */
export function addStoredPath(paths, next, primary) {
  if (next === primary) {
    throw new FolderError(
      'folder_is_primary',
      'The primary working directory is already part of the workspace.',
      409,
    )
  }
  if (paths.includes(next)) {
    throw new FolderError('folder_duplicate', 'This folder is already attached to the workspace.', 409)
  }
  if (isFilesystemRoot(next)) {
    throw new FolderError(
      'folder_is_root',
      'A filesystem root cannot be added as an additional folder.',
      400,
    )
  }
  return [...paths, next]
}

/** Pure remove rule shared by the Host and tests. */
export function removeStoredPath(paths, target) {
  if (!paths.includes(target)) {
    throw new FolderError(
      'folder_not_listed',
      'That folder is not attached to this workspace.',
      404,
    )
  }
  return paths.filter(candidate => candidate !== target)
}

/**
 * The only model-visible contribution of this plugin. It deliberately does
 * not claim that relative paths or default search span all folders.
 */
export function renderFolderContext(paths, workingDirectory) {
  const lines = paths.map(folder => `- ${JSON.stringify(folder)}`).join('\n')
  return [
    'Additional workspace folders attached to this project:',
    lines,
    '',
    `The primary working directory is still ${JSON.stringify(workingDirectory)}. Relative paths resolve from it; use absolute paths to read, edit, search, or run commands in the additional folders.`,
    'The glob and grep tools search only the current working directory unless path is supplied; pass an additional folder\'s absolute path as path to search it.',
    'Writes remain subject to the current file policy; read-only mode stays read-only.',
  ].join('\n')
}

/** Expand only a leading ~ / ~\ segment; all other input is ordinary path text. */
export function expandHome(value, homeDirectory) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (trimmed === '~') return homeDirectory
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(homeDirectory, trimmed.slice(2))
  }
  return trimmed
}
