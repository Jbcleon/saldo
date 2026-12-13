import { Client } from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { AggregateMoneySchema, MoneySchema, money } from '@/contracts'
import { aggregateOf } from '@/domain/money'
import { requireLocalTarget } from '../support/targets'

const client = new Client({
  connectionString: requireLocalTarget('SALDO_TEST_DATABASE_URL', ['postgresql:', 'postgres:']),
})

it.each([2n * (2n ** 63n - 1n), -(10n ** 77n)])('conserva el agregado %s como numeric y texto JSON', async (minor) => {
  const sent = aggregateOf('CLP', minor)
  const { rows } = await client.query(
    `select jsonb_build_object('unit', r->>'unit', 'scale', (r->>'scale')::smallint,
      'minor', ((r->>'minor')::numeric(78,0))::text)::text as received
     from (select $1::jsonb as r) as request`,
    [JSON.stringify(sent)],
  )
  expect(AggregateMoneySchema.parse(JSON.parse(rows[0].received))).toEqual(sent)
})
beforeAll(() => client.connect())
afterAll(() => client.end())

it('usa la misma versión mayor de PostgreSQL que Amplify', async () => {
  const { rows } = await client.query("select current_setting('server_version_num')::int / 10000 as major")
  expect(rows[0].major).toBe(17)
})

it.each([9_007_199_254_740_993n, -(2n ** 63n - 1n)])('conserva %s al pasar por jsonb y bigint', async (minor) => {
  const sent = money('CLP', minor)
  const { rows } = await client.query(
    `select jsonb_build_object('unit', r->>'unit', 'scale', (r->>'scale')::smallint,
       'minor', ((r->>'minor')::bigint)::text)::text as received
     from (select $1::jsonb as r) as request`,
    [JSON.stringify(sent)],
  )
  expect(MoneySchema.parse(JSON.parse(rows[0].received))).toEqual(sent)
})
