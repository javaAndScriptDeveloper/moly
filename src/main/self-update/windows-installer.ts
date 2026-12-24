import { once } from 'node:events'
import { t } from '../../renderer/src/strings/t'
import { codeOf } from '../errno'
import { spawnDetached } from '../process/spawn'
import type { ReleaseInstaller } from './release-installer'
import { checkWindowsSigner } from './windows-signer'

export function windowsInstaller(d: {
  running: string
  quit: () => void
  checkSigner?: typeof checkWindowsSigner
  start?: (file: string, args: readonly string[]) => Promise<void>
}): ReleaseInstaller {
  const { checkSigner = checkWindowsSigner, start = startInstaller } = d
  return {
    takenBySystem: null,
    async accept(version, file) {
      const check = (): Promise<void> => checkSigner({ running: d.running, update: file })
      await check()
      return {
        version,
        async install(relaunch) {
          // The file may have changed since it was accepted.
          await check()
          // Options of the installer electron-builder makes: an update, no windows, open the app after.
          await start(file, ['--updated', '/S', ...(relaunch ? ['--force-run'] : [])])
          d.quit()
        }
      }
    }
  }
}

async function startInstaller(file: string, args: readonly string[]): Promise<void> {
  const installer = spawnDetached(file, args, process.env)
  try {
    await once(installer, 'spawn')
  } catch (cause) {
    const code = codeOf(cause)
    throw new Error(t('settings.releaseUpdate.reason.installerNotStarted', { code }), { cause })
  }
  installer.unref()
}
