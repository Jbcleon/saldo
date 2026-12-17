import { beforeEach, describe, expect, it, vi } from 'vitest'
import { signOutCurrent, signOutOthers } from '@/app/entrar/actions'
import { enrollFactor, removeFactor, verifyFactor } from '@/app/seguridad/actions'

const mock = vi.hoisted(() => ({
  enroll: vi.fn(),
  verify: vi.fn(),
  factors: vi.fn(),
  level: vi.fn(),
  remove: vi.fn(),
  rpc: vi.fn(),
  signOut: vi.fn(),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({
  redirect: (target: string) => {
    throw new Error(`redirect:${target}`)
  },
}))
vi.mock('@/app/_auth/action-client', () => ({
  signedActionClient: async () => ({
    auth: {
      mfa: {
        enroll: mock.enroll,
        challengeAndVerify: mock.verify,
        listFactors: mock.factors,
        getAuthenticatorAssuranceLevel: mock.level,
        unenroll: mock.remove,
      },
      signOut: mock.signOut,
    },
    rpc: mock.rpc,
  }),
}))
const factor = '00000000-0000-4000-8000-000000000001'
const form = () => {
  const f = new FormData()
  f.set('factorId', factor)
  f.set('code', '123456')
  return f
}
beforeEach(() => {
  vi.clearAllMocks()
  mock.level.mockResolvedValue({ data: { currentLevel: 'aal2' }, error: null })
  mock.factors.mockResolvedValue({ data: { totp: [{ id: factor }] }, error: null })
  mock.verify.mockResolvedValue({ error: null })
  mock.rpc.mockResolvedValue({ error: null })
  mock.signOut.mockResolvedValue({ error: null })
})
describe('MFA y cierre de sesiones', () => {
  it('presenta la URI de imagen emitida por el SDK sin codificarla dos veces', async () => {
    const qr = 'data:image/svg+xml;utf-8,<svg xmlns="http://www.w3.org/2000/svg"/>'
    mock.enroll.mockResolvedValue({ data: { id: factor, totp: { secret: 'SYNTHETIC', qr_code: qr } }, error: null })
    expect(await enrollFactor()).toEqual({ status: 'ready', factorId: factor, secret: 'SYNTHETIC', qr })
  })
  it('no verifica código mal formado y no guarda una política tras código rechazado', async () => {
    const bad = form()
    bad.set('code', '12')
    expect((await verifyFactor({ status: 'idle' }, bad)).status).toBe('error')
    expect(mock.verify).not.toHaveBeenCalled()
    mock.verify.mockResolvedValue({ error: { message: 'rejected' } })
    expect((await verifyFactor({ status: 'idle' }, form())).status).toBe('error')
    expect(mock.rpc).not.toHaveBeenCalled()
  })
  it('activa la exigencia persistente solo tras verificar y no oculta un fallo al guardarla', async () => {
    mock.rpc.mockResolvedValueOnce({ error: { message: 'unavailable' } })
    expect((await verifyFactor({ status: 'idle' }, form())).status).toBe('error')
    await expect(verifyFactor({ status: 'idle' }, form())).rejects.toThrow('redirect:/')
    expect(mock.rpc).toHaveBeenLastCalledWith('require_space_mfa', { request: {} })
  })
  it('no retira el último factor ni acepta AAL1 para retirar otro', async () => {
    expect((await removeFactor({ status: 'idle' }, form())).status).toBe('error')
    mock.factors.mockResolvedValue({ data: { totp: [{ id: factor }, { id: 'replacement' }] }, error: null })
    mock.level.mockResolvedValue({ data: { currentLevel: 'aal1' }, error: null })
    expect((await removeFactor({ status: 'idle' }, form())).status).toBe('error')
    expect(mock.remove).not.toHaveBeenCalled()
  })
  it('distingue cierre de esta sesión y revocación de las otras', async () => {
    await expect(signOutCurrent()).rejects.toThrow('redirect:/entrar')
    expect(mock.signOut).toHaveBeenLastCalledWith({ scope: 'local' })
    expect((await signOutOthers()).status).toBe('done')
    expect(mock.signOut).toHaveBeenLastCalledWith({ scope: 'others' })
    mock.signOut.mockResolvedValue({ error: { message: 'unavailable' } })
    expect((await signOutOthers()).status).toBe('error')
  })
})
