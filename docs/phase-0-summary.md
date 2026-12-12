# Fase 0: resumen público

12 de diciembre de 2026. Resume la validación técnica y la auditoría independiente previas al desarrollo. Los informes completos no se publican.

**Veredicto:** aprobado con condiciones para comenzar el desarrollo local con datos sintéticos. No autoriza datos reales ni producción.

## Qué se comprobó

| Área | Resultado con datos sintéticos |
| --- | --- |
| Next.js en AWS Amplify Gen 3 | Compila y funciona |
| Aislamiento entre usuarios con RLS | Correcto en las pruebas ejecutadas |
| Operaciones atómicas en PostgreSQL | Un fallo revierte toda la operación; las operaciones concurrentes conservan el total |
| Restauración de filas | Correcta; la recuperación de identidades requiere diseño propio |

La prueba de concepto validó mecanismos. Su código no forma parte del producto ni de este repositorio.

## Qué cambió en el diseño

- Ledger de partida doble con comandos transaccionales y asientos inmutables.
- Identidad de dominio independiente del proveedor de autenticación.
- Idempotencia contextual con conflictos explícitos.
- Dinero exacto de extremo a extremo.
- Pruebas de permisos positivas y negativas, y validación de destinos.
- Respaldos propios, con restauración ensayada antes de usar datos reales.

Las decisiones están en la sección 5 de la [especificación](saldo-product-spec.md).
