/** JSONC de configuración: comentarios y comas finales, conservando íntegros los literales. */
export function parseJsonc(text) {
  let out = '',
    quoted = false,
    escaped = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i],
      n = text[i + 1]
    if (quoted) {
      out += c
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === '"') quoted = false
      continue
    }
    if (c === '"') {
      quoted = true
      out += c
      continue
    }
    if (c === '/' && n === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
      continue
    }
    if (c === '/' && n === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      if (i >= text.length) throw Error('JSONC inválido')
      i++
      out += ' '
      continue
    }
    if (c === ',') {
      let j = i + 1
      while (/\s/.test(text[j] ?? '') && j < text.length) j++
      if (text[j] === '}' || text[j] === ']') continue
    }
    out += c
  }
  let clean = ''
  quoted = false
  escaped = false
  for (let i = 0; i < out.length; i++) {
    const c = out[i]
    if (quoted) {
      clean += c
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === '"') quoted = false
      continue
    }
    if (c === '"') quoted = true
    if (c === ',') {
      let j = i + 1
      while (j < out.length && /\s/.test(out[j])) j++
      if (out[j] === '}' || out[j] === ']') continue
    }
    clean += c
  }
  return JSON.parse(clean)
}
