import path from 'node:path'

export const DOMAIN_NAME = 'workspace_folders'
export const TABLE_NAME = 'folders'
export const RECORD_VERSION = 2
export const COMPATIBLE_RECORD_VERSIONS = [1, 2]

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
    if (!COMPATIBLE_RECORD_VERSIONS.includes(value.version)) {
      throw new TypeError('workspace_folders record version must be 1 or 2')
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
    // v1 records only had paths. v2 adds an optional workspace-level primary
    // override. Reading a v1 record yields the current shape without writing.
    if (value.version === 1) return { version: RECORD_VERSION, paths }
    let primary
    if (value.primary !== undefined) {
      if (typeof value.primary !== 'string' || value.primary.trim().length === 0) {
        throw new TypeError('workspace_folders record primary must be a non-empty string')
      }
      if (value.primary.includes('\0')) {
        throw new TypeError('workspace_folders record primary cannot contain NUL')
      }
      if (!path.isAbsolute(value.primary)) {
        throw new TypeError('workspace_folders record primary must be absolute')
      }
      if (seen.has(value.primary)) {
        throw new TypeError('workspace_folders record primary cannot also be an additional folder')
      }
      if (path.dirname(value.primary) === value.primary) {
        throw new TypeError('workspace_folders record primary cannot be a filesystem root')
      }
      primary = value.primary
    }
    return primary === undefined
      ? { version: RECORD_VERSION, paths }
      : { version: RECORD_VERSION, paths, primary }
  },
}

/** Storage-domain declaration opened by the Host plugin. */
export const workspaceFoldersDomainSpec = {
  name: DOMAIN_NAME,
  version: 2,
  compatibleVersions: [1],
  tables: {
    [TABLE_NAME]: { valueSchema: folderRecordSchema },
  },
}

/** Build a strictly validated, fresh durable record. */
export function makeRecord(paths, primary) {
  return folderRecordSchema.parse(primary === undefined
    ? { version: RECORD_VERSION, paths }
    : { version: RECORD_VERSION, paths, primary })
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
export function renderFolderContext(primary, paths, workingDirectory) {
  const lines = [`- ${JSON.stringify(primary)} (default for new sessions)`]
    .concat(paths.map(folder => `- ${JSON.stringify(folder)}`))
    .join('\n')
  return [
    'Workspace source folders shared by this project:',
    lines,
    '',
    `The current session working directory is ${JSON.stringify(workingDirectory)}. Relative paths resolve from it; use absolute paths to read, edit, search, or run commands in the other source folders.`,
    'The glob and grep tools search only the current working directory unless path is supplied; pass another source folder\'s absolute path as path to search it.',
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
