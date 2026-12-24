import { z } from 'zod'
import { t } from '../../renderer/src/strings/t'
import { messageOf } from '../../shared/errors'
import { stderrOf } from '../git'
import { powershellCommand, READ_PRELUDE } from '../process/powershell'
import { runFile } from '../process/spawn'
import { UnusableRelease } from './release-feed'

const RUNNING = 'MOLY_SIGNED_RUNNING'
const UPDATE = 'MOLY_SIGNED_UPDATE'
const LIMIT_MS = 60_000

// The paths come through the environment, so nothing in them is read as code. The status goes out
// as its name: ConvertTo-Json would write the enum's number.
const SIGNERS_SCRIPT = [
  ...READ_PRELUDE,
  `$signers = foreach ($file in $env:${RUNNING}, $env:${UPDATE}) {`,
  '  $signature = Get-AuthenticodeSignature -LiteralPath $file',
  '  [pscustomobject]@{ status = "$($signature.Status)"; subject = $signature.SignerCertificate.Subject }',
  '}',
  'ConvertTo-Json -InputObject @($signers) -Compress'
].join('\n')

const signer = z.object({ status: z.string(), subject: z.string().nullable() })
const signers = z.tuple([signer, signer])

// Whether both files carry a valid signature of one signer. Throws on output that does not say.
export function signedBySame(output: string): boolean {
  const [running, update] = signers.parse(JSON.parse(output))
  return (
    running.status === 'Valid' &&
    update.status === 'Valid' &&
    Boolean(running.subject?.trim()) &&
    update.subject === running.subject
  )
}

type Run = (
  command: string,
  args: readonly string[],
  options: { env: NodeJS.ProcessEnv; timeout: number }
) => Promise<{ stdout: string }>

// Throws unless the update is signed by the signer of the running app.
export async function checkWindowsSigner(
  files: { running: string; update: string },
  env: NodeJS.ProcessEnv = process.env,
  run: Run = runFile
): Promise<void> {
  const { command, args } = powershellCommand(env, SIGNERS_SCRIPT)
  // Another PowerShell's module path keeps this one from loading Get-AuthenticodeSignature.
  const own = Object.entries(env).filter(([name]) => name.toLowerCase() !== 'psmodulepath')
  let same: boolean
  try {
    const { stdout } = await run(command, args, {
      env: { ...Object.fromEntries(own), [RUNNING]: files.running, [UPDATE]: files.update },
      timeout: LIMIT_MS
    })
    same = signedBySame(stdout)
  } catch (cause) {
    const detail = stderrOf(cause) || messageOf(cause)
    console.error(t('settings.releaseUpdate.log', { detail }))
    throw new Error(t('settings.releaseUpdate.reason.signatureUnread'), { cause })
  }
  if (!same) throw new UnusableRelease(t('settings.releaseUpdate.reason.foreignSignature'))
}
