import Link from 'next/link'
import { buttonStyles } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'

export default function NotFound() {
  return (
    <>
      <PageHeader title="Esa página no existe" />
      <Link href="/" className={buttonStyles({ variant: 'primary' })}>
        Volver al inicio
      </Link>
    </>
  )
}
