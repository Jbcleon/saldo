'use client'

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <div role="alert" className="rounded-xl border border-rule bg-notice p-4">
      <h1 className="font-semibold text-xl">Algo falló al mostrar esta página</h1>
      <p className="mt-1 text-ink-soft">Tus registros no cambiaron.</p>
      <button
        type="button"
        onClick={reset}
        className="mt-4 min-h-11 rounded-lg border border-rule-strong px-4 font-medium text-sm hover:bg-tint"
      >
        Intentar de nuevo
      </button>
    </div>
  )
}
