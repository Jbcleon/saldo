import type { MetadataRoute } from 'next'

// Instalable. Sin service worker: nada de la información financiera se guarda para uso sin conexión.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Saldo',
    short_name: 'Saldo',
    description: 'Tu dinero, en perspectiva.',
    lang: 'es-CL',
    start_url: '/',
    display: 'standalone',
    background_color: '#f6f7f3',
    theme_color: '#15392b',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }],
  }
}
