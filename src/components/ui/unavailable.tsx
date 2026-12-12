import { PageHeader } from './page-header'
import { Notice } from './states'

/** Sección aprobada que aún no existe. Dice qué falta y qué hacer mientras, sin pantallas que finjan funcionar. */
export function Unavailable({ title, planned, meanwhile }: { title: string; planned: string[]; meanwhile?: string }) {
  return (
    <>
      <PageHeader title={title} />
      <Notice title="Aún no disponible">
        {meanwhile ? <p>{meanwhile}</p> : null}
        <p className="mt-2">Aquí podrás:</p>
        <ul className="mt-1 list-disc pl-5">
          {planned.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </Notice>
    </>
  )
}
