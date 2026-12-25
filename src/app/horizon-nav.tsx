import { buttonStyles } from '@/components/ui/button'
import { fieldStyles } from '@/components/ui/form-field'
import { HORIZONS, type Horizon } from '@/contracts'

/** GET explícito: conserva navegación y cálculos incluso sin eventos de selección del navegador. */
export function HorizonNav({ path, horizon, detail }: { path: string; horizon: Horizon; detail?: boolean }) {
  return (
    <form action={path} className="horizon-control">
      {detail ? <input type="hidden" name="vista" value="detalle" /> : null}
      <label htmlFor="horizon-months">Horizonte</label>
      <select id="horizon-months" name="meses" defaultValue={horizon} className={fieldStyles}>
        {HORIZONS.map((value) => (
          <option key={value} value={value}>
            {value === 1 ? '1 mes' : `${value} meses`}
          </option>
        ))}
      </select>
      <button type="submit" className={buttonStyles({ variant: 'secondary' })}>
        Aplicar
      </button>
    </form>
  )
}
