/** Más que esto no es un aviso. Acota el trabajo de convertirlo. */
const MAX_CONTENT = 200_000

const NAMED: Record<string, string> = {
  ...{ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' },
  ...{ aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', uuml: 'ü' },
  ...{ Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Ntilde: 'Ñ', Uuml: 'Ü' },
}
/** Etiquetas que separan líneas. */
const BREAKS = new Set(['br', 'p', 'div', 'tr', 'li', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
/** Su contenido no es texto. */
const HIDDEN = new Set(['style', 'script', 'head', 'title'])

const entity = (match: string, name: string) => {
  if (!name.startsWith('#')) return NAMED[name] ?? match
  const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1))
  return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : match
}

/** El texto de un cuerpo HTML, línea por línea. Recorre el contenido una sola vez, sin patrones que puedan retroceder. */
function htmlText(html: string): string {
  let text = ''
  let hidden: string | null = null
  for (let at = 0; at < html.length; ) {
    const open = html.indexOf('<', at)
    if (open < 0) {
      if (hidden === null) text += html.slice(at)
      break
    }
    if (hidden === null) text += html.slice(at, open)
    const close = html.indexOf('>', open)
    if (close < 0) break
    const tag = html
      .slice(open + 1, close)
      .trim()
      .toLowerCase()
    const closing = tag.startsWith('/')
    const name = (closing ? tag.slice(1) : tag).match(/^[a-z][a-z0-9]*/)?.[0] ?? ''
    if (hidden !== null) {
      if (closing && name === hidden) hidden = null
    } else if (HIDDEN.has(name) && !closing && !tag.endsWith('/')) {
      hidden = name
    } else {
      text += BREAKS.has(name) ? '\n' : ' '
    }
    at = close + 1
  }
  return text.replace(/&(#\d{1,7}|#x[\da-f]{1,6}|[a-z]{2,6});/gi, entity)
}

/** El texto de un cuerpo, sin formato y con espacios ordenados. */
export function bodyText(content: string, type: 'text' | 'html'): string {
  const bounded = content.slice(0, MAX_CONTENT)
  return (type === 'html' ? htmlText(bounded) : bounded)
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[\s]*/g, '\n')
    .trim()
}
