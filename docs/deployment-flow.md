# Entrega continua de Saldo

Producción solo recibe commits integrados en `main`, después de aprobar CI y Security para ese SHA. Las ramas y PR pueden probarse en preview, con bases, identidades, credenciales y variables distintas. No existe promoción de un artefacto configurado para preview a producción.

La definición de entrega está preparada en `.github/workflows/production.yml`, con referencia en `ops/deployment/workflow.yml`, y deshabilitada por defecto. Solo tendrá efecto después de integrar la definición en main y habilitar explícitamente su gate tras autorización. La variable `SALDO_PRODUCTION_DELIVERY` debe permanecer ausente hasta cerrar preparación operacional y obtener autorización explícita de activación. No habilitar despliegue nativo de Git además de Actions: produciría publicaciones redundantes y consumo de builds.

## Flujo de publicación preparado

El diagrama describe la automatización preparada. La entrega productiva permanece deshabilitada hasta completar los requisitos operacionales y autorizar su activación.

```mermaid
flowchart TD
    PR["PR con checks obligatorios"] --> MAIN["Integración en main protegida"]
    MAIN --> CI["CI y Security del mismo SHA"]
    CI --> GATE{"¿Ambos aprobaron y la entrega está autorizada?"}
    GATE -- No --> STOP["Sin deployment"]
    GATE -- Sí --> TRUST["Gate: mismo repositorio, push a main vigente, reglas sin bypass"]
    TRUST --> CHECK{"¿Contexto y configuración válidos?"}
    CHECK -- No --> STOP
    CHECK -- Sí --> LOCK["Concurrencia única y sesión AWS por OIDC"]
    LOCK --> SAME{"¿SHA ya servido?"}
    SAME -- Sí --> SKIP["Finalizar sin repetir build"]
    SAME -- No --> SQL{"¿Cambian las migraciones?"}
    SQL -- Sí --> REVIEW["Bloquear y completar procedimiento de migración separado"]
    SQL -- No --> HEAD{"¿main conserva el SHA aprobado?"}
    HEAD -- No --> STOP
    HEAD -- Sí --> HOST["Amplify Gen 3: app personal, hosting-only"]
    HOST --> POST{"¿SHA servido y acceso responden correctamente?"}
    POST -- Sí --> DONE["Deployment verificado y trazable al commit"]
    POST -- No --> ROLLBACK{"¿Rollback autorizado y nuevo deployment aún activo?"}
    ROLLBACK -- Sí --> RESTORE["Promover el deployment anterior conocido"]
    ROLLBACK -- No --> OPS["Intervención operativa"]
    RESTORE --> RED["Ejecución fallida; sin reintento automático"]
    OPS --> RED
    PREVIEW["Ramas y PR: preview separado"] -. "Sin promoción a producción" .-> STOP
```

El rollback cambia el hosting; no revierte SQL. Producción utiliza su propia base, identidades, credenciales y variables, separadas del preview.

## Protecciones permanentes

- `main` requiere PR, revisiones y checks obligatorios de CI y Security. Prohibir pushes directos, force-push, borrado y bypass incluso administrativo. Las comprobaciones de un workflow no sustituyen las reglas del servidor GitHub.
- Validar reglas y checks efectivos antes de activar; el gate exige además reglas efectivas de main y sus rulesets activos sin bypass. El token de lectura no puede ver los actores con bypass. Un administrador comprueba que la lista esté vacía y registra en `SALDO_PRODUCTION_RULESETS` un JSON de ID a `updated_at` por cada ruleset efectivo. El gate rechaza una revisión diferente y exige que el SHA corresponda exactamente al merge de una PR a main. Configurar el entorno GitHub `production` exclusivamente para `main`; las aprobaciones operativas iniciales no se sustituyen con una variable.
- El consumidor `workflow_run` solo acepta `push` del mismo repositorio y `main`. Se dispara al completar CI y espera hasta tres minutos si Security sigue pendiente. Consulta ambos workflows por ruta y SHA, exige sus ejecuciones más recientes exitosas y descarta commits superados. No descarga artefactos de PR ni usa `pull_request_target`.
- Concurrencia única sin cancelar una publicación en curso; el SHA público del deployment evita otra publicación si se vuelve a ejecutar CI. Acciones fijadas por commit y tokens con privilegios mínimos. La lista permitida del repositorio debe incluir el SHA exacto de la acción de credenciales de AWS.
- AWS usa OIDC con confianza exacta al repositorio y entorno `production`; política limitada a la app personal. Sin claves AWS persistentes. El rol de preview no puede desplegar producción. La creación de IAM y la activación requieren autorización independiente.

## Preparación y activación

