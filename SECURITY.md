# Seguridad de Saldo

Saldo procesa información financiera personal. Su modelo exige aislamiento entre propietarios, contabilidad íntegra y control de acceso en servidor y base de datos. La referencia de verificación es OWASP ASVS 5.0.0 nivel 2; esta política no constituye una certificación.

## Reportar un problema

No publiques datos personales, documentos, tokens, credenciales, identificadores operativos ni detalles de un problema pendiente en issues o pull requests. Utiliza el canal privado de GitHub Security Advisories de este repositorio cuando esté habilitado. Si no está disponible, contacta al mantenedor por un canal privado previamente acordado antes de compartir los detalles. No envíes secretos para demostrar un reporte ni realices pruebas sobre cuentas ajenas.

## Requisitos del producto

- Autenticación administrada, correo verificado, acceso inicial por invitación y MFA antes del espacio financiero. Recuperar una contraseña no elimina la exigencia de MFA.
- Autorización por sesión en cada operación, RLS, privilegios mínimos y separación entre entornos. El cliente nunca elige al propietario.
- Importes exactos, asientos balanceados e inmutables y correcciones auditables. Saldo no solicita claves bancarias ni mueve dinero en instituciones financieras.
- Protección de secretos en servidor, HTTPS, cookies HttpOnly y Secure, comprobación de origen y ausencia de caché compartida para datos privados.
- Minimización de datos y registros. Ningún token, código, documento o dato financiero en logs, capturas públicas, artefactos de CI o mensajes de error.
- Validación de entradas y archivos no confiables, límites de recursos y protección contra abuso. Las integraciones reciben permisos mínimos y pueden desconectarse.
- Respaldos cifrados independientes, recuperación de claves separada, restauración ensayada y eliminación conforme a la retención aprobada.

## Cambios y publicación

Las dependencias están fijadas y las entregas requieren escaneo de privacidad, pruebas pertinentes, build y revisión focalizada de los componentes modificados. Las evidencias completas y los modelos de amenazas se mantienen fuera del repositorio público. La habilitación de información personal exige una revisión operacional y autorización explícita del propietario. Los entornos de prueba conservan advertencias y usan exclusivamente datos sintéticos.

Referencia: [OWASP ASVS 5.0.0](https://asvs.owasp.org/downloads/).
