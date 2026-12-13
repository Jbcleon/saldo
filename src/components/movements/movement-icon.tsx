import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Banknote,
  BookOpen,
  BusFront,
  Coffee,
  HeartPulse,
  House,
  type LucideIcon,
  Plug,
  Popcorn,
  Repeat2,
  Shirt,
  ShoppingBasket,
} from 'lucide-react'
import type { Movement } from '@/contracts'

// Solo categorías explícitas. Nunca se clasifica a partir del comercio o descripción.
const CATEGORY_ICONS = new Map<string, LucideIcon>(
  Object.entries({
    alimentacion: ShoppingBasket,
    educacion: BookOpen,
    suscripciones: Repeat2,
    salud: HeartPulse,
    'cuentas del hogar': Plug,
    vestuario: Shirt,
    'comida fuera': Coffee,
    vivienda: House,
    sueldo: Banknote,
    intereses: Banknote,
    transporte: BusFront,
    ocio: Popcorn,
  }),
)

export function MovementIcon({ movement }: { movement: Pick<Movement, 'category' | 'kind'> }) {
  const category = movement.category?.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase()
  const fallback = movement.kind === 'income' || movement.kind === 'refund' ? ArrowDownLeft : ArrowUpRight
  const Icon =
    movement.kind === 'own_transfer' || movement.kind === 'debt_payment'
      ? ArrowLeftRight
      : ((category ? CATEGORY_ICONS.get(category) : undefined) ?? fallback)
  return <Icon aria-hidden="true" className="size-4" />
}
