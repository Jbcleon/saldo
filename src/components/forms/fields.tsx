import { ChevronDown } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'
import { useId } from 'react'
import { fieldStyles } from '../ui/form-field'

type Wrapper = { label: string; hint?: string }

function Hint({ id, children }: { id: string; children: string }) {
  return (
    <p id={id} className="field-hint">
      {children}
    </p>
  )
}

export function Field({ label, hint, ...input }: Wrapper & ComponentProps<'input'>) {
  const id = useId()
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className={fieldStyles}
        autoComplete="off"
        aria-describedby={hint ? `${id}-hint` : undefined}
        {...input}
      />
      {hint ? <Hint id={`${id}-hint`}>{hint}</Hint> : null}
    </div>
  )
}

/** Teclado numérico sin `type="number"`, que alteraría los decimales y el separador de miles. */
export const AmountField = (props: Wrapper & ComponentProps<'input'>) => <Field inputMode="decimal" {...props} />

export function Select({
  label,
  hint,
  children,
  ...select
}: Wrapper & ComponentProps<'select'> & { children: ReactNode }) {
  const id = useId()
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <span className="select-input-wrap">
        <select id={id} className={fieldStyles} aria-describedby={hint ? `${id}-hint` : undefined} {...select}>
          {children}
        </select>
        <ChevronDown aria-hidden="true" className="size-4" />
      </span>
      {hint ? <Hint id={`${id}-hint`}>{hint}</Hint> : null}
    </div>
  )
}
