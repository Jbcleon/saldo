// El adaptador ejecuta Next con la dependencia fijada y sin el shim pnpm del builder.
export default {
  default: { override: { wrapper: 'node', converter: 'node' } },
  buildCommand: 'node ./node_modules/next/dist/bin/next build',
}
