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
| `lifecycle` | Apertura declarada después de crear la cuenta y cierre |
| `reviews_and_categories` | Confirmar o descartar revisiones, su lectura, y categorías |
| `reads` | Detalle de cuenta y asiento, cotizaciones de una fecha y base del resumen |
| `verification` (segunda) | Reemplaza la anterior: agrega aperturas posteriores y cierres |
| `cards` | Condiciones, estados de cuenta y cuotas de tarjetas. No escribe asientos |
| `cards_verification` | Agrega las tarjetas |
| `card_amounts`, `trend` | Lectura de importes de tarjetas y resultados por mes |
| `loan_payments` | Cuotas con interés, comisiones y seguros aparte del capital, y la cuenta nominal `insurance` |
| `closing_payments` | Si el estado de cuenta ya incluía un pago hecho el día del cierre. Deja `verify_ledger` como lista de comprobaciones: un módulo nuevo agrega la suya ahí y amplía `command_has_result` |
| `recurrences` | Recurrencias, sus fechas previstas y qué pasó con cada una |
| `goals` | Metas, su estado y lo apartado para ellas en cada cuenta |
| `loan_schedules` | Calendarios de créditos y los pagos de cada cuota |
| `planning` | Horizonte, `planning_basis` y la comprobación de todo lo anterior |
| `imports` | Documentos y avisos recibidos, sus registros, qué se decidió sobre cada uno y las cuentas de la fuente |
| `rules_and_sync` | Reglas de categoría y turnos de sincronización |
| `import_reads` | `import_basis`, `get_import_record`, y el origen y la evidencia de cada movimiento |
| `import_verification` | Agrega las importaciones |

## Cómo se registra una operación

1. El cliente lee los saldos con `operation_basis`, construye el asiento con el motor y lo envía con su intención.
2. La RPC bloquea al propietario, comprueba que los saldos leídos sigan vigentes y reconstruye el asiento desde la intención. Si no es idéntico al recibido, lo rechaza: las partidas del cliente nunca se toman como ciertas.
3. La huella de idempotencia cubre la intención, las fechas y la descripción. Un reintento devuelve el mismo resultado aunque los saldos hayan cambiado.

Una cuenta creada sin conocer su saldo se completa con `record_opening`. Un saldo inicial cero no genera asiento: queda en `opening_declarations`, con el número del asiento desde el que vale, y no se puede revertir. `close_account` exige saldo conocido y cero, y es definitivo. `resolve_review` confirma con las mismas reglas de `post_journal_entry` o descarta sin tocar el ledger.

## Planificación

Ningún comando de planificación escribe asientos. Cada cambio agrega una versión y rige la última, así que un respaldo conserva el historial. Al guardar se reconstruye la solicitud desde las tablas y debe ser idéntica a la recibida; `verify_planning` repite esa misma reconstrucción.

Las ocurrencias no se guardan: `private.occurrence_dates` las calcula igual que `src/domain/planning`, y `planning.test.ts` compara ambas con condiciones aleatorias. Una ocurrencia o una cuota vuelve a quedar pendiente si se revierte el asiento que la pagó, sin otro comando. `planning_basis` entrega todo en una sola instantánea.

`recorded_entry` responde si una clave ya se registró. `enqueue_review` guarda, sin asiento, la operación que el motor no puede resolver. `tests/integration/db/engine.test.ts` compara ambos motores en secuencias aleatorias; `SALDO_ENGINE_RUNS` cambia cuántas.

## Importaciones

Recibir nunca escribe asientos. La situación de un registro no se guarda: `private.record_states` la deduce de sus decisiones y de lo que nació de él, que usa la clave `importado:<registro>`. Si ese asiento se revierte, el registro vuelve a quedar pendiente con un intento nuevo, y la clave anterior deja de valer.

`private.open_command` comprueba esa clave antes de buscar una repetición: el registro debe ser de esa conexión, seguir pendiente o confirmado, estar en ese intento y tocar la cuenta de la operación. Como los comandos de un propietario van en serie, confirmar y vincular a la vez deja un solo hecho.

Un turno de sincronización vence a los 5 minutos. Solo uno completo avanza el punto de lectura.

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
| `authenticated` | Leer lo propio, leer las publicaciones oficiales y ejecutar las RPC. Ninguna escritura directa |
| `saldo_ledger` | Leer y agregar filas del propietario de la sesión, poner la fecha de cierre de una cuenta y renombrar o archivar categorías. No inicia sesión, no modifica nada más y no borra |
| Administrador | Aplicar migraciones, cargar publicaciones oficiales, crear propietarios, volver a vincularlos, respaldar y restaurar |

