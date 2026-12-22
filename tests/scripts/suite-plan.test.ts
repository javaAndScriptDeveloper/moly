import { describe, expect, it, vi } from 'vitest'
import { missingPackagedApp, suitePlan, SUITES } from '../../scripts/suite-plan.mjs'

const NODE = 'C:\\Program Files\\nodejs\\node.exe'
const REPO = 'C:\\m\\src'
const NPM_ENV = { npm_execpath: 'C:\\npm\\bin\\npm-cli.js' }
const always = (): boolean => true

function steps(plan: ReturnType<typeof suitePlan>): Extract<typeof plan, { steps: unknown }> {
  if ('refusal' in plan) throw new Error(`Refused: ${plan.refusal}`)
  return plan
}

describe('suitePlan', () => {
  it.each(SUITES.flatMap((suite) => (['mac', 'windows'] as const).map((on) => ({ suite, on }))))(
    'runs $suite on $on as Node with JavaScript entries, never a .cmd',
    ({ suite, on }) => {
      const plan = steps(suitePlan(suite, on, NPM_ENV, NODE, REPO, always))
      expect(plan.steps.length).toBeGreaterThan(0)
      for (const step of plan.steps) {
        expect(step.file).toBe(NODE)
        expect(step.args.filter((arg) => arg.endsWith('.cmd'))).toEqual([])
      }
    }
  )

  it('runs the unit tests folder alone with a JSON report', () => {
    const plan = steps(suitePlan('unit', 'windows', {}, NODE, REPO, always))
    expect(plan.report).toBe('test-results/unit.json')
    expect(plan.steps[0].args).toEqual([
      'node_modules/vitest/vitest.mjs',
      'run',
      'tests',
      '--reporter=default',
      '--reporter=json',
      '--outputFile=test-results/unit.json'
    ])
  })

  it('builds through npm before the development e2e project', () => {
    const plan = steps(suitePlan('e2e', 'windows', NPM_ENV, NODE, REPO, always))
    expect(plan.steps.map((step) => step.args.slice(0, 3))).toEqual([
      [NPM_ENV.npm_execpath, 'run', 'build'],
      ['node_modules/@playwright/test/cli.js', 'test', '--project=development']
    ])
    expect(plan.steps[1]).toMatchObject({
      args: expect.arrayContaining(['--reporter=list,json']),
      env: { PLAYWRIGHT_JSON_OUTPUT_NAME: 'test-results/e2e.json' }
    })
  })

  it('tests the installed Windows app in MOLY_PACKAGED_DIR without building', () => {
    const exists = vi.fn(always)
    const env = { MOLY_PACKAGED_DIR: 'C:\\Apps\\molylab' }
    const plan = steps(suitePlan('packaged', 'windows', env, NODE, REPO, exists))
    expect(exists).toHaveBeenCalledWith('C:\\Apps\\molylab\\Moly.exe')
    expect(plan.steps.map((step) => step.label)).toEqual(['playwright'])
    expect(plan.steps[0].args).toContain('--project=packaged')
  })

  it('takes a relative MOLY_PACKAGED_DIR from the checkout', () => {
    const exists = vi.fn(always)
    suitePlan('packaged', 'windows', { MOLY_PACKAGED_DIR: 'apps\\molylab' }, NODE, REPO, exists)
    expect(exists).toHaveBeenCalledWith('C:\\m\\src\\apps\\molylab\\Moly.exe')
  })

  it('refuses the Windows packaged suite when no app is there', () => {
    expect(suitePlan('packaged', 'windows', {}, NODE, REPO, () => false)).toEqual({
      refusal: missingPackagedApp('windows')
    })
  })

  it('runs the macOS packaged script through npm', () => {
    expect(steps(suitePlan('packaged', 'mac', NPM_ENV, NODE, REPO, always)).steps[0].args).toEqual([
      NPM_ENV.npm_execpath,
      'run',
      'e2e:packaged'
    ])
  })

  it.each([
    { suite: 'e2e', on: 'windows' },
    { suite: 'packaged', on: 'mac' }
  ] as const)('refuses $suite on $on when npm did not start it', ({ suite, on }) => {
    expect(suitePlan(suite, on, {}, NODE, REPO, always)).toEqual({
      refusal: `Run it as npm run suite:${suite}.`
    })
  })
})
