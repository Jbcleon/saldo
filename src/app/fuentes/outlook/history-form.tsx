'use client'

import { useState, useTransition } from 'react'
import { ActionForm } from '@/components/forms/action-form'
import { Field, Select } from '@/components/forms/fields'
import { buttonStyles } from '@/components/ui/button'
import type { GraphFolder } from '@/infrastructure/ingestion/mail/graph-http'
import { configureOutlookHistory, listOutlookFolders } from './actions'

export function OutlookHistoryForm({ today }: { today: string }) {
  const [folders, setFolders] = useState<GraphFolder[] | null>(null),
    [selected, setSelected] = useState('')
  const [error, setError] = useState(false),
    [pending, start] = useTransition()
  const load = (parent: string | null) =>
    start(async () => {
      const result = await listOutlookFolders(parent)
      setError(result.error)
      if (!result.error) {
        setFolders(result.folders)
        setSelected('')
      }
    })
  return (
    <ActionForm action={configureOutlookHistory} submitLabel="Importar histórico">
      <div className="space-y-3">
        {folders === null ? (
          <button
            type="button"
            className={buttonStyles({ variant: 'secondary' })}
            disabled={pending}
            onClick={() => load(null)}
          >
            {pending ? 'Cargando…' : 'Elegir carpeta bancaria'}
          </button>
        ) : (
          <>
            <Select
              label="Carpeta bancaria"
              name="folder"
              required
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
            >
              <option value="">Selecciona una carpeta</option>
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folder.displayName}
                </option>
              ))}
            </Select>
            <div className="form-actions">
              {folders.find((folder) => folder.id === selected)?.childFolderCount ? (
                <button
                  type="button"
                  className={buttonStyles({ variant: 'secondary' })}
                  disabled={pending}
                  onClick={() => load(selected)}
                >
                  Ver subcarpetas
                </button>
              ) : null}
              <button
                type="button"
                className={buttonStyles({ variant: 'secondary' })}
                disabled={pending}
                onClick={() => load(null)}
              >
                Carpetas principales
              </button>
            </div>
            <p className="field-hint">Solo esta carpeta; sus subcarpetas no se incluyen.</p>
          </>
        )}
        <p role="status">
          {error ? 'No fue posible cargar las carpetas. Inténtalo nuevamente.' : pending ? 'Cargando carpetas…' : ''}
        </p>
      </div>
      <div className="form-grid">
        <Field label="Desde" name="from" type="date" min="1990-01-01" max={today} required />
        <Field label="Hasta" name="through" type="date" min="1990-01-01" max={today} defaultValue={today} required />
      </div>
      <p className="field-hint">
        Cambiar el periodo reinicia la búsqueda sin duplicar lo ya detectado. Los correos no representan una cartola
        completa.
      </p>
    </ActionForm>
  )
}
