import {
  Activity,
  CalendarRange,
  CreditCard,
  Ellipsis,
  House,
  Landmark,
  type LucideIcon,
  Settings,
  Target,
  Workflow,
} from 'lucide-react'

export type NavItem = { href: string; label: string; icon: LucideIcon; short?: string }

export const SIDEBAR_ITEMS: NavItem[] = [
  { href: '/', label: 'Inicio', icon: House },
  { href: '/movimientos', label: 'Movimientos', icon: Activity },
  { href: '/cuentas', label: 'Cuentas y patrimonio', short: 'Cuentas', icon: Landmark },
  { href: '/tarjetas', label: 'Tarjetas y financiamiento', short: 'Tarjetas', icon: CreditCard },
  { href: '/planificacion', label: 'Planificación', icon: CalendarRange },
  { href: '/metas', label: 'Metas', icon: Target },
  { href: '/automatizacion', label: 'Automatización', icon: Workflow },
  { href: '/configuracion', label: 'Configuración', icon: Settings },
]

export const TAB_ITEMS: NavItem[] = [
  { href: '/', label: 'Inicio', icon: House },
  { href: '/movimientos', label: 'Actividad', icon: Activity },
  { href: '/tarjetas', label: 'Tarjetas', icon: CreditCard },
  { href: '/planificacion', label: 'Planificar', icon: CalendarRange },
  { href: '/mas', label: 'Más', icon: Ellipsis },
]

/** Secciones que en el iPhone se abren desde "Más". */
export const MORE_HREFS = ['/cuentas', '/metas', '/automatizacion', '/configuracion']
