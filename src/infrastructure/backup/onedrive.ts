import { BACKUP_NAME, type BackupStorage } from '@/application/backup-job'

const ROOT = 'https://graph.microsoft.com/v1.0/me/drive/special/approot'
const MAX_BYTES = 5 * 1024 * 1024
/** Autorización exclusiva AppFolder: no recibe ni reutiliza tokens del adaptador de correo. */
export function oneDriveBackupStore(
  token: () => Promise<string>,
  send: typeof fetch = fetch,
  namespace?: 'preview' | 'personal',
  ownerId?: string,
): BackupStorage {
  if (
    ownerId !== undefined &&
    (!namespace || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(ownerId))
  )
    throw new Error('Propietario de respaldo inválido')
  const prefix = namespace ? `${namespace}${ownerId ? `/${ownerId}` : ''}` : ''
  const folder = prefix ? `${ROOT}:/${prefix}:` : ROOT
  const path = (name: string) => {
    if (!BACKUP_NAME.test(name)) throw new Error('Nombre de copia inválido')
    return `${ROOT}:/${prefix ? `${prefix}/` : ''}${name}`
  }
  async function request(url: string, init: RequestInit = {}) {
    const response = await send(url, {
      ...init,
      signal: AbortSignal.timeout(20000),
      redirect: 'manual',
      headers: { ...init.headers, Authorization: `Bearer ${await token()}` },
    })
    if (!response.ok && response.status !== 302) throw new Error('Almacenamiento de respaldo no disponible')
    return response
  }
  return {
    async list() {
      const response = await request(`${folder}/children?$select=name,file&$top=200`)
      const data: unknown = await response.json()
      if (
        !data ||
        typeof data !== 'object' ||
        !('value' in data) ||
        !Array.isArray(data.value) ||
        '@odata.nextLink' in data
      )
        throw new Error('No fue posible comprobar la lista completa de copias')
      return data.value
        .filter(
          (item: unknown): item is { name: string; file: object } =>
            !!item && typeof item === 'object' && 'name' in item && typeof item.name === 'string' && 'file' in item,
        )
        .map((item) => item.name)
    },
    async write(name, encrypted) {
      if (!encrypted.length || encrypted.length > MAX_BYTES)
        throw new Error('La copia supera el límite de tamaño validado')
      const response = await request(`${path(name)}:/content?@microsoft.graph.conflictBehavior=fail`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream', 'If-None-Match': '*' },
        body: new Uint8Array(encrypted).buffer,
      })
      if (!response.ok) throw new Error('No fue posible guardar la copia')
      const data: unknown = await response.json()
      if (
        !data ||
        typeof data !== 'object' ||
        !('name' in data) ||
        data.name !== name ||
        !('size' in data) ||
        data.size !== encrypted.length ||
        !('id' in data) ||
        typeof data.id !== 'string' ||
        !('file' in data)
      )
        throw new Error('No fue posible verificar la identidad de la copia guardada')
    },
    async read(name) {
      let response = await request(`${path(name)}:/content`)
      if (response.status === 302) {
        const raw = response.headers.get('location'),
          url = raw && URL.canParse(raw) ? new URL(raw) : null
        if (
          url?.protocol !== 'https:' ||
          url.username ||
          url.password ||
          !(url.hostname.endsWith('.files.1drv.com') || url.hostname === 'my.microsoftpersonalcontent.com')
        )
          throw new Error('Destino de descarga de respaldo no admitido')
        // La descarga firmada se hace sin Authorization ni cookies y sin seguir otro redirect.
        response = await send(url, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(20000) })
      }
      if (!response.ok || Number(response.headers.get('content-length') ?? 0) > MAX_BYTES)
        throw new Error('No fue posible recuperar la copia')
      const reader = response.body?.getReader()
      if (!reader) throw new Error('Copia vacía')
      const chunks: Uint8Array[] = []
      let length = 0
      try {
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          length += chunk.value.length
          if (length > MAX_BYTES) {
            await reader.cancel()
            throw new Error('La copia supera el límite de tamaño validado')
          }
          chunks.push(chunk.value)
        }
      } finally {
        reader.releaseLock()
      }
      const bytes = new Uint8Array(length)
      let at = 0
      for (const chunk of chunks) {
        bytes.set(chunk, at)
        at += chunk.length
      }
      return bytes
    },
    async remove(name) {
      const response = await request(path(name), { method: 'DELETE' })
      if (!response.ok) throw new Error('No fue posible aplicar la retención')
    },
  }
}
