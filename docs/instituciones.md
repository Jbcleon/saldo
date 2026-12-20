# Agregar una institución financiera

Una institución es un conjunto de adaptadores registrados en una lista. Recibir, deduplicar, conciliar, confirmar y mostrar son procesos genéricos: no cambian al agregar una.

## Piezas

| Pieza | Dónde | Conoce |
|---|---|---|
| Lector (`DocumentReader`) | `src/infrastructure/ingestion/readers` | un formato de archivo, ninguna institución |
| Formato compartido | `src/infrastructure/ingestion/formats` | una norma o un modelo público, como OFX |
| Adaptador (`SourceAdapter`) | `src/infrastructure/ingestion/institutions/<id>` | un documento o un aviso de una institución |
| Institución (`Institution`) | el `index.ts` de esa carpeta | sus adaptadores |
| Registro | `src/infrastructure/ingestion/institutions/index.ts` | las instituciones disponibles |

Las interfaces están en `src/application/ingestion/adapters.ts` y los esquemas en `src/contracts/institutions.ts` y `src/contracts/ingestion.ts`.

## Pasos

1. Reúne la estructura del documento desde una fuente pública y cítala en el adaptador. No uses documentos reales.
2. Crea `institutions/<id>/` y un adaptador por documento o tipo de aviso:
   - `profile`: formatos, productos, capacidades (`provides`) y en qué se basa el formato (`evidence`). La interfaz se arma con estos datos.
   - `recognizes`: `certain` solo si el contenido identifica a la institución; `possible` si coincide la estructura.
   - `parse`: entrega hechos normalizados. Usa `rows.ts` y `values.ts`. Lo que no se entiende se informa con un aviso; nunca se completa ni se omite en silencio.
   - `version`: súbela cuando el mismo documento pase a leerse de otra manera.
3. Exporta la `Institution` y agrégala a la lista de `institutions/index.ts`.
4. Si el archivo viene en un formato nuevo, agrega su lector en `readers/`. Si lo interpreta una biblioteca, va en `readers/isolated`: corre en un hilo aparte, con límite de tiempo y de memoria.

No se tocan el dominio, los casos de uso, la base ni la interfaz. Si hace falta, el contrato está incompleto: propón el cambio antes de agregar un caso especial.

## Reglas

- Los importes son `bigint` en la unidad menor. Un decimal que no cabe en la moneda no se redondea: se rechaza.
- `direction` es respecto de la cuenta: `out` saca dinero o aumenta la deuda.
- Una tarjeta en dos monedas son dos secciones.
- Una cuota informa su total solo si la fuente lo dice y no incluye intereses.
- De una cuenta o una tarjeta solo salen los últimos dígitos.
- Un correo solo se lee si el proveedor autenticó el dominio del remitente.
- Todo lo importado espera la confirmación de la persona.

## Pruebas requeridas

- Los mismos hechos leídos desde cada formato que admite, con documentos generados en `scripts/ingestion/documents.ts`.
- Una fila ilegible, un total que no cuadra y una columna que falta.
- Cambio de año, dos movimientos idénticos el mismo día y, si corresponde, cuotas y moneda extranjera.
- Un remitente parecido y uno sin autenticar, si lee correos.

`tests/unit/ingestion/extension.test.ts` recorre el proceso completo con una institución ficticia y comprueba que ninguna otra parte del código nombre a una institución.

## Probarlo en local

`pnpm db:local --escenario` arma la base del escenario y deja documentos y correos ficticios en `data/importacion`, fuera de Git. Para simular que llega un correo, agrégalo al final de `correos.json`.

## Agregar un proveedor de correo

Un proveedor implementa IncrementalFeed<MailMessage>; no interpreta bancos ni registra movimientos. El adaptador bancario sigue traduciendo el aviso normalizado. syncFeed recibe ambas listas por inyección, sin condicionales por proveedor.

- GmailFeed y OutlookFeed reciben puertos GmailApi y GraphApi independientes. **Se prueban con respuestas sintéticas**. Outlook dispone de transporte HTTP de solo lectura, código de autorización con PKCE y custodia en servidor; su conexión real permanece deshabilitada por defecto hasta completar configuración, consentimiento y activación operacional. Gmail conserva solo el adaptador sintético y no forma parte de la activación personal actual.
- La identidad de la conexión diferencia proveedores. El propietario sigue saliendo de la sesión.
- Cada página puede entregar un cursor nulo. El proceso conserva el primer checkpoint disponible y solo lo confirma después de persistir todas las páginas. Sin checkpoint válido, falla y conserva el anterior. Gmail entrega el inicial; Outlook, el enlace opaco final completo.
- Un checkpoint vencido solicita relectura acotada; los registros se deduplican por su identidad y las brechas quedan visibles. Un permiso retirado se distingue de una caída.
- Una lectura de mensaje fallida detiene la vuelta y conserva el punto anterior; solo se omiten eliminados o carpetas excluidas. Los cuerpos son datos no confiables. Se normalizan en memoria; no se ejecuta HTML ni se persiste el cuerpo. La procedencia exige un resultado de autenticación del proveedor, nunca solo el nombre visible del remitente.
- Un proveedor nuevo se prueba con el mismo proceso: varias páginas, checkpoint inicial o final, fallo intermedio, reintento, duplicados, expiración y revocación. tests/unit/ingestion/providers.test.ts incluye un tercer proveedor ficticio sin cambiar el proceso.

