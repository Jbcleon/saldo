# Ejecución de respaldos

El workflow está preparado en `.github/workflows/backup.yml`, deshabilitado por defecto mediante `SALDO_BACKUP_ENABLED`. Su disparador externo está preparado, sin activar, en [backup-trigger](../backup-trigger/README.md); declarar un horario no activa el job. El proceso usa un operador PostgreSQL de lectura de snapshot, TLS verificado, cifrado con clave pública y AppFolder de OneDrive. Nunca recibe la clave privada de recuperación. Preview y personal usan subcarpetas distintas; cada propietario tiene su propia subcarpeta, credencial, configuración, clave y monitor. El snapshot operativo filtra las filas por el propietario fijado en servidor; no se aplica retención cruzada ni se mezclan usuarios. El snapshot administrativo de ensayos anteriores no es el formato de entrega de copias personales.

La autorización de Microsoft se renueva con los permisos exclusivos de respaldos. Su refresh token se conserva en Vault, fuera de Git y del estado financiero exportado. La rotación y el registro de ejecuciones se exponen solamente al operador dedicado mediante funciones fijas. No se usa postgres, service_role ni un token de administración de GitHub como credencial del runner.

Antes de habilitar el workflow en main:

1. Aplicar el plan administrativo revisado y comprobar privilegios efectivos del operador, límites de conexión, catálogo de tablas y rechazo de Auth/escrituras financieras. Crear su credencial por un canal privado.
2. Conservar la autorización en Vault y crear la subcarpeta correspondiente de OneDrive. Nunca insertar secretos en SQL literal o logs.
3. Generar la clave RSA de recuperación con una biblioteca estándar; conservar dos copias cifradas de la privada fuera del runner y de OneDrive. Verificar su apertura desde la segunda copia. Proveer al runner solo la pública y registrar su huella en el inventario privado.
4. Configurar un monitor externo independiente con intervalo de 8 horas, tolerancia máxima de 2 horas, alertas y comprobación de recepción. El código acepta pings de Healthchecks sin contenido financiero; el alta gratuita y la aceptación de términos se realizan por el propietario.
5. Comprobar plan y consumo incluidos de Actions. Si se usa un repositorio privado, verificar presupuesto con bloqueo de gastos antes de cualquier ejecución. No habilitar sobreconsumo, runners grandes ni almacenamiento de artefactos.
6. Limitar el entorno con secretos exclusivamente a main protegida. Verificar ejecuciones automáticas con el Mac apagado, retrasos, fallo de conexión, autorización revocada, monitor sin ping y retención de treinta días. Los horarios de Actions pueden retrasarse y, en repositorios públicos, GitHub deshabilita los programados tras 60 días sin actividad. Antes de acreditar operación sostenida debe verificarse un disparador externo gratuito y monitorizado; no depender de commits de mantenimiento ni reactivar automáticamente un workflow deshabilitado por el propietario. Un cron configurado no prueba el RPO. Véase la [documentación de GitHub](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows).
7. Restaurar una copia descargada y la segunda clave custodiada en un destino independiente vacío; medir hasta recuperar el acceso y verificar sesiones antiguas revocadas. No restaurar contraseñas ni factores de Auth desde datos financieros.

Solo después del ensayo se habilita el job. No se declara RPO 24 h ni RTO 4 h por una prueba unitaria, un ping aislado o una plantilla instalada.

Los respaldos financieros no contienen tokens OAuth, contraseñas ni factores de Auth. Después de restaurar se verifica la nueva identidad y se vuelven a autorizar las fuentes; no se reutilizan sesiones anteriores.
