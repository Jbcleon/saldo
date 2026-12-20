# Trabajos operacionales en hosting propio — preparado, apagado

Propuesta sustituta del runtime en GitHub Actions. Actions conserva exclusivamente CI/CD del software. No registrar GitHub App ni otorgar Actions write para sincronización financiera o copias. No se ha desplegado ninguna ruta, secreto o job con este paquete.

## Flujo propuesto

Supabase Cron→pg_net→Edge relay→POST vacío a la ruta Node fija de la propia aplicación. Dos entrypoints Edge separados compilan `backup` o `mail`; el caller no elige tarea, URL, propietario, rama, periodo ni workflow. Los destinos están definidos por rutas constantes y el origen HTTPS exacto `SALDO_JOB_ORIGIN`, revisado en configuración server-only. No se construye una URL Amplify supuesta; debe provenir del hosting real. La configuración no debe mezclar app/backend/secretos preview y personal.

El bearer Cron vive en Vault y la cola pg_net. Las credenciales para invocar BFF son distintas por tarea y nunca viajan por pg_net; solo Edge y Node las conocen. `relay.mjs` exige tres valores diferentes: `SALDO_CRON_TRIGGER_SECRET`, `SALDO_BACKUP_JOB_SECRET`, `SALDO_MAIL_JOB_SECRET` (256bits aleatorios), y rechaza query/body arbitrarios. El cuerpo real está limitado a2bytes, solo vacío o `{}`, con cancelación de stream y plazo de lectura. La llamada upstream no lleva contenido del caller.

`bff.mjs` es un módulo de composición y no importa el motor financiero ni almacena credenciales. Cada ruta exige el secreto de su tarea. Requiere puertos `claim`, `runChunk`, `fail` y `close`; no ejecuta nada sin ellos. `claim({signal,deadline})` debe usar guardia/lease SQL atómica con cuota máxima por ventana, servidor propietario fijo y rechazo de repeticiones/concurrencia. La guardia no se sustituye con memoria de proceso. `runChunk` usa el worker/snapshot ya existentes con sus credenciales mínimas; el caller no aporta ninguna identidad. El mail usa checkpoint transaccional y la lease vigente, no una sesión Auth falsa.

`routes.ts.template` y `edge.ts.template` explican la conexión pendiente. No son endpoints activos ni una integración ya completada. El coordinador debe conectar los puertos de worker/backup y excluir únicamente esas rutas del redirect a login: el handler mantiene su autenticación dedicada; no retirar MFA de rutas de usuario. Mantener `SALDO_HOSTED_JOBS_ENABLED` ausente por defecto en ambos extremos.

## Plazo global y efectos

La skill oficial AWS Gen3 `troubleshooting-runtime.md` especifica funciones60s y middleware10s. A60s el cliente puede recibir502 mientras el código sigue ejecutando y escribiendo. No lanzar trabajo detached, timers de fondo ni responder202antes de completar el turno. El relay espera hasta50s; Node trabaja como máximo40s cooperativos, dejando margen a cold-start/composición/cleanup. Mail puede usar30s como definió el coordinador. No elevar timeout ni confundir la cuota de Lambda del usuario con este hosting.

`deadlineFetch` combina la señal global y cualquier señal por petición con AbortSignal.any, calcula el tiempo RESTANTE y rechaza antes y después de cada fetch. El trabajo debe llamar `requireTime` antes de snapshot, cifrado, upload, retención, commit y otros efectos. Pasar el mismo deadline a todos los clientes y backoffs; `statement_timeout`/`lock_timeout` de PostgreSQL deben caber en lo restante. No basta reiniciar20s en cada request o usar Promise.race con una escritura que siga corriendo.

El helper HTTP no puede cancelar por sí solo cómputo síncrono o un driver que ignore AbortSignal. La composición todavía debe demostrar que snapshot/cifrado/subidas caben y que todos los adaptadores cooperan. Si una copia completa supera la ventana, NO fragmentar/restaurar inventando formato ni responder antes: diseñar etapas durables compatibles y ensayarlas, o mantener el gate cerrado. No se declara este problema resuelto por las pruebas unitarias.

El monitor de copias recibe éxito solo después de guardar y releer/verificar la copia, no por éxito del relay. El worker registra estado/checkpoint sin datos sensibles. Timeout, pérdida de autorización o pausa deben producir alerta por falta de copias/sync, sin reintentos ilimitados. Una respuesta HTTP no prueba restauración ni RPO/RTO.

