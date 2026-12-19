'use client'

import Script from 'next/script'
import { ActionForm } from '@/components/forms/action-form'
import { Field } from '@/components/forms/fields'
import { registerAccount } from './actions'

export function Registration({ siteKey }: { siteKey: string }) {
  return (
    <>
      <ActionForm action={registerAccount} submitLabel="Crear cuenta" className="auth-form">
        <Field label="Correo electrónico" name="email" type="email" autoComplete="username" maxLength={254} required />
        <Field
          label="Contraseña"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={15}
          maxLength={128}
          required
        />
        <Field
          label="Repite la contraseña"
          name="confirmation"
          type="password"
          autoComplete="new-password"
          minLength={15}
          maxLength={128}
          required
        />
        <div className="cf-turnstile" data-sitekey={siteKey} data-response-field-name="captchaToken" />
      </ActionForm>
      <Script src="https://challenges.cloudflare.com/turnstile/v0/api.js" strategy="afterInteractive" />
      <p className="mt-6 text-ink-soft">
        Confirmarás tu correo y configurarás tu autenticador antes de crear el espacio financiero.
      </p>
    </>
  )
}
