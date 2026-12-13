# saldo.

**Tu dinero, en perspectiva.** Finanzas personales para Chile: cuánto hay, cuánto está comprometido y cuánto queda libre.

> En desarrollo. Ya existen el motor financiero, la persistencia en PostgreSQL y una interfaz de demostración de solo lectura, todavía sin conectar entre sí. No es un producto utilizable, y todos los datos son sintéticos.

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

## Documentación

- [Especificación de producto](docs/saldo-product-spec.md)
- [Resumen de la Fase 0](docs/phase-0-summary.md)
- [Guía para contribuir y reglas del código](AGENTS.md)

## Licencia

[MIT](LICENSE)
