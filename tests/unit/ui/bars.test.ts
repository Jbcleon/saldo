import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Bar, barsOf } from '../../../src/components/planning/bars'
import { money } from '../../../src/contracts'

const known = (minor: bigint) => ({ state: 'known' as const, value: money('CLP', minor) })

describe('barras proporcionales', () => {
  it('dibuja cada barra con el ancho que le corresponde', () => {
    const widths = barsOf([known(200n), known(50n), { state: 'unknown', reasons: ['not_tracked'] }])
    expect(widths).toEqual([100, 25, null])
    expect(renderToStaticMarkup(createElement(Bar, { width: 25 }))).toContain('style="width:25%"')
  })
})
