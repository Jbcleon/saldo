'use client'

import { ChevronDown } from 'lucide-react'
import { startTransition, useActionState, useState } from 'react'
import { fieldStyles } from '@/components/ui/form-field'
import { buttonStyles } from '../../components/ui/button'
import type { UploadState } from '../_forms/imports'
import { EVIDENCE_LABEL, NOTICE_LABEL } from './labels'

const IDLE: UploadState = { form: { status: 'idle' }, preview: null }

/** Dos pasos con el mismo formulario: primero muestra lo que contiene el archivo y después lo importa. */
export function Upload({
  action,
  institutions,
}: {
  action: (previous: UploadState, form: FormData) => Promise<UploadState>
  institutions: { id: string; name: string }[]
}) {
  const [{ form, preview, needsPassword }, dispatch, pending] = useActionState(action, IDLE)
  // Al cambiar el archivo, la vista previa anterior deja de describirlo.
  const [stale, setStale] = useState(false)
  const shown = stale ? null : preview

  return (
    <form
      className="entry-form"
      onSubmit={(event) => {
        event.preventDefault()
        const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
        const data = new FormData(event.currentTarget)
        data.set('intent', submitter?.value ?? 'revisar')
        setStale(false)
        startTransition(() => dispatch(data))
      }}
    >
      <div className="field">
        <label htmlFor="file">Cartola, estado de cuenta u OFX</label>
        <input
          id="file"
          name="file"
          type="file"
          accept=".csv,.xls,.xlsx,.ofx,.pdf"
          required
          className={fieldStyles}
          onChange={(event) => {
            const password = event.currentTarget.form?.elements.namedItem('documentPassword')
            if (password instanceof HTMLInputElement) password.value = ''
            setStale(true)
          }}
        />
        <p className="field-hint">Hasta 5 MB. El archivo no se guarda.</p>
      </div>
      <div className="field">
        <label htmlFor="institution">Institución</label>
        <span className="select-input-wrap">
          <select id="institution" name="institution" className={fieldStyles} onChange={() => setStale(true)}>
            <option value="">Reconocer automáticamente</option>
            {institutions.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <ChevronDown aria-hidden="true" className="size-4" />
        </span>
      </div>

      {needsPassword && !stale ? (
        <div className="field">
          <label htmlFor="document-password">Contraseña del PDF</label>
          <input
            id="document-password"
            name="documentPassword"
            type="password"
            autoComplete="off"
            maxLength={256}
            required
            className={fieldStyles}
          />
          <p className="field-hint">Solo para abrir este archivo. No se guarda.</p>
        </div>
      ) : null}

      {shown ? (
        <div className="space-y-4">
          <div>
            <p className="font-medium">
              {shown.source} de {shown.institution}
            </p>
            <p className="field-hint">{EVIDENCE_LABEL[shown.evidence as keyof typeof EVIDENCE_LABEL]}</p>
          </div>
          {shown.notices.length ? (
            <ul className="text-negative text-sm">
              {shown.notices.map((notice) => (
                <li key={`${notice.code}${notice.locator}`}>
                  {NOTICE_LABEL[notice.code as keyof typeof NOTICE_LABEL]}
                  {notice.locator ? ` (${notice.locator})` : ''}
                </li>
              ))}
            </ul>
          ) : null}
          {shown.sections.map((section, index) => (
            <div className="field" key={`${section.ref}${section.unit}`}>
              <label htmlFor={`account-${index}`}>
                {section.ref ? `Cuenta ${section.ref}` : 'Cuenta'} en {section.unit}: {section.movements} movimientos
                {section.statement ? ' y estado de cuenta' : ''}
              </label>
              <span className="select-input-wrap">
                <select id={`account-${index}`} name="account" defaultValue={section.linked} className={fieldStyles}>
                  <option value="">No importar</option>
                  {section.accounts.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
                <ChevronDown aria-hidden="true" className="size-4" />
              </span>
            </div>
          ))}
        </div>
      ) : null}

      <div className="form-actions flex flex-wrap gap-3">
        {shown ? (
          <button type="submit" value="importar" disabled={pending} className={buttonStyles({ variant: 'primary' })}>
            {pending ? 'Guardando…' : 'Importar para revisar'}
          </button>
        ) : (
          <button type="submit" value="revisar" disabled={pending} className={buttonStyles({ variant: 'primary' })}>
            {pending ? 'Leyendo…' : 'Ver contenido'}
          </button>
        )}
      </div>
      <p aria-live="polite" className={form.status === 'error' ? 'text-negative text-sm' : 'text-sm'}>
        {form.status !== 'idle' && !pending ? form.message : ''}
      </p>
    </form>
  )
}
