'use client'

import { ArrowLeft, ChevronRight } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'

/** Una acción y sus campos por vez; la lógica y las acciones de servidor siguen en sus formularios. */
export function ActionChoices({ choices }: { choices: readonly { label: string; content: ReactNode }[] }) {
  const [selected, setSelected] = useState<number | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const previous = useRef<number | null>(null)
  useEffect(() => {
    if (selected !== null) heading.current?.focus()
    else if (previous.current !== null) buttons.current[previous.current]?.focus()
    previous.current = selected
  }, [selected])
  const choice = selected === null ? null : choices[selected]
  return choice ? (
    <div className="action-choice-content">
      <button type="button" className="action-back" onClick={() => setSelected(null)}>
        <ArrowLeft aria-hidden="true" className="size-4" /> Otras acciones
      </button>
      <h3 ref={heading} tabIndex={-1} className="mb-4 font-medium">
        {choice.label}
      </h3>
      {choice.content}
    </div>
  ) : (
    <div className="action-choices">
      {choices.map((item, index) => (
        <button
          type="button"
          className="action-choice-button"
          key={item.label}
          ref={(node) => {
            buttons.current[index] = node
          }}
          onClick={() => setSelected(index)}
        >
          {item.label}
          <ChevronRight aria-hidden="true" className="size-4 shrink-0" />
        </button>
      ))}
    </div>
  )
}
