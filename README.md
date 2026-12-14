# saldo.

**Tu dinero, en perspectiva.** Finanzas personales para Chile: cuánto hay, cuánto está comprometido y cuánto queda libre.

> En desarrollo. La interfaz ya trabaja con el motor financiero y PostgreSQL en local; sin base configurada muestra una demostración de solo lectura. No está desplegado ni listo para datos reales: todos los datos son sintéticos.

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

Funciona en local: cuentas y movimientos con categorías y revisión, tarjetas con cuotas y estados de cuenta, créditos en CLP y UF, dinero libre por horizonte, recurrencias, metas y reservas.

Pendiente: importación y conexiones bancarias (hoy se registra a mano), presupuestos y simulaciones, intereses y prepagos de tarjeta, autenticación, respaldos en la nube, despliegue y la revisión independiente exigida antes de usar datos reales.

## Documentación

- [Especificación de producto](docs/saldo-product-spec.md)
- [Resumen de la Fase 0](docs/phase-0-summary.md)
- [Guía para contribuir y reglas del código](AGENTS.md)

## Licencia

[MIT](LICENSE)