Las RPC de `public` son `security invoker`. Los comandos llaman a una función de `private` que corre como `saldo_ledger`. La matriz completa está en `tests/integration/db/permissions.test.ts` y falla ante cualquier permiso no declarado.

## Base local

`pnpm db:local` crea el contenedor `saldo-local`, aplica lo pendiente y carga datos sintéticos: publicaciones de UF y dólar, categorías y cuentas. Se puede repetir sin duplicar ni deshacer cambios. Para usar una base aparte en otro worktree, la misma variable sirve para el script y para la aplicación:

```bash
SALDO_DATABASE_URL=postgresql://saldo_api@127.0.0.1:55441/saldo_local pnpm db:local
```

`pnpm db:local --escenario` prepara otra base, `saldo_local_escenario`, con seis meses de finanzas inventadas alrededor de hoy: sueldo, cuentas, suscripciones, una tarjeta con cuotas, un crédito con capital, interés y seguro, metas con reservas y pagos próximos, vencidos y sin vincular. Nunca comparte base con `saldo_local`. Si se interrumpe, repetirlo lo completa; terminado, no lo vuelve a tocar. Para verlo:

```bash
SALDO_DATABASE_URL=postgresql://saldo_api@127.0.0.1:55440/saldo_local_escenario pnpm dev:local
```

`--reset` borra y rehace solo la base elegida. Los movimientos entran por los casos de uso de la aplicación (`scripts/db/scenario.ts`), así que cumplen las mismas reglas que los que registra una persona.

La aplicación se conecta con `src/infrastructure/local/session.ts`: entra como `saldo_api`, sin privilegios, y cada llamada es una transacción con el rol `authenticated` y la identidad sintética.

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

La herramienta local usa AES-256-GCM y una clave aleatoria de 32 bytes. Autentica el archivo antes de escribir y conserva la restauración transaccional aprobada. El texto plano solo existe en memoria.

### Respaldo cifrado local

Solo destinos en este equipo, con las mismas migraciones. No usa AWS ni acepta una URL remota.

1. Genera una clave una vez: pnpm backup:local key .secrets/backup.key
2. Crea la carpeta backups y exporta desde la base sintética.
3. Prepara otro destino sin datos; el ejemplo conserva la base original.
4. Restaura en ese destino.

```bash
pnpm backup:local key .secrets/backup.key
mkdir -p backups
SALDO_BACKUP_DATABASE_URL=postgresql://saldo_admin@127.0.0.1:55440/saldo_local pnpm backup:local export backups/local.backup
SALDO_DATABASE_URL=postgresql://saldo_api@127.0.0.1:55442/saldo_local_recuperacion pnpm db:local --sin-datos
SALDO_BACKUP_DATABASE_URL=postgresql://saldo_admin@127.0.0.1:55442/saldo_local_recuperacion pnpm backup:local restore backups/local.backup
```

La clave predeterminada es .secrets/backup.key; SALDO_BACKUP_KEY_FILE permite elegir otro archivo propio de 32 bytes con permisos 0600. Los comandos no reemplazan claves ni respaldos. Perder la clave impide recuperar el contenido: conserva una copia segura separada del respaldo. Revisa los vínculos de identidad antes de abrir una base recuperada.

La suite completa de recuperación pasa por cifrado y descifrado antes de restaurar. Siguen pendientes el almacenamiento independiente, la programación diaria y el ensayo en nube; no se declaran cumplidos el RPO de 24 horas ni el RTO de 4 horas.

## Pendiente antes de usar datos reales

| Qué falta | Estado |
|---|---|
| Sesión real de Auth | Aquí la identidad es sintética. Falta comprobar en un entorno autorizado que la Data API entrega el mismo rol y los mismos datos del JWT, con la matriz de permisos y el aislamiento |
| Respaldo cifrado | Herramienta local y recuperación cifrada ensayadas. Falta programación, custodia operacional y prueba en nube |
| Restauración | Ensayada en local. Falta ensayarla en la nube y medir si cumple el RTO de 4 horas |

El preview con datos sintéticos está autorizado. Los gates remotos se validan antes de desplegar; datos reales requieren autorización posterior.
