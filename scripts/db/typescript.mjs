// Permite que un script de Node importe el código de `src` tal como está: alias `@/`, rutas sin extensión y TypeScript. Solo
// para scripts locales; la aplicación la compila Next.js.
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'

const SOURCE = new URL('../../src/', import.meta.url)

registerHooks({
  resolve(specifier, context, next) {
    const local = specifier.startsWith('@/')
    if (!local && !(specifier.startsWith('.') && context.parentURL?.endsWith('.ts'))) return next(specifier, context)
    const url = local ? new URL(specifier.slice(2), SOURCE) : new URL(specifier, context.parentURL)
    const found = ['.ts', '/index.ts', ''].map((end) => url.href + end).find((href) => existsSync(fileURLToPath(href)))
    return next(found ?? specifier, context)
  },
  load(url, context, next) {
    if (!url.startsWith('file:') || !url.endsWith('.ts')) return next(url, context)
    // `transform` y no solo quitar los tipos: el dominio declara propiedades en sus constructores.
    const source = stripTypeScriptTypes(readFileSync(fileURLToPath(url), 'utf8'), { mode: 'transform' })
    return { format: 'module', source, shortCircuit: true }
  },
})
