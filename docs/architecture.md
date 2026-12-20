# Arquitectura de Saldo

Saldo conserva un monolito modular: Next.js compone los casos de uso; PostgreSQL mantiene aislamiento, historial e invariantes. El dominio no depende de Microsoft, Supabase ni AWS. Esta descripción distingue código implementado de operación habilitada: registrar una aplicación OAuth o aprobar CI no activa una fuente personal.

## Aplicación y contabilidad

```mermaid
flowchart TB
  Person["Persona · sesión verificada y MFA"] --> Web["Next.js · vistas y acciones de servidor"]
  Web --> Cases["Casos de uso y puertos"]
  Cases --> Domain["Dominio financiero · bigint y Money"]
  Cases --> Writer["LedgerWriter"]
  Writer --> RPC["Comandos transaccionales PostgreSQL"]
  RPC --> Isolation["Identidad de sesión · RLS · idempotencia"]
  Isolation --> Ledger["Ledger inmutable"]
  Web --> Queries["Consultas con cobertura y datos desconocidos"]
  Queries --> Isolation
```

Una compra con crédito aumenta la deuda; su pago reduce efectivo y deuda sin repetir el gasto. Las transferencias propias conservan su tratamiento aprobado. Importadores y proveedores no escriben asientos directamente. Los saldos ausentes siguen siendo desconocidos; las notificaciones no constituyen un saldo oficial.

## Ingesta y revisión

```mermaid
flowchart TB
  Files["Cartola manual · PDF / Excel / CSV / OFX"] --> Readers["Lectores aislados · tamaño, tiempo y memoria limitados"]
  Mail["Outlook · Microsoft Graph GET"] --> Selection["Carpeta elegida · periodo · metadatos primero"]
  Selection --> Provenance["Selección bancaria y procedencia verificada"]
  Provenance --> Normalize["Normalización en memoria"]
  Readers --> Adapter["Adaptador versionado de institución"]
  Normalize --> Adapter
  Adapter --> Validate["Contratos y validación"]
  Validate --> Receive["Recepción idempotente de evidencias"]
  Receive --> Review["Pendientes · asociación · deduplicación · conciliación"]
  Review --> Confirm["Confirmación explícita"]
  Confirm --> Writer["Motor existente y LedgerWriter"]
```

El histórico paginado y el cursor incremental son independientes. Una página se conserva antes de avanzar el checkpoint; una interrupción permite reintentar. Los mensajes no reconocidos no producen movimientos inventados. Los correos y adjuntos son datos no confiables: no se siguen enlaces ni se ejecutan HTML, macros o instrucciones. Una contraseña de PDF permanece en memoria durante la lectura y no se incorpora a las evidencias.

La infraestructura Graph y sus adaptadores se prueban con respuestas sintéticas. La compatibilidad de una variante bancaria real requiere examinar una muestra consentida y minimizada; remitente y asunto por sí solos no la demuestran. Las detecciones mínimas tienen una cola aislada por RLS, paginada y exportable. Recibir una detección usa el importador existente con la sesión de la persona; un reintento conserva su identidad y ninguna detección confirma asientos. La composición operacional del histórico y la sincronización programada debe validarse antes de habilitar ingesta real.

## Acceso y autorizaciones independientes

```mermaid
sequenceDiagram
  actor Person as Persona
  participant Web as Servidor Saldo
  participant Auth as Supabase Auth
  participant Store as Custodia OAuth privada y Vault
  participant Microsoft as Microsoft personal
  Person->>Web: Sesión y segundo factor
  Web->>Auth: Verificar usuario y firma de claims
  Auth-->>Web: Sujeto, sesión vigente y AAL2
  Web->>Store: Guardar state y PKCE vinculados a la sesión
  Web-->>Person: Redirigir a consentimiento
  Person->>Microsoft: Consentir Mail.Read y offline_access
  Microsoft-->>Web: POST HTTPS con código y state fuera de la URL
  Web-->>Person: Relevo sin caché al POST del mismo origen
  Person->>Web: Completar con cookie de sesión SameSite Lax
  Web->>Auth: Verificar de nuevo sesión y AAL2
  Web->>Store: Consumir state una sola vez para esa sesión
  Web->>Microsoft: Canjear código con PKCE y credencial del servidor
  Microsoft-->>Web: Autorización de lectura
  Web->>Store: Conservar tokens en Vault
  Web-->>Person: Estado de conexión, sin tokens
```

La API privada de custodia no se expone mediante PostgREST. El rol web dedicado no puede leer Auth, tablas financieras ni Vault directamente; sus funciones comprueban sesión, correo, factor y vínculo. Su credencial pertenece exclusivamente al servidor. No modifica el puente de identidad del ledger ni reduce sus controles. El plan administrativo se instala y provisiona por separado; por defecto la conexión está deshabilitada.

`Mail.Read` permite técnicamente leer todo el buzón. La carpeta seleccionada limita el procesamiento de Saldo, no el alcance del permiso concedido por Microsoft. La aplicación de Outlook es distinta de la de OneDrive. Desconectar elimina la autorización guardada; retirar además el consentimiento de Microsoft se realiza desde la cuenta Microsoft. Ninguna autorización de correo permite enviar, modificar o eliminar mensajes.

## Entornos, operación y entrega

```mermaid
flowchart LR
  subgraph Test["Preview sintético"]
    Preview["Hosting preview"] --> TestDB["Supabase preview · Auth y datos ficticios"]
  end
  subgraph Personal["Entorno personal separado"]
    Production["Hosting personal · solo main aprobado"] --> PersonalDB["Supabase personal · Auth y datos propios"]
    Cron["Supabase Cron · despacha solo trabajos vencidos"] --> Edge["Edge · relay con credencial dedicada"]
    Edge --> Jobs["Endpoints Node del hosting personal · concesión de ejecución"]
    Jobs --> Graph["Microsoft Graph · carpeta de correo seleccionada"]
    Jobs --> PersonalDB
    Jobs --> Drive["OneDrive · copias cifradas por propietario"]
    Jobs --> Monitor["Healthchecks · señales sin datos financieros"]
    Recovery["Clave privada de recuperación · fuera del runner"] -. restauración .-> Restore["PostgreSQL independiente"]
    Drive -. copia cifrada .-> Restore
  end
  Git["PR y main protegida"] --> Checks["CI y Security para el mismo SHA"]
  Checks --> Gate["Gate operacional autorizado"]
  Gate --> Production
```

El diagrama operacional representa la composición requerida, no acredita que los jobs o producción estén activos. Los gates permanecen cerrados hasta comprobar configuración, cuotas, supervisión, retención, custodia, restauración y autorización. RPO 24 h y RTO 4 h requieren evidencia operacional; una ejecución local o un cron declarado no los demuestra. No se transfieren usuarios ni datos ficticios a producción.

La entrega automática, trazabilidad, postchecks y rollback se describen en [deployment-flow.md](deployment-flow.md). El procedimiento futuro de apertura del registro está en [public-registration.md](public-registration.md); permanece cerrado en ambos extremos. Las variantes de ingesta y extensión se documentan en [instituciones.md](instituciones.md). Los identificadores de infraestructura, secretos y evidencias operacionales se mantienen fuera de Git.