## Cuotas y sostenibilidad gratuita

Fuente oficial Gen3: https://docs.aws.amazon.com/amplify/latest/userguide/pricing.html y skill oficial local. Basic: US$0,5vCPU-h y400GB-h mensuales compartidos globalmente con builds y todas las apps,1M requests y100GB transferencia. Al agotar allowances Basic pausa el recurso, no habilita pago automáticamente. Recursos AWS externos y logs CloudWatch pueden facturar aparte; no crearlos ni habilitar más logs. Verificar Basic efectivo y cero sobreconsumo antes de activar. No inferir presupuesto desde créditos promocionales o el estado PAID global de la cuenta existente.

No calcular CPU usado como duración HTTP. La skill `metrics.md` distingue ComputeCpuTime de ComputeDuration: este último suma instancias vivas incluso ociosas. Medir también memoria/tiempo de vida tras llamadas periódicas y consumo compartido con navegación/builds. Llamadas frecuentes podrían mantener instancias calientes y consumir cuota aunque el job use poca CPU.

Como ensayo inicial, backup3veces/día; mail como máximo1vez/hora, con chunk acotado y guardia de ritmo del servidor. Son candidatos de medición, no programación aplicada ni garantía de caber. Incluso el presupuesto máximo de30s por hora podría superar5CPU-h/mes si utilizara un vCPU completo siempre; ajustar frecuencia/trabajo desde métricas y rechazar activación si no hay margen para uso interactivo y builds. Historia extensa se recupera por turnos/checkpoints; no lanzar bucles ilimitados dentro de una solicitud. El escalado de frecuencia requiere evidencia de cuota, nunca cambiar a Pro para compensar.

Cron/Edge Free tiene cuotas y puede detenerse al pausar el proyecto. Supabase y hosting gratuitos no son SLA de disponibilidad. La supervisión independiente debe detectar esas pausas; este diseño elimina el problema específico de inactividad de schedule GitHub, no acredita automáticamente continuidad ni RPO24h/RTO4h.

## Retiro de la propuesta anterior

El coordinador retirará `.github/workflows/backup.yml` como runtime y el paquete GitHub App/dispatcher nunca activado. También retirará del gate SQL las rutas `ops/backup-trigger/claim-plan.sql` y `schedule-plan.sql` únicamente si confirma que nunca se aplicaron; no emitir DROP ni borrar datos remotos. Los nuevos planes jobs SQL que sí se incorporen deben quedar bloqueados por el gate de migraciones. No reutilizar el secreto de trigger como secreto BFF. Ningún permiso App instalado por este paquete requiere revocación porque no se creó ninguno.