Referencias de los contratos: [sincronización Gmail](https://developers.google.com/workspace/gmail/api/guides/sync) y [delta de Microsoft Graph](https://learn.microsoft.com/en-us/graph/delta-query-messages). Antes de autorizar conexiones reales deben verificarse consentimiento, permisos exclusivamente de lectura, autenticidad de los encabezados entregados por cada proveedor, minimización, revocación y límites vigentes. El filtro inicial por fecha de Graph devuelve hasta 5.000 mensajes: el transporte futuro debe asegurar cobertura mediante lectura completa o ventanas verificadas. Los permisos candidatos son gmail.readonly y Mail.Read delegado; no se han concedido.


## Preparación de conexiones personales (verificación del 17-12-2026)

Ninguna fuente personal está conectada. Antes de conceder OAuth deben completarse los controles operacionales, la revisión focalizada y la autorización específica del propietario. Login de Saldo, correo y almacenamiento de respaldos tienen autorizaciones independientes; un correo del proveedor nunca determina el propietario financiero.

| Fuente | Permiso mínimo y cobertura | Corte de activación |
|---|---|---|
| Banco de Chile | Importación interactiva; no solicita credenciales ni permisos bancarios. | Verificar privadamente la variante de cada cartola o estado de cuenta. CSV/Excel/PDF con texto/OFX se prueban hoy con datos sintéticos, no equivalen a formatos reales certificados. Cargar, revisar advertencias/saldos, vincular cuenta, conciliar y confirmar; reimportar debe ser idempotente. |
| Outlook | Microsoft Graph `Mail.Read` delegado y `offline_access`; sin `Mail.ReadWrite`, `Mail.Send` ni permisos de aplicación para todos los buzones. `Mail.ReadBasic` no cubre los cuerpos que necesitan los lectores. | Registrar un cliente propio de Saldo para cuentas personales; código de autorización con PKCE y estado de sesión, callback HTTPS exacto, consentimiento explícito. Token y refresh token solo en servidor, rotación atómica y reautorización ante revocación. |
| Gmail antiguo | `gmail.readonly`, acceso offline, sin modificar etiquetas ni mensajes. | Evaluar modo Personal con el proyecto creado desde la misma cuenta Gmail que se leerá. Empezar con una ventana acotada de historial FAN; preservar brechas y checkpoint. No crear el proyecto ni conceder scopes sin autorización. |

Graph sincroniza por carpeta y entrega enlaces delta opacos. El transporte debe limitar los destinos al proveedor y no interpolar URLs recibidas como destinos arbitrarios; el checkpoint solo avanza tras persistir todas las páginas. Gmail requiere sincronización completa inicial, luego `historyId`; uno vencido exige relectura y deduplicación con cobertura visible. Las duraciones de tokens se toman de la respuesta y la configuración real, nunca de una suposición universal. Desconectar debe detener tareas y revocar/eliminar la autorización guardada; no borra silenciosamente asientos ya confirmados.

Costo: la documentación vigente incluye operaciones estándar de Graph dentro de los derechos de la cuenta, con límites de uso. Gmail Standard Tier no genera cargos de Google Cloud; no habilitar Scaled Tier ni facturación para ampliar cuotas. Google documenta que el modo Personal limita la autorización al creador y evita la caducidad de siete días propia de Testing; todavía hay que comprobar que la cuenta y el proyecto cumplen ese modo. No se garantiza continuidad indefinida de tokens.

Referencias: [permisos Graph](https://learn.microsoft.com/en-us/graph/permissions-reference), [delta por carpeta](https://learn.microsoft.com/en-us/graph/delta-query-messages), [renovación Microsoft](https://learn.microsoft.com/en-us/entra/identity-platform/refresh-tokens), [costos Graph](https://learn.microsoft.com/en-us/graph/metered-api-overview), [modo Personal Google](https://support.google.com/cloud/answer/15544987?hl=en), [cuotas y costos Gmail](https://developers.google.com/workspace/gmail/api/guides/quotas).
