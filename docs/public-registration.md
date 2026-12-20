# Registro de usuarios

La implementación admite registro público, pero se entrega deshabilitado. El estado operativo inicial es invitación: usuarios creados o invitados manualmente desde Supabase Auth, correo verificado, MFA antes del espacio y aislamiento por RLS. No se crean usuarios mediante SQL ni desde el ledger.

## Estado cerrado

- Mantener `Disable new user signups` habilitado en Supabase Auth, proveedor de correo activo y confirmación de correo obligatoria. Las invitaciones se realizan con la interfaz o API administrativa del proveedor, fuera del servidor web de Saldo.
- Mantener ausentes `SALDO_PUBLIC_REGISTRATION` y `SALDO_PUBLIC_REGISTRATION_AUTHORIZATION`. La pantalla Crear cuenta ofrece únicamente el recorrido de invitación; la acción de registro rechaza llamadas directas sin invocar Auth.
- El acceso por invitación, verificación de correo, recuperación, MFA y onboarding no dependen de abrir el registro público.
- Comprobar con `node scripts/operations/verify-registration.mjs`, inyectando el runtime del entorno por un canal privado. La prueba usa una identidad nueva reservada `example.com` y exige `signup_disabled` del proveedor. Primero exige el cierre en settings y después comprueba el rechazo de la petición de alta; si el registro aparece abierto, no crea una identidad de comprobación. Un 401 por clave inválida no prueba el cierre. Si no pasa, detener la activación y revisar cualquier identidad de comprobación creada; no borrar usuarios existentes.

## Apertura futura, sin ejecutar en esta entrega

1. Obtener autorización explícita del propietario. Revisar capacidad, costos, aviso de privacidad, eliminación por propietario, límites contra abuso y correo transaccional. No abrir mientras una eliminación completa dependa de retirar un entorno con otros propietarios.
2. Probar en un proyecto de ensayo aislado: alta, correo, contraseña, MFA, RLS entre dos usuarios, recuperación, revocación y eliminación. Usar datos sintéticos.
3. Configurar CAPTCHA en Supabase Auth y su widget Turnstile; comprobar también rechazo de llamadas directas sin desafío válido, límites y verificación de correo. Usar credenciales separadas por entorno.
4. Configurar correo con códigos `{{ .Token }}` para la página de verificación. El flujo no consume enlaces secretos mediante GET ni conserva códigos en logs. Configurar origen y retornos exactos, sin comodines.
5. Solo tras aprobar el ensayo, habilitar signups en Supabase Auth y configurar `SALDO_ACCOUNT_LIFECYCLE=invite`, `SALDO_PUBLIC_REGISTRATION=enabled`, `SALDO_PUBLIC_REGISTRATION_AUTHORIZATION=approved` y la clave pública `SALDO_AUTH_CAPTCHA_SITE_KEY` en el despliegue autorizado. La clave secreta CAPTCHA se configura exclusivamente en Auth.
6. Comprobar el alta real autorizada y los rechazos, monitorear cuotas y documentar el cambio. Para cerrar, deshabilitar primero signups en Auth y retirar las variables de apertura de la aplicación; conservar a los usuarios existentes.

Estas variables no son secretos ni sustituyen los controles del proveedor: su modificación es una operación de publicación autorizada. Esta entrega no ejecuta la apertura.
