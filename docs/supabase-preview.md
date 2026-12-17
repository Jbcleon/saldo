# Backend del preview privado

Decisión autorizada: Supabase Free para PostgreSQL/Data API/Auth y Amplify para hosting. El preview anterior se conserva. El dominio y los contratos no conocen el SDK. Las RPC y el propietario estable de Saldo permanecen iguales; una identidad de Supabase no sustituye automáticamente a una identidad de otro proveedor.

## Migraciones y permisos

`node scripts/db/supabase-stack.mjs <directorio-nuevo>` materializa las migraciones sin modificar las fuentes. El manifiesto registra huellas de fuente y SQL aplicado. La interfaz de identidad convierte el UUID oficial a texto mediante `private.platform_subject()`, sin redefinir `auth.uid()` ni interpretar claims por cuenta propia. Este helper sin argumentos sólo llama a `auth.uid()::text`; su propietario administrativo puede usar el esquema Auth administrado, pero el rol del ledger no recibe acceso adicional. Sólo `saldo_ledger` puede ejecutar el helper; los comandos y la resolución de propietario conservan ese rol restringido. El materializador controla los siete puntos de identidad y falla si cambia la fuente esperada.

El stack neutraliza los permisos automáticos de ejecución del esquema público antes de crear funciones. Aplicar en orden las migraciones generadas y, al final, `platform-permissions.sql`; este último conserva los permisos explícitos de `authenticated`. Verificar el catálogo efectivo, RLS y el rol `saldo_ledger` sin LOGIN, superusuario ni BYPASSRLS. `anon` y `service_role` no tienen acceso a tablas ni funciones de Saldo. Las futuras migraciones deben mantener la misma matriz, con una prueba que detecte permisos nuevos.

El perfil de prueba reproduce también que el rol migrador no puede delegar USAGE del esquema Auth. Para actualizar un destino del primer materializador, `SUPABASE_IDENTITY_UPGRADE` conserva propietarios y permisos, usa cada propietario durante el cambio y revoca antes del commit el CREATE privado temporal. Aplicar en una sola transacción y verificar permisos efectivos.

Prueba local compatible con Auth UUID: `SALDO_TEST_PROVIDER=supabase SALDO_TEST_DATABASE_URL=<PostgreSQL17-local> pnpm exec vitest run --project integration tests/integration/db/engine.test.ts tests/integration/db/permissions.test.ts --maxWorkers=1`. El perfil local simula también los permisos automáticos del proveedor; no modifica ningún servicio remoto.

## Sesión del servidor

El modo `private` exige `SALDO_SUPABASE_URL`, `SALDO_SUPABASE_PUBLISHABLE_KEY` y `SALDO_APP_ORIGIN` HTTPS exacto. Solo acepta la clave moderna publicable; nunca necesita una clave administrativa en el runtime. Estos valores de infraestructura se entregan fuera de Git.

Cliente nuevo por solicitud, verificación remota de usuario, cookies HttpOnly/Secure/SameSite=Lax, sin SDK Auth en el navegador ni tokens en localStorage. El proxy refresca las cookies antes del renderizado, entrega el refresco al navegador y establece respuestas privadas sin caché. Las acciones de acceso comprueban también el origen. La identidad financiera sigue saliendo de las políticas y RPC de la sesión, nunca de formularios.

Cerrar sesiones revoca refresh tokens. Un access token ya emitido puede durar hasta su expiración: se debe comprobar esta ventana con la configuración real antes de habilitar datos personales.

## Gates del primer despliegue

- Registro público y usuarios anónimos deshabilitados; solo cuentas sintéticas autorizadas, provistas mediante la administración de Auth y vinculadas explícitamente por el administrador de Saldo.
- Comprobar dos usuarios reales de Auth, RLS y RPC, rechazo anónimo, refresco, cierre y expiración; revisión independiente focalizada de la plataforma desplegada.
- Restaurar un respaldo cifrado en un destino vacío separado, conservar el UUID de propietario y autorizar expresamente el nuevo vínculo. La clave y el archivo se guardan por separado. La aplicación web no recibe permisos administrativos de restauración.
- Verificar límites/costos vigentes antes del hosting. No activar plan pago, PITR, SMTP, scheduler, correo ni bancos reales. Mantener el entorno de prueba separado del uso personal.
- Probar persistencia desde dispositivos, flujos financieros e importaciones sintéticas y PWA; no cachear datos financieros para uso sin conexión.

El plan Free puede pausar proyectos inactivos; no equivale a disponibilidad garantizada ni incluye una promesa de respaldos administrados. La prueba de recuperación independiente sigue siendo obligatoria. Identificadores y evidencias detalladas se guardan en `docs/private/`.
