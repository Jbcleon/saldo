// Revisa exactamente los archivos que Git publicaría: secretos (secretlint) y datos personales o de la cuenta.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { isPublicSenderCatalog } from '../src/infrastructure/ingestion/mail/public-senders.ts'

const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter((file) => file && existsSync(file))

const luhn = (digits) =>
  [...digits].reverse().reduce((sum, d, i) => {
    const n = Number(d) * (i % 2 ? 2 : 1)
    return sum + (n > 9 ? n - 9 : n)
  }, 0) %
    10 ===
  0

const rutIsValid = (rut) => {
  const [body, dv] = rut.replaceAll('.', '').split('-')
  const sum = [...body].reverse().reduce((acc, d, i) => acc + Number(d) * ((i % 6) + 2), 0)
  const expected = 11 - (sum % 11)
  return dv.toLowerCase() === (expected === 11 ? '0' : expected === 10 ? 'k' : String(expected))
}

const forbiddenPath =
  /(^|\/)(\.env(?!\.example$)|\.secrets|private|backups|iam)(\/|$|\.)|\.(dump|bak|pem|key|p12|pdf|xlsx?|ofx|csv|eml|har|log)$/i

const rules = [
  ['cuenta de AWS', /arn:aws[\w-]*:[^\s"']*:\d{12}:|\b\d{12}\.dkr\.ecr/g],
  ['cuenta de AWS', /(?:account|cuenta)\D{0,20}\b\d{12}\b/gi],
  ['clave de acceso de AWS', /\b(?:AKIA|ASIA)[A-Z2-7]{16}\b/g],
  ['URL de un entorno de Amplify', /[a-z0-9-]+--[a-z0-9-]+(?:\.backend)?\.amplify\.app/g],
  ['ruta personal', /\/Users\/[a-z][\w.-]*/g],
  ['correo', /[\w.+-]+@(?!example\.(?:com|org|cl)\b)[\w-]+\.(?:com|cl|org|net|io)\b/g],
  ['RUT', /\b\d{1,2}\.?\d{3}\.?\d{3}-[\dkK]\b/g, rutIsValid],
  ['número de tarjeta', /\b[3-6]\d{3}(?:[ -]?\d{4}){2}[ -]?\d{4}\b/g, (m) => luhn(m.replace(/\D/g, ''))],
]

const findings = files.filter((f) => forbiddenPath.test(f)).map((f) => `${f}: ruta que no debe publicarse`)
for (const file of files) {
  if (file.endsWith('pnpm-lock.yaml')) continue
  for (const [index, line] of readFileSync(file, 'utf8').split('\n').entries()) {
    for (const [name, pattern, valid = () => true] of rules) {
      // El valor encontrado no se imprime: los logs de CI son públicos.
      if (
        [...line.matchAll(pattern)].some(([match]) => {
          // Excepción explícita solo para el catálogo revisado de remitentes técnicos; no admite documentos ni logs.
          const catalogSender = name === 'correo' && isPublicSenderCatalog(file, match)
          return !catalogSender && valid(match)
        })
      )
        findings.push(`${file}:${index + 1}: ${name}`)
    }
  }
}

const secrets = spawnSync('pnpm', ['exec', 'secretlint', '--maskSecrets', '--no-glob', ...files], { stdio: 'inherit' })
if (secrets.error) throw secrets.error
for (const finding of findings) console.error(finding)
console.log(`${files.length} archivos revisados, ${findings.length} hallazgos de privacidad`)
process.exit(findings.length > 0 || secrets.status !== 0 ? 1 : 0)
