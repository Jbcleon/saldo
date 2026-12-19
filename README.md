# saldo.

**Tu dinero, en perspectiva.** Finanzas personales para Chile: cuánto hay, cuánto está comprometido y cuánto queda libre.

> Existe un preview privado de prueba, con PostgreSQL y Auth en Supabase Free y hosting en AWS Amplify Gen 3 Basic. Todos sus datos son sintéticos. La quinta ola prepara una versión candidata para uso personal; habilitar datos reales requiere validación y autorización explícita.

## Diseño

- **Contabilidad de partida doble.** Los asientos son inmutables y se corrigen con una reversión.
- **Dinero exacto de extremo a extremo.** Enteros en unidades menores; CLP, UF y otras monedas conservan su escala y su tasa.
- **Invariantes en dos capas.** El dominio en TypeScript y PostgreSQL validan por separado los mismos casos.
- **Reintentos seguros.** Repetir una operación no la duplica, y un conflicto nunca se oculta.

Next.js, React, TypeScript, PostgreSQL, Zod, Tailwind CSS, Vitest y Playwright.

## Uso

Requiere Node.js 24.9 y pnpm 9.

```bash
pnpm install --frozen-lockfile
pnpm check
pnpm dev
```

`pnpm dev` muestra la demostración. Para usar la aplicación con datos sintéticos guardados en PostgreSQL local (requiere Docker):

```bash
pnpm db:local
pnpm dev:local
```

Para probarla con seis meses de finanzas inventadas, usa la base aparte del escenario ([detalle](db/README.md)):

```bash
pnpm db:local --escenario
SALDO_DATABASE_URL=postgresql://saldo_api@127.0.0.1:55440/saldo_local_escenario pnpm dev:local
```

## Estado

| Capacidad | Estado |
|---|---|
| Cuentas, movimientos, apertura conocida o desconocida, categorías y revisión | Implementado; PostgreSQL local y preview privado. |
| Tarjetas, compras en cuotas sin interés, estados de cuenta y pagos; créditos CLP/UF | Implementado con los límites de la especificación. Registrar no ejecuta pagos bancarios. |
| Patrimonio, dinero libre, recurrencias, calendario, metas y reservas | Implementado. Las ausencias y estimaciones se mantienen explícitas. |
| Importación Banco de Chile, normalización, reglas, deduplicación y conciliación | Implementado y recorrido con documentos sintéticos. Los formatos bancarios reales requieren verificación privada. |
| Outlook | Adaptador existente y transporte GET acotado a carpeta, histórico paginado recuperable y delta separados. Sin autorización OAuth ni mensajes reales procesados. Gmail no forma parte de la activación v1. |
| Acceso privado y PWA | Supabase Auth, aislamiento por propietario y HTTPS en Amplify; instalable en dispositivos Apple. No ofrece datos financieros sin conexión. |
| Respaldos | Formato cifrado AES-256-GCM independiente del proveedor y restauración ensayada en PostgreSQL separado. La operación diaria externa se valida en la quinta ola. |
| Preparación personal | Onboarding vacío, MFA, exportación, invitación/confirmación/recuperación y candidato de producción aislado. Registro público implementado y cerrado por defecto; operación en validación. |

No están habilitados el uso con información personal, las fuentes reales ni la producción. Presupuestos y simulaciones avanzadas, OCR y otros canales siguen fuera del corte implementado. Los límites contables y de tarjetas están en la especificación.

El objetivo es US$0 dentro de las cuotas gratuitas verificadas; no es una garantía de disponibilidad ni de costo futuro. No se habilitan planes pagados ni gastos adicionales automáticamente. Los identificadores del entorno y la evidencia operacional son privados.

## Documentación

- [Especificación de producto](docs/saldo-product-spec.md)
- [Resumen de la Fase 0](docs/phase-0-summary.md)
- [Guía para contribuir y reglas del código](AGENTS.md)

## Licencia

[MIT](LICENSE)


## Acceso y seguridad de v1

[SECURITY.md](SECURITY.md) fija los requisitos públicos y [docs/public-registration.md](docs/public-registration.md) documenta el registro cerrado y su apertura futura autorizada. Crear o invitar usuarios manualmente desde Supabase Auth no requiere abrir el registro público. Cambiar credenciales exige MFA y una sesión reciente; recuperar correo no retira el segundo factor.

El perfil de despliegue distingue pruebas, candidato y producción autorizada. El candidato usa backend/origen separados y bloquea operaciones financieras. Las advertencias sintéticas solo se retiran en producción autorizada. El runner de copias y su plantilla están en [ops/backup](ops/backup/README.md): cifrado con pública, credencial limitada, autorización en Vault, snapshot y carpeta por propietario y monitor externo. La plantilla no equivale a una programación activa ni acredita RPO/RTO.
