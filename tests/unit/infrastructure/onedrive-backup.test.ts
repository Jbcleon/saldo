import { describe, expect, it } from 'vitest'
import { oneDriveBackupStore } from '@/infrastructure/backup/onedrive'

const name = 'saldo-v1-2026-12-17T12-00-00-000Z-00000000-0000-4000-8000-000000000001.saldo.enc'
const bytes = new TextEncoder().encode('saldo.sealed-backup.v1\ncontenido cifrado de prueba')
function transport(queue: Response[]) {
  const calls: { url: string; init?: RequestInit }[] = []
  const send: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), ...(init ? { init } : {}) })
    const response = queue.shift()
    if (!response) throw new Error('Sin respuesta sintética')
    return response
  }
  return { send, calls }
}
describe('almacenamiento de respaldos en AppFolder', () => {
  it('usa únicamente AppFolder y no sobrescribe un archivo existente', async () => {
    const { send, calls } = transport([
      Response.json({ id: 'synthetic-item', name, size: bytes.length, file: {} }, { status: 201 }),
      Response.json({ value: [{ name, file: {} }] }),
    ])
    const store = oneDriveBackupStore(async () => 'synthetic-graph-token', send)
    await store.write(name, bytes)
    expect(await store.list()).toEqual([name])
    for (const call of calls) {
      const url = new URL(call.url)
      expect(url.origin).toBe('https://graph.microsoft.com')
      expect(url.pathname.startsWith('/v1.0/me/drive/special/approot')).toBe(true)
    }
    expect(new Headers(calls[0]?.init?.headers).get('If-None-Match')).toBe('*')
    expect(calls[0]?.url).toContain('@microsoft.graph.conflictBehavior=fail')
    await expect(store.read('../otro')).rejects.toThrow('Nombre')
  })
  it.each(['test.files.1drv.com', 'my.microsoftpersonalcontent.com'])(
    'la descarga firmada de %s no recibe el token Graph ni permite otros destinos',
    async (host) => {
      const { send, calls } = transport([
        new Response(null, { status: 302, headers: { location: `https://${host}/download?synthetic=1` } }),
        new Response(bytes),
      ])
      const store = oneDriveBackupStore(async () => 'synthetic-graph-token', send)
      expect(await store.read(name)).toEqual(bytes)
      expect(new Headers(calls[1]?.init?.headers).has('Authorization')).toBe(false)
      expect(calls[1]?.init?.credentials).toBe('omit')
      const bad = transport([
        new Response(null, { status: 302, headers: { location: 'https://other.example.test/private' } }),
      ])
      await expect(oneDriveBackupStore(async () => 'synthetic', bad.send).read(name)).rejects.toThrow('Destino')
      expect(bad.calls).toHaveLength(1)
    },
  )
  it('no poda a partir de una lista incompleta ni acepta errores o copias demasiado grandes', async () => {
    const incomplete = transport([Response.json({ value: [], '@odata.nextLink': 'https://graph.microsoft.com/otra' })])
    await expect(oneDriveBackupStore(async () => 'synthetic', incomplete.send).list()).rejects.toThrow('lista completa')
    const denied = transport([new Response('detalle no publicable', { status: 401 })])
    await expect(oneDriveBackupStore(async () => 'synthetic', denied.send).read(name)).rejects.toThrow('no disponible')
    const store = oneDriveBackupStore(async () => 'synthetic', denied.send)
    await expect(store.write(name, new Uint8Array(6 * 1024 * 1024))).rejects.toThrow('tamaño')
  })
  it('limita también una respuesta por chunks sin Content-Length', async () => {
    let n = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (n++ < 2) controller.enqueue(new Uint8Array(3 * 1024 * 1024))
        else controller.close()
      },
    })
    const { send } = transport([new Response(body)])
    await expect(oneDriveBackupStore(async () => 'synthetic', send).read(name)).rejects.toThrow('tamaño')
  })
})

it.each(['preview', 'personal'] as const)('limita lista, lectura y retención a la subcarpeta %s', async (namespace) => {
  const { send, calls } = transport([
    Response.json({ value: [] }),
    new Response(bytes),
    new Response(null, { status: 204 }),
  ])
  const store = oneDriveBackupStore(async () => 'synthetic-token', send, namespace)
  await store.list()
  await store.read(name)
  await store.remove(name)
  for (const call of calls) expect(new URL(call.url).pathname).toContain(`/approot:/${namespace}`)
})
