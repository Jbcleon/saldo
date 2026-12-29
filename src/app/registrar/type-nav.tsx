'use client'

import Link from 'next/link'
import { buttonStyles } from '@/components/ui/button'
import { cn } from '@/components/ui/cn'

export function TypeNav({ current, choices }: { current: string; choices: [string, { label: string }][] }) {
  return (
    <nav aria-label="Tipo de movimiento" className="choice-row">
      {choices.map(([value, { label }]) => (
        <Link
          key={value}
          href={`/registrar?tipo=${value}`}
          aria-current={current === value ? 'true' : undefined}
          className={cn(buttonStyles(), current === value && 'border-brand bg-tint text-brand')}
          onNavigate={(event) => {
            if (current === value) {
              event.preventDefault()
              return
            }
            const fields = document.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
              'main .entry-form input:not([type=hidden]), main .entry-form select',
            )
            const edited = [...fields].some((field) => {
              if (field instanceof HTMLSelectElement)
                return (
                  field.selectedIndex !==
                  Math.max(
                    0,
                    [...field.options].findIndex((option) => option.defaultSelected),
                  )
                )
              return field.value !== field.defaultValue || field.checked !== field.defaultChecked
            })
            if (edited && !window.confirm('Al cambiar el tipo se perderán los datos escritos. ¿Quieres continuar?'))
              event.preventDefault()
          }}
        >
          {label}
        </Link>
      ))}
    </nav>
  )
}
