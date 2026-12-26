import { redirect } from 'next/navigation'
import { first, type SearchParams } from '../_data/reader'

export default async function BreakdownPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams
  const query = new URLSearchParams()
  for (const key of ['meses', 'escenario'] as const) {
    const value = first(params[key])
    if (value) query.set(key, value)
  }
  redirect(`/${query.size ? `?${query}` : ''}#desglose`)
}
