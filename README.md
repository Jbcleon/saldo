# saldo.

Saldo es una app de finanzas personales para Chile. Sirve para registrar cuentas, movimientos y deudas, planificar pagos y ver cuánto dinero queda disponible.

## Cómo levantarlo

Requiere Node.js 24 (desde 24.9) y pnpm 9.12.2.

```bash
pnpm install --frozen-lockfile
pnpm dev
```

Abre [http://localhost:3000](http://localhost:3000) para ver la demostración de solo lectura.

Para guardar cambios en PostgreSQL local con datos de ejemplo, detén la demostración y ejecuta estos comandos con Docker abierto.

```bash
pnpm db:local
pnpm dev:local
```

## Licencia

[MIT](LICENSE)
