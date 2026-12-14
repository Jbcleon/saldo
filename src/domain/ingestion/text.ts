/** Minúsculas, sin tildes y con espacios simples: para comparar textos que cada fuente escribe a su manera. */
export const foldText = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()

/** Un número de tarjeta o de cuenta, aunque venga separado, o un RUT. Una fecha se reconoce para no tocarla. En Chile una cuenta puede tener ocho dígitos. */
const IDENTIFIER =
  /(?<date>\b(?:0[1-9]|[12]\d|3[01])-(?:0[1-9]|1[0-2])-20\d\d(?![-\d]))|\d{1,2}(?:\.\d{3}){2}-[\dk]|\d(?:[ -]?\d){10,}|\d{8,}/gi

/** Deja solo los últimos cuatro dígitos de algo que parece identificar a una persona, una tarjeta o una cuenta. */
export const maskNumbers = (text: string) =>
  text.replace(IDENTIFIER, (match, date) => date ?? `****${match.replace(/\D/g, '').slice(-4)}`)

/** Los primeros `length` caracteres. Nunca deja medio emoji al final: PostgreSQL rechazaría el documento completo. */
export const clip = (text: string, length: number) => text.slice(0, length).replace(/\p{Cs}$/u, '')

/** Letras, números y signos visibles. Un carácter de control o de dirección podría alterar cómo se muestra el resto. */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu

/** Una descripción de la fuente, lista para guardarse: sin caracteres invisibles ni números completos. Puede quedar vacía. */
export const toLabel = (text: string) =>
  clip(maskNumbers(text.replace(UNSAFE, ' ').replace(/\s+/g, ' ')).trim(), 120).trim()

/** Palabras que sirven para reconocer un comercio o una persona. Las cortas y los números sueltos no dicen nada. */
const words = (text: string) => new Set(foldText(text).match(/[a-z]{3,}/g) ?? [])

/** Si comparten al menos la mitad de las palabras de la descripción más breve. */
export function similar(a: string, b: string): boolean {
  const [short, long] = [words(a), words(b)].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>]
  const shared = [...short].filter((word) => long.has(word)).length
  return shared > 0 && shared * 2 >= short.size
}
