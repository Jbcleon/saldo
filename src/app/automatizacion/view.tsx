import { randomUUID } from 'node:crypto'
import { ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { ActionForm } from '@/components/forms/action-form'
import { Select } from '@/components/forms/fields'
import { buttonStyles } from '@/components/ui/button'
import { DetailDialog } from '@/components/ui/detail-dialog'
import { formatFullDay } from '@/components/ui/format'
import { Amount } from '@/components/ui/money'
import { Section } from '@/components/ui/page-header'
import { Notice } from '@/components/ui/states'
import type { Category, ImportBasis, ImportedRecord, InstitutionProfile } from '@/contracts'
import * as actions from '../_forms/actions'
import { EVIDENCE_LABEL, NOTICE_LABEL, signed } from './labels'
import { Upload } from './upload'

type Props = {
  basis: ImportBasis
  institutions: readonly InstitutionProfile[]
  accounts: readonly { id: string; name: string }[]
  categories: readonly Category[]
}

const CHANNEL_LABEL = { file: 'Archivos', email: 'Buzón ficticio', api: 'Proveedor' } as const

function Pending({ record, account }: { record: ImportedRecord; account: string | undefined }) {
  const { content } = record
  const title =
    content.type === 'movement'
      ? content.movement.description
      : `Estado de cuenta al ${formatFullDay(content.statement.closingOn)}`
  const when = content.type === 'movement' ? formatFullDay(content.movement.occurredOn) : null
  return (
    <li>
      <Link href={`/automatizacion/revisar/${record.id}`} className="flex min-h-11 items-center gap-3 py-3">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{title}</span>
          <span className="block text-ink-soft text-sm">
            {[when, account ?? 'Sin cuenta'].filter(Boolean).join(' · ')}
          </span>
        </span>
        <Amount
          value={content.type === 'movement' ? signed(content.movement) : content.statement.total}
          className="font-semibold"
        />
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-ink-soft" />
      </Link>
    </li>
  )
}

/** Lo que se ve sin desplegar. */
const VISIBLE = 8

function List({ records, names }: { records: ImportedRecord[]; names: Map<string, string> }) {
  return (
    <ul className="divide-y divide-rule">
      {records.map((record) => (
        <Pending key={record.id} record={record} account={names.get(record.accountId ?? '')} />
      ))}
    </ul>
  )
}

function SourceAccountLinks({
  basis,
  institutions,
  names,
}: Pick<Props, 'basis' | 'institutions'> & { names: Map<string, string> }) {
  if (!basis.links.length) return null

  return (
    <DetailDialog className="disclosure-trigger" title="Cuentas vinculadas" trigger="Cuentas vinculadas">
      <p className="text-ink-soft text-sm">
        El vínculo se usa en las próximas importaciones. Puedes corregir un registro que ya está por confirmar desde su
        revisión.
      </p>
      <ul className="divide-y divide-rule">
        {basis.links.map((link) => {
          const { institutionId, ref, unit, accountId } = link
          const institution = institutions.find(({ id }) => id === institutionId)?.name ?? institutionId
          const alternatives = basis.accounts.filter(
            (account) => account.status === 'open' && account.unit === unit && account.accountId !== accountId,
          )
          return (
            <li key={JSON.stringify([institutionId, ref, unit])} className="space-y-2 py-4">
              <h3 className="font-medium">
                {institution} · {ref} · {unit}
              </h3>
              <p className="text-ink-soft text-sm">Cuenta actual: {names.get(accountId) ?? 'Sin nombre disponible'}</p>
              {alternatives.length ? (
                <ActionForm action={actions.changeSourceAccount} submitLabel="Guardar vínculo" variant="secondary">
                  <input type="hidden" name="institutionId" value={institutionId} />
                  <input type="hidden" name="ref" value={ref} />
                  <input type="hidden" name="unit" value={unit} />
                  <Select label="Nueva cuenta" name="accountId" required>
                    <option value="">Elige una cuenta</option>
                    {alternatives.map(({ accountId }) => (
                      <option key={accountId} value={accountId}>
                        {names.get(accountId)}
                      </option>
                    ))}
                  </Select>
                </ActionForm>
              ) : (
                <p className="text-ink-soft text-sm">No hay otra cuenta abierta en esta moneda.</p>
              )}
            </li>
          )
        })}
      </ul>
    </DetailDialog>
  )
}

export function Automation({
  basis,
  institutions,
  accounts,
  categories,
  samples = true,
  showDocumentSample = false,
}: Props & { samples?: boolean; showDocumentSample?: boolean }) {
  const names = new Map(accounts.map(({ id, name }) => [id, name]))
  const email = basis.connections.find(({ channel }) => channel === 'email')
  return (
    <div
      id="por-confirmar"
      className="automation-workspace scroll-mt-5 min-w-0 space-y-7 rounded-xl border border-rule bg-surface p-4 sm:p-6"
    >
      <Section
        title={basis.pendingCount ? `Por confirmar (${basis.pendingCount})` : 'Por confirmar'}
        action={
          basis.pending.length ? (
            <Link href="/automatizacion/confirmar-lote" className={buttonStyles({ variant: 'secondary' })}>
              Revisar en lote
            </Link>
          ) : null
        }
      >
        {basis.pending.length === 0 ? (
          <Notice title="Nada por revisar">Aquí aparecen los movimientos que puedes confirmar.</Notice>
        ) : (
          <>
            <List records={basis.pending.slice(0, VISIBLE)} names={names} />
            {basis.pending.length > VISIBLE ? (
              <DetailDialog
                className="disclosure-trigger"
                title={<>Ver los otros {basis.pending.length - VISIBLE}</>}
                trigger={<>Ver los otros {basis.pending.length - VISIBLE}</>}
              >
                <List records={basis.pending.slice(VISIBLE)} names={names} />
              </DetailDialog>
            ) : null}
          </>
        )}
        {basis.pendingCount > basis.pending.length ? (
          <p className="field-hint">
            Se muestran los {basis.pending.length} más antiguos. El resto aparece al resolver estos.
          </p>
        ) : null}
      </Section>

      {samples ? (
        <Section title="Correo">
          <p className="text-ink-soft text-sm">
            {samples
              ? 'Un buzón ficticio para probar. Saldo no lee tu correo ni tus cuentas reales.'
              : 'No hay una fuente de correo conectada.'}
          </p>
          {email?.lastSyncedAt ? (
            <p className="text-sm">Última revisión: {formatFullDay(email.lastSyncedAt.slice(0, 10))}.</p>
          ) : null}
          {email?.attempt && email.attempt.state !== 'running' ? (
            <p className="text-negative text-sm">El último intento falló. Lo ya recibido se conserva.</p>
          ) : null}
          {email?.skipped?.unreadable ? (
            <p className="text-negative text-sm">
              {email.skipped.unreadable === 1
                ? 'Un aviso no se pudo leer'
                : `${email.skipped.unreadable} avisos no se pudieron leer`}
              : puede faltar un movimiento.
            </p>
          ) : null}
          {email?.gaps.map((gap) => (
            <p key={gap.from} className="text-negative text-sm">
              No se pudo leer del {formatFullDay(gap.from)} al {formatFullDay(gap.to)}.
            </p>
          ))}
          {samples ? (
            <ActionForm action={actions.syncMailbox} submitLabel="Revisar el buzón" variant="secondary" />
          ) : null}
        </Section>
      ) : null}

      <Section
        title="Importación manual"
        action={<DocumentImport institutions={institutions} samples={showDocumentSample} />}
      >
        <p className="max-w-prose text-ink-soft text-sm">Carga una cartola para revisar sus movimientos en Saldo.</p>
        <details className="mt-3">
          <summary className="disclosure-trigger">Más opciones de importación</summary>
          <div className="mt-2 flex flex-wrap gap-3">
            <SourceAccountLinks basis={basis} institutions={institutions} names={names} />

            {basis.batches.length ? (
              <DetailDialog
                className="disclosure-trigger"
                title={<>Documentos recibidos ({basis.batches.length})</>}
                trigger={<>Documentos recibidos ({basis.batches.length})</>}
              >
                <ul className="mt-2 divide-y divide-rule">
                  {basis.batches.map((batch) => (
                    <li key={batch.id} className="py-3 text-sm">
                      <p className="break-words font-medium">{batch.name}</p>
                      <p className="text-ink-soft">
                        {
                          CHANNEL_LABEL[
                            basis.connections.find(({ id }) => id === batch.connectionId)?.channel ?? 'file'
                          ]
                        }
                        , {formatFullDay(batch.receivedAt.slice(0, 10))}: {batch.records.pending} por confirmar,{' '}
                        {batch.records.confirmed} importados, {batch.records.linked} conciliados,{' '}
                        {batch.records.dismissed} descartados.
                      </p>
                      {batch.notices.map((notice) => (
                        <p key={`${notice.code}${notice.locator}`} className="text-negative">
                          {NOTICE_LABEL[notice.code]}
                          {notice.locator ? ` (${notice.locator})` : ''}
                        </p>
                      ))}
                    </li>
                  ))}
                </ul>
              </DetailDialog>
            ) : null}

            {basis.rules.length ? (
              <DetailDialog
                className="disclosure-trigger"
                title={<>Reglas de categoría ({basis.rules.length})</>}
                trigger={<>Reglas de categoría ({basis.rules.length})</>}
              >
                <ul className="mt-2 divide-y divide-rule">
                  {basis.rules.map((rule) => (
                    <li key={rule.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                      <span>
                        «{rule.contains}»: {categories.find(({ id }) => id === rule.categoryId)?.name ?? 'Categoría'}
                        {rule.enabled ? '' : ' (desactivada)'}
                      </span>
                      <ActionForm
                        action={actions.toggleRule}
                        reference={randomUUID()}
                        submitLabel={rule.enabled ? 'Desactivar' : 'Activar'}
                        variant="secondary"
                      >
                        <input type="hidden" name="ruleId" value={rule.id} />
                      </ActionForm>
                    </li>
                  ))}
                </ul>
              </DetailDialog>
            ) : null}

            <DetailDialog
              className="disclosure-trigger"
              title={<>Formatos que se reconocen</>}
              trigger={<>Formatos que se reconocen</>}
            >
              {institutions.map((institution) => (
                <div key={institution.id}>
                  <h3 className="mt-3 font-medium">{institution.name}</h3>
                  <ul className="divide-y divide-rule">
                    {institution.sources.map((source) => (
                      <li key={source.id} className="py-2 text-sm">
                        <p>
                          {source.label}
                          {source.formats.length ? ` (${source.formats.join(', ').toUpperCase()})` : ' (correo)'}
                        </p>
                        <p className="text-ink-soft">{EVIDENCE_LABEL[source.evidence]}</p>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </DetailDialog>
          </div>
        </details>
      </Section>
    </div>
  )
}

export function DocumentImport({ institutions, samples = false }: Pick<Props, 'institutions'> & { samples?: boolean }) {
  return (
    <DetailDialog
      title="Importar documento"
      trigger="Importar documento"
      className={buttonStyles({ variant: 'secondary' })}
    >
      <Upload action={actions.uploadDocument} institutions={institutions.map(({ id, name }) => ({ id, name }))} />
      {samples ? (
        <p className="mt-4 text-ink-soft text-sm">
          Para este entorno puedes{' '}
          <a href="/muestras/cartola.csv" download className="text-brand underline underline-offset-4">
            descargar una cartola ficticia
          </a>
          . Crea una cuenta de prueba con saldo inicial de $100.000, a una fecha anterior a los movimientos. Revisa cada
          uno antes de confirmarlo.
        </p>
      ) : null}
    </DetailDialog>
  )
}
