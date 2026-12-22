// @ts-check
// Checks the app `npm run package` left in dist before it is signed.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkBundledDependencies } from './bundle-dependencies.mjs'
import { stepsOf } from './mac-steps.mjs'

await stepsOf('package')('check the packed dependencies', [], async () => {
  // electron-builder names the app folder after productName.
  const { build } = JSON.parse(await readFile('package.json', 'utf8'))
  await checkBundledDependencies(
    join('dist', 'mac-arm64', `${build.productName}.app`, 'Contents', 'Resources', 'app')
  )
})
