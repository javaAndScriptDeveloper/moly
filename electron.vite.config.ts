import { readFileSync } from 'node:fs'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { sourceCommit } from './scripts/source-commit.mjs'

const builtAt = new Date()
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const buildIdentity = {
  builtAt: builtAt.toISOString(),
  // Self-update compares it with the commit of the last green batch run.
  commit: sourceCommit('.'),
  version,
  // Such a copy updates from GitHub releases, never from the project's source.
  release: process.env['MOLY_RELEASE_BUILD'] === '1'
}

export default defineConfig({
  main: {
    plugins: [
      {
        name: 'build-identity',
        generateBundle() {
          this.emitFile({
            type: 'asset',
            fileName: 'build.json',
            source: JSON.stringify(buildIdentity)
          })
        }
      }
    ],
    build: {
      rollupOptions: {
        input: {
          index: 'src/main/index.ts',
          'outside-apps-bridge': 'src/main/outside-apps/bridge-main.ts',
          'preview-driver-launcher': 'src/main/preview/driver-launcher.ts',
          'install-helper': 'src/main/self-update/install-helper.ts',
          'guard-policy': 'src/main/guards/policy-main.ts',
          'lid-watchdog': 'src/main/lid/watchdog-main.ts',
          'script-worker': 'src/main/scripts/script-worker.ts'
        }
      }
    },
    define: {
      __BUILD_ID__: JSON.stringify(buildIdentity),
      __BUILT_AT__: JSON.stringify(builtAt.toLocaleDateString('sv-SE')),
      __CHANGELOG__: JSON.stringify(readFileSync('CHANGELOG.md', 'utf8'))
    }
  },
  preload: {
    build: {
      isolatedEntries: true,
      rollupOptions: {
        input: { index: 'src/preload/index.ts' }
      }
    }
  },
  renderer: {
    plugins: [react(), tailwindcss()],
    build: {
      rollupOptions: {
        input: {
          index: 'src/renderer/index.html'
        }
      }
    }
  }
})
