import type { ExecutionResponse } from './execution/types'

const blobs = new Set<string>()
export function releaseWorkFiles(): void {
  for (const url of blobs) URL.revokeObjectURL(url)
  blobs.clear()
}

const media: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.pdf': 'application/pdf', '.mp4': 'video/mp4',
  '.webm': 'video/webm', '.zip': 'application/zip',
}

export function collectLocalFiles(work: any): NonNullable<ExecutionResponse['files']> {
  if (!work) return []
  const result: NonNullable<ExecutionResponse['files']> = []
  const visit = (path: string) => {
    for (const entry of work.readdir(path)) {
      const child = `${path === '/' ? '' : path}/${entry.name}`
      if (entry.type === 'dir') visit(child)
      else if (entry.type === 'file' && child !== '/run.cjs') {
        const extension = child.slice(child.lastIndexOf('.')).toLowerCase()
        if (!(extension in media)) continue
        const data = work.readFile(child)
        // Copy to an owned ArrayBuffer, independent of the guest's memory.
        const bytes = new Uint8Array(data)
        const publicURL = URL.createObjectURL(new Blob([bytes], { type: media[extension] }))
        blobs.add(publicURL)
        result.push({ publicURL, fileName: child.slice(1), extension })
      }
    }
  }
  visit('/')
  return result
}

export function createWorkFs(sdk: any, code: string): any {
  if (new TextEncoder().encode(code).byteLength > 1024 * 1024)
    throw new Error('Local snippet limit is 1 MiB.')
  const work = new sdk.MemoryFs({ 'run.cjs': code })
  // Reject guest allocations before MemoryFs grows host-side buffers.
  // The quota counts cumulative write bytes and file/directory creations.
  let written = new TextEncoder().encode(code).byteLength
  let created = 1
  const charge = (bytes: number) => {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || written + bytes > 20 * 1024 * 1024)
      throw new sdk.FsError('ENOSPC', 'Local artifact limit is 20 MiB.')
    written += bytes
  }
  const createEntry = () => {
    if (++created > 256) throw new sdk.FsError('ENOSPC', 'Local artifact entry limit is 256.')
  }
  const validSize = (size: number) => {
    if (!Number.isSafeInteger(size) || size < 0)
      throw new sdk.FsError('EINVAL', 'Local file offsets and sizes must be nonnegative safe integers.')
    if (size > 20 * 1024 * 1024)
      throw new sdk.FsError('EFBIG', 'Local file limit is 20 MiB.')
  }
  const boundFiles = new WeakSet<object>()
  const boundFile = (file: any) => {
    if (boundFiles.has(file)) return file
    boundFiles.add(file)
    const write = file.write?.bind(file)
    if (write) file.write = (offset: number, bytes: Uint8Array) => {
      validSize(offset)
      const end = offset + bytes.byteLength
      validSize(end)
      // MemoryFs stores sparse writes densely, so account for their holes.
      charge(Math.max(bytes.byteLength, Math.max(0, end - file.getattr().size)))
      return write(offset, bytes)
    }
    const setattr = file.setattr?.bind(file)
    if (setattr) file.setattr = (attr: { size?: number }) => {
      if (attr.size !== undefined) {
        validSize(attr.size)
        charge(Math.max(0, attr.size - file.getattr().size))
      }
      return setattr(attr)
    }
    return file
  }
  const open = work.open.bind(work)
  const create = work.create.bind(work)
  const mkdir = work.mkdir.bind(work)
  const link = typeof work.link === 'function' ? work.link.bind(work) : undefined
  const setattr = work.setattr.bind(work)
  work.open = (...args: any[]) => boundFile(open(...args))
  work.create = (...args: any[]) => { createEntry(); return boundFile(create(...args)) }
  work.mkdir = (...args: any[]) => { createEntry(); return mkdir(...args) }
  if (link) work.link = (...args: any[]) => { createEntry(); return link(...args) }
  work.symlink = () => { throw new sdk.FsError('EOPNOTSUPP', 'Local artifacts cannot be symlinks.') }
  work.setattr = (path: string, attr: { size?: number }) => {
    if (attr.size !== undefined) {
      validSize(attr.size)
      charge(Math.max(0, attr.size - work.getattr(path).size))
    }
    return setattr(path, attr)
  }
  return work
}
