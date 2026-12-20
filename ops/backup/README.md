# Ejecución de respaldos

La ejecución en el hosting Node está preparada mediante [hosted-jobs](../hosted-jobs/README.md), cerrada por defecto. Supabase Cron y Edge invocan el endpoint fijo; declarar un horario no activa el job. GitHub Actions se utiliza para CI/CD, sin ejecutar la aplicación financiera como servicio serverless. El proceso usa un operador PostgreSQL de lectura de snapshot, TLS verificado, cifrado con clave pública y AppFolder de OneDrive. Nunca recibe la clave privada de recuperación. Preview y personal usan subcarpetas distintas; cada propietario tiene su propia subcarpeta, credencial, configuración, clave y monitor. El snapshot operativo filtra las filas por el propietario fijado en servidor; no se aplica retención cruzada ni se mezclan usuarios. El snapshot administrativo de ensayos anteriores no es el formato de entrega de copias personales.

La autorización de Microsoft se renueva con los permisos exclusivos de respaldos. Su refresh token se conserva en Vault, fuera de Git y del estado financiero exportado. La rotación y el registro de ejecuciones se exponen solamente al operador dedicado mediante funciones fijas. No se usa postgres, service_role ni un token de administración de GitHub como credencial del runner.

Antes de habilitar la ejecución en el hosting publicado desde main:

1. Aplicar el plan administrativo revisado y comprobar privilegios efectivos del operador, límites de conexión, catálogo de tablas y rechazo de Auth/escrituras financieras. Crear su credencial por un canal privado.
2. Conservar la autorización en Vault y crear la subcarpeta correspondiente de OneDrive. Nunca insertar secretos en SQL literal o logs.
3. Generar la clave RSA de recuperación con una biblioteca estándar; conservar dos copias cifradas de la privada fuera del runner y de OneDrive. Verificar su apertura desde la segunda copia. Proveer al runner solo la pública y registrar su huella en el inventario privado.
4. Configurar un monitor externo independiente con intervalo de 8 horas, tolerancia máxima de 2 horas, alertas y comprobación de recepción. El código acepta pings de Healthchecks sin contenido financiero; el alta gratuita y la aceptación de términos se realizan por el propietario.
5. Comprobar plan Basic y cuotas compartidas de hosting y builds con medidas reales de CPU y memoria. No habilitar sobreconsumo ni depender de créditos. Los turnos Node tienen un deadline global inferior al timeout de hosting y no dejan efectos sin esperar.
6. Limitar la publicación y sus secretos exclusivamente a main protegida. Verificar ejecuciones automáticas con el Mac apagado, retrasos, fallo de conexión, autorización revocada, monitor sin ping y retención de treinta días. El cron solo invoca trabajos vencidos; la concesión persistente y los checkpoints evitan ejecuciones simultáneas. Un horario configurado no prueba el RPO: se requiere evidencia de copias descargadas y restauradas, y mediciones de CPU, memoria y duración dentro de las cuotas gratuitas compartidas.
7. Restaurar una copia descargada y la segunda clave custodiada en un destino independiente vacío; medir hasta recuperar el acceso y verificar sesiones antiguas revocadas. No restaurar contraseñas ni factores de Auth desde datos financieros.

Solo después del ensayo se habilita el job. No se declara RPO 24 h ni RTO 4 h por una prueba unitaria, un ping aislado o una plantilla instalada.

Los respaldos financieros no contienen tokens OAuth, contraseñas ni factores de Auth. Después de restaurar se verifica la nueva identidad y se vuelven a autorizar las fuentes; no se reutilizan sesiones anteriores.