Referencias oficiales: [AWS Gen3 pricing](https://docs.aws.amazon.com/amplify/latest/userguide/pricing.html), [Supabase: programación Edge y exposición de cola pg_net](https://supabase.com/docs/guides/functions/schedule-functions), [GitHub términos adicionales](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features). Sin cambios de términos aceptados por el agente.

## Apertura lazy y contrato de I/O cooperativo

`handleJob` recibe `jobFactory`, no un job ya abierto. Solo la llama tras comprobar gate, bearer, query y cuerpo. La factoría recibe `{signal, deadline, send}`; apertura de conexión, preparación y claim comparten ese mismo presupuesto global. Si la apertura lo agota, no se intenta claim ni trabajo. El template no contiene `await openBounded...` fuera del handler.

La composición real debe configurar `connectionTimeoutMillis`, `statement_timeout`, `lock_timeout` y límites de las llamadas nativas con el tiempo restante; usar `context.send` para HTTP. Si un driver o librería no observa cancelación, el puerto debe implementar su mecanismo real de cancelación o probar un límite inferior propio. Recibir una señal no demuestra que el I/O se detenga.

`fail(claim, cleanupContext)` dispone de2segundos adicionales y un fetch acotado. Debe limitar también conexión/SQL, registrar solo estado operacional mediante comparación del lease/claim, y no liberar una lease cuyo efecto sea incierto. No escribir movimientos financieros en cleanup. Si no puede completar de forma segura, conservar el estado durable y dejar vencer la lease. El handler espera el puerto; no hace Promise.race ni libera una promesa que pueda seguir escribiendo tras responder. Una implementación no cooperativa no está aprobada para integrarse aunque las pruebas de composición pasen.

## Cierre garantizado por finally

La factoría solo construye un objeto lazy con los cuatro puertos y devuelve el propietario de recursos antes de cualquier apertura. La conexión se abre dentro de claim, cuando el handler ya dispone de close. Si la factoría adquiriera recursos y lanzara una excepción antes de devolver el objeto, el handler no podría recuperarlos: esa implementación está prohibida.

`close` se invoca desde finally también cuando claim devuelve null, falla o el deadline vence tras recibir el objeto. No libera leases, no confirma movimientos y no registra éxito. El cierre fallido devuelve estado genérico failed incluso si el chunk había terminado; no intenta revertir ni ejecutar fail sobre un trabajo ya completado. Cada fase de cleanup dispone de hasta1segundo dentro de2segundos globales: fail no consume deliberadamente todo el plazo destinado a close. close recibe señal y deadline y debe cerrar/destruir conexiones incluso si la señal ya estuviera abortada. Su implementación debe garantizar la terminación real del driver, sin consultas en background, evitando Promise.race que abandone I/O. Sigue pendiente demostrarlo con el adaptador nativo concreto; estas pruebas acreditan la composición.

## Plan Cron con consulta previa de trabajo pendiente

`schedule-plan.sql` prepara Cronbackup `17 1,9,17 * * *` y mail `* * * * *`, pero no hace HTTP por el mero tick. El SQL requiere aprobación por sesión antes de cualquier cambio y no instala extensiones ni secretos. Backup exige configuración existente, clock habilitado y franja no procesada. Mail exige configuración habilitada, next_due alcanzado, lease libre o vencida, authorization del mismo propietario y ausencia de pending OAuth. Una lease con identificador pero sin vencimiento falla cerrada. La autorización Auth/MFA/baneo/grant se vuelve a comprobar en el worker Node; el filtro Cron no la reemplaza.

El coordinador conserva la política de `release`: next_due30minutos para delta completo,1minuto para histórico/resultado parcial. El tick de1minuto consulta trabajo y SOLO invoca Edge cuando corresponde; no es un keepalive ni una medida para eludir la pausa gratuita. En reposo no genera HTTP. Un backlog continuo podría generar hasta1440llamadas/día (43200/mes), que deben contarse junto al resto de la cuota Edge y del hosting. El presupuesto de ejecución máximo no es gastoCPUreal; incluso estando por debajo de cuota Edge, un histórico prolongado podría agotar CPU/memoria compartida del hosting. Medir antes de habilitar y aplicar pausas/backoff/cupo de trabajo si falta margen; nunca habilitar sobreconsumo para sostenerlo.

El plan solo revoca SELECT de tabla y headers a PUBLIC/anon/authenticated/service_role conocidos. Inspecciona permisos efectivos heredados de todos los roles LOGIN/NOLOGIN no administrativos; si un rol desconocido puede leer la cola se aborta la transacción sin tocarlo ni programar jobs. Se excluyen únicamente superusuarios, administrador actual y roles administrativos conocidos postgres/supabase_admin/pg_read_all_data; las aplicaciones que hereden pg_read_all_data siguen siendo detectadas individualmente. Cada HTTP vuelve a inspeccionar los grants para detenerse ante drift antes de leer Vault o poner un bearer en la cola. El administrador debe confirmar que ningún rol de aplicación pueda asumir un rol administrativo excluido; no se aprueba un privilegio de plataforma por su nombre.

Vault requiere solo `saldo_hosted_edge_origin` (HTTPS exacto del proyecto personal, sin paths/query) y `saldo_hosted_cron_secret`, limitado al relay. BFFbackup/mail, OAuth, privatekeys y DBpwd nunca se guardan en este plan, cron.job ni la cola. Los cuerpos HTTP son `{}` y endpoints Edge distintos fijos. Los stubs locales no hacen ninguna red real ni prueban Edge, permisos pg_net de producción o RPO.

Supabase Free puede pausar el proyecto: Cron deja de operar y la alerta independiente debe detectar la ausencia de backup/sync. No se promete SLA, no se envían pings artificiales para aparentar actividad y no se programa una llamada con el propósito de impedir esa pausa. Si la continuidad gratuita no alcanza para el requisito operacional, mantener el gate cerrado y presentar ese límite antes de usar datos reales.