1. Mantener los checks CI/Security actuales; comprobar protección de `main` y exclusión de bypass. Añadir requisitos permanentes a AGENTS.md y especificación por el coordinador.
2. Validar Basic gratuito efectivo, cuotas compartidas y ausencia de sobreconsumo; runners estándar sin artefactos financieros. No depender de créditos promocionales ni habilitar servicios adicionales.
3. Provisionar un runner con AWS CLI2.43.7. `install-cli.sh` descarga la distribución Linux x86_64 oficial con SHA-256 fijado, la instala sin sudo antes de obtener credenciales y verifica versión y disponibilidad de Gen3. El checksum se midió desde el archivo oficial y se comprobó que contiene Gen3; el instalador y su comprobación Gen3 aprobaron en el runner Linux de CI. Esto no activa el despliegue de producción.
4. Usar `amplify.jsonc` para compilar el hosting con el adaptador fijado en el lockfile. El despliegue selecciona la app por nombre con `--app`. Configurar las variables personales únicamente en el entorno correspondiente. El nombre de la app y región se guardan en variables operativas privadas. Comprobar que no exista un backend AWS inesperado y que Supabase personal difiera del preview.
5. Cerrar SMTP, MFA, recuperación, eliminación, respaldos y RPO/RTO. La primera publicación controlada debe incluir `public/deployment.json` con el SHA y servirlo sin datos privados. El script rechaza un bootstrap sin versión anterior: preparar y ensayar este paso antes de habilitar automatización.
6. Obtener autorización final. Establecer `SALDO_PRODUCTION_DELIVERY=approved`, rol/región/app personal y nombre separado del preview. Autorizar por separado `SALDO_PRODUCTION_ROLLBACK=approved` si se desea recuperación automática al deployment anterior conocido. No se ha ejecutado esta activación.
7. Integrar la PR por las reglas de `main`: Actions realizará la publicación sin entrar manualmente en AWS. El script verifica SHA servido con cache-buster y respuesta de acceso. Ampliar los checks privados con un usuario sintético aislado; nunca registrar datos financieros o tokens en Actions.

## Migraciones y recuperación

Las migraciones PostgreSQL pertenecen a `db/migrations`, ordenadas e inmutables después de aplicarse. El deploy hosting-only nunca aplica SQL ni recibe credenciales administrativas de base. El script bloquea cualquier diferencia de migraciones entre el SHA servido y el nuevo; incluyendo los planes administrativos versionados de plataforma, custodia OAuth y respaldos; requiere un procedimiento administrativo separado, con checksums, ensayo en destino vacío, revisión de RLS/privilegios, respaldo restaurable y compatibilidad hacia atrás. La política conservadora también bloquea cambios aditivos hasta completar ese procedimiento; no pretende clasificar SQL con expresiones regulares.

Los cambios destructivos requieren aprobación específica y una ventana operacional, sin deshabilitar la inmutabilidad del ledger. Usar expand/contract; no eliminar columnas todavía usadas por el deployment anterior. Cuando el único cambio administrativo agrega archivos SQL versionados, después de aplicar y verificar la migración en producción, registrar `SALDO_PRODUCTION_SCHEMA_APPROVAL` en el entorno protegido `production`. Su valor reúne el SHA servido, el SHA aprobado en `main` y el SHA-256 del diff binario de `db/migrations`, separados por dos puntos. El workflow comprueba esos tres valores y que todos los SQL sean adiciones. Retirar la variable al verificar la publicación. Modificaciones a migraciones aplicadas u otros planes administrativos siguen requiriendo un bootstrap separado.

Ante un fallo posterior, el script puede promover exactamente el deployment anterior si el nuevo continúa activo y el rollback fue autorizado. Nunca revierte SQL. Una rotación de secretos puede invalidar un rollback antiguo: en ese caso recuperar mediante un nuevo commit. El fallo conserva el estado rojo y no reintenta un nuevo build automáticamente. No activar recuperación automática hasta ensayarla en preview separado.

Referencias: [GitHub: uso seguro de Actions](https://docs.github.com/en/actions/reference/security/secure-use), [AWS Amplify](https://aws.amazon.com/amplify/). Las interfaces Gen3 se contrastaron con la skill oficial instalada y sus referencias de CI/CD, JSON y rollback; no mezclar comandos Gen2.

La supervisión de gratuidad usa la consola de consumo y facturación. La API de Cost Explorer cobra por solicitud y no forma parte de los workflows ni de los monitores de Saldo. No activar granularidad horaria, análisis de pago ni llamadas periódicas a esa API. El historial de CloudTrail puede consultarse sin crear trails ni almacenes adicionales. Referencias: [precios de Cost Explorer](https://aws.amazon.com/aws-cost-management/aws-cost-explorer/pricing/) y [historial gratuito de CloudTrail](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/how-cloudtrail-works.html).


### Acceso candidato antes de activar finanzas

El candidato permanece cerrado por defecto. Para preparar el acceso se aplica administrativamente `CANDIDATE_SETUP_ACCESS` después de `CANDIDATE_ACCESS`, solo sobre la base vacía, y se configura `SALDO_PERSONAL_SETUP=approved` en el candidato independiente. Esto permite exclusivamente estado/alta de espacio vacío y preparación de MFA; las RPC financieras siguen revocadas y el proxy mantiene cerradas las vistas financieras. No abre el registro público ni la ingesta de Outlook. Después de crear el espacio se fija su propietario en la configuración privada de respaldos; nunca se acepta ese identificador desde el navegador o un correo. Eliminar el flag de preparación al pasar al perfil de producción autorizado. La aprobación de acceso no sustituye la revisión operacional ni la autorización de datos personales.
