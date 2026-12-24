/** Un encabezado tal como lo entrega el proveedor. */
export type MailHeader = { readonly name: string; readonly value: string }

/**
 * Qué resultado de autenticación cree Saldo. El proveedor agrega el suyo encima de los que traía el mensaje, que pudo
 * escribir cualquiera: solo vale el primero, y solo si lo firma quien se espera (RFC 8601, secciones 2.5 y 5).
 *
 * `authservId` es el identificador con que firma el proveedor, o `null` si no pone ninguno.
 */
export type HeaderTrust = { readonly authservId: string | null }

/** Más que esto no es un resultado de autenticación. */
const MAX_VALUE = 4_000

/** La dirección de un encabezado `From`, sin el nombre visible, o `''` si no hay una sola dirección. */
export function addressOf(from: string): string {
  const bracketed = from.match(/<([^<>]*)>/g)
  const address = (bracketed?.length === 1 ? bracketed[0].slice(1, -1) : from).trim().toLowerCase()
  return /^[^\s@<>",;]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(address) ? address : ''
}

/** Sin comentarios entre paréntesis. `null` si quedan paréntesis sin cerrar. */
function withoutComments(value: string): string | null {
  let text = value
  for (let depth = 0; depth < 4 && text.includes('('); depth++) text = text.replace(/\([^()]*\)/g, ' ')
  return /[()]/.test(text) ? null : text
}

/**
 * Si el proveedor comprobó con DMARC que el mensaje viene del dominio de `from`. Un resultado que no se entiende vale
 * como no comprobado.
 */
export function isAuthentic(headers: readonly MailHeader[], from: string, trust: HeaderTrust): boolean {
  const domain = addressOf(from).split('@')[1]
  const header = headers.find(({ name }) => name.trim().toLowerCase() === 'authentication-results')
  if (domain === undefined || header === undefined || header.value.length > MAX_VALUE) return false
  const text = withoutComments(header.value.toLowerCase())
  if (text === null) return false
  const [first = '', ...rest] = text.split(';').map((part) => part.trim())
  const signed = !first.includes('=')
  if (signed !== (trust.authservId !== null)) return false
  if (signed && first !== trust.authservId && first !== `${trust.authservId} 1`) return false
  const dmarc = (signed ? rest : [first, ...rest]).filter((part) => part.startsWith('dmarc='))
  if (dmarc.length !== 1) return false
  const [result, ...properties] = (dmarc[0] ?? '').split(/\s+/)
  return result === 'dmarc=pass' && properties.includes(`header.from=${domain}`)
}
