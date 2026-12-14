/** Minúsculas, sin tildes y con espacios simples: para comparar textos que cada fuente escribe a su manera. */
export const foldText = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()

/** Deja solo los últimos cuatro dígitos de algo que parece un número de tarjeta o de cuenta. */
export const maskNumbers = (text: string) =>
  text.replace(/\d(?:[ -]?\d){10,18}/g, (match) => `****${match.replace(/\D/g, '').slice(-4)}`)

/** Letras, números y signos visibles. Un carácter de control o de dirección podría alterar cómo se muestra el resto. */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu

/** Una descripción de la fuente, lista para guardarse: sin caracteres invisibles ni números completos. Puede quedar vacía. */
export const toLabel = (text: string) =>
  maskNumbers(text.replace(UNSAFE, ' ').replace(/\s+/g, ' ')).trim().slice(0, 120).trim()

/** Palabras que sirven para reconocer un comercio o una persona. Las cortas y los números sueltos no dicen nada. */
const words = (text: string) => new Set(foldText(text).match(/[a-z]{3,}/g) ?? [])

/** Si comparten al menos la mitad de las palabras de la descripción más breve. */
export function similar(a: string, b: string): boolean {
  const [short, long] = [words(a), words(b)].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>]
  const shared = [...short].filter((word) => long.has(word)).length
  return shared > 0 && shared * 2 >= short.size
}
