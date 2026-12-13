# Base de datos

`migrations/` contiene todo el esquema, en orden. Una migración aplicada a un entorno compartido no se edita: se corrige con otra. Todavía no se ha aplicado ninguna. `local/platform.sql` imita los roles y `auth.uid()` que entrega Amplify y solo se usa en pruebas.

| Migración | Contenido |
|---|---|
| `identity` | Roles, unidades, propietarios y vínculos con Auth |
| `ledger` | Tablas, restricciones, publicaciones oficiales y RLS |
| `engine` | Reconstrucción del asiento desde la intención, espejo de `src/domain` |
| `commands` | Escritura: registrar, abrir, revertir, clasificar y enviar a revisión |
| `queries` | Lectura: cuentas, asientos, movimientos y saldos para el dominio |
| `verification` | `private.verify_ledger()`, recálculo de toda la historia |

## Cómo se registra una operación

1. El cliente lee los saldos con `operation_basis`, construye el asiento con el motor y lo envía con su intención.
2. La RPC bloquea al propietario, comprueba que los saldos leídos sigan vigentes y reconstruye el asiento desde la intención. Si no es idéntico al recibido, lo rechaza: las partidas del cliente nunca se toman como ciertas.
3. La huella de idempotencia cubre la intención, las fechas y la descripción. Un reintento devuelve el mismo resultado aunque los saldos hayan cambiado.

`recorded_entry` responde si una clave ya se registró. `enqueue_review` guarda, sin asiento, la operación que el motor no puede resolver. `tests/integration/db/engine.test.ts` compara ambos motores en secuencias aleatorias; `SALDO_ENGINE_RUNS` cambia cuántas.

## Publicaciones oficiales

Solo el administrador las carga. Una corrección revoca la anterior y agrega otra; los asientos que ya la usaron no cambian:

```sql
update public.official_quotes set revoked_at = clock_timestamp()
where provider = 'sii_uf' and base = 'CLF' and published_for = '<fecha>' and revoked_at is null;
insert into public.official_quotes (provider, base, quote, rate, published_for, reference)
values ('sii_uf', 'CLF', 'CLP', <valor>, '<fecha>', '<publicación>');
```

La UF exige el valor del día. El dólar observado (USD/CLP) del viernes vale sábado y domingo como cotización de referencia; las demás monedas exigen el valor del día. Sin una publicación aplicable, el valor de un saldo es desconocido.

## Límites de acceso

| Rol | Puede |
|---|---|
| `anon`, `service_role` | Nada |
| `authenticated` | Leer lo propio, leer las publicaciones oficiales, ejecutar las diez RPC y crear, renombrar o archivar sus categorías |
| `saldo_ledger` | Leer y agregar filas del propietario de la sesión. No inicia sesión, no modifica y no borra |
| Administrador | Aplicar migraciones, cargar publicaciones oficiales, crear propietarios, volver a vincularlos, respaldar y restaurar |

Las RPC de `public` son `security invoker`. Los cinco comandos llaman a una función de `private` que corre como `saldo_ledger`. La matriz completa está en `tests/integration/db/permissions.test.ts` y falla ante cualquier permiso no declarado.

## Pruebas

```bash
docker run --rm -d --name saldo-test -p 127.0.0.1:55432:5432 -e POSTGRES_USER=saldo_test -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17.12-alpine
SALDO_TEST_DATABASE_URL=postgresql://saldo_test@127.0.0.1:55432/saldo_test pnpm test:integration
```

Cada archivo crea su propia base `saldo_test_*` y la borra al terminar. Solo se aceptan destinos locales.

## Propietarios

El registro público no existe. El administrador crea al propietario con el identificador que entrega Auth:

```sql
select private.provision_owner('<sub de Auth>', 'CLP', 'Alta inicial');
```

## Recuperación

Ejecuta `select private.verify_ledger()` después de cada respaldo: si algún asiento no se puede recalcular, hay que saberlo antes de necesitar la copia.

Ensayada en `tests/integration/db/recovery.test.ts` con pérdida de la base y de Auth.

1. Crear una base vacía y aplicar las mismas migraciones.
2. Ejecutar `restoreData` de `src/infrastructure/db/backup.ts`. Verifica el respaldo, restaura en una transacción, compara cada tabla con el original y recalcula toda la historia contable. Si algo falla, no queda nada escrito. Con 4.000 asientos el recálculo tarda cerca de 12 segundos y crece más que proporcionalmente.
3. Crear los usuarios en Auth. Todavía no tienen acceso.
4. Confirmar por un medio independiente a quién pertenece cada identidad nueva y autorizarla:

   ```sql
   select private.relink_owner('<owner_id>', '<sub nuevo>', 'Recuperación del <fecha>');
   ```

   El vínculo anterior se revoca en la misma transacción y queda en la auditoría.
5. Comprobar con una sesión real que cada persona ve sus cuentas y nadie más.

`exportData` entrega los datos **sin cifrar**. Las huellas detectan daños accidentales y el recálculo, cifras incoherentes; ninguno prueba quién hizo el archivo. Falta el cifrado autenticado, con la clave fuera del respaldo, la programación diaria y el almacenamiento, que son requisitos previos a usar datos reales.
