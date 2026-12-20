import { createLazyMailJob } from '@/infrastructure/ingestion/mail/hosted'
import { handleJob } from '../../../../../ops/hosted-jobs/bff.mjs'
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export async function POST(request: Request) {
  return handleJob(request, {
    enabled: process.env.SALDO_HOSTED_JOBS_ENABLED === 'approved' ? process.env.SALDO_MAIL_JOBS_ENABLED : undefined,
    secret: process.env.SALDO_MAIL_JOB_SECRET,
    jobFactory: (context) => createLazyMailJob(process.env, context),
  })
}
