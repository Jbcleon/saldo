import { PageHeader } from './page-header'

/** Las funciones futuras se describen sin controles que aparenten estar operativos. */
export function Unavailable({ title, planned, meanwhile }: { title: string; planned: string[]; meanwhile?: string }) {
  return (
    <>
      <PageHeader title={title} />
      <section className="unavailable-content">
        <h2>Aún no disponible</h2>
        {meanwhile ? <p className="mt-3">{meanwhile}</p> : null}
        <p className="mt-6 text-sm">Previsto para esta sección</p>
        <ul>
          {planned.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>
    </>
  )
}
