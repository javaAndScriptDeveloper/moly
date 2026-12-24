import { cp, symlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { NativeImage, WebContents } from 'electron'
import { expect, type ElectronApplication, type Locator } from '@playwright/test'
import { createServer, type ViteDevServer } from 'vite'
import { fixtureGitEnv, runGit } from '../tests/fixtures/git'
import type { MolyEvent } from '../src/shared/types'
import { runInPage } from '../src/main/preview/page-script'
import { launch, close, openSpace, type Launched } from './launch'

type Point = { x: number; y: number }
type Modifiers = 'shift'[]

export interface PreviewHandle {
  eval<T>(js: string): Promise<T>
  centerOf(selector: string): Promise<Point>
  move(x: number, y: number): Promise<void>
  click(selector: string, modifiers?: Modifiers): Promise<void>
  drag(from: Point, to: Point, modifiers?: Modifiers): Promise<void>
  key(keyCode: string, modifiers?: Modifiers): Promise<void>
  scroll(y: number): Promise<void>
}

export interface FixtureRun {
  launched: Launched
  taskId: string
  sessionId: string
  worktree: string
  url: string
  preview: PreviewHandle
  close(): Promise<void>
}

function previewHandle(launched: Launched, contentsId: number): PreviewHandle {
  const evaluate = async <T>(script: string): Promise<T> =>
    (await runInPage(
      {
        executeJavaScript: (js) =>
          launched.app.evaluate(
            ({ webContents }, { id, js }) => {
              const wc = webContents.fromId(id)
              if (!wc) throw new Error('Fixture preview closed')
              return wc.executeJavaScript(js)
            },
            { id: contentsId, js }
          )
      },
      script,
      5000
    )) as T
  // A mouse move sent while the app is still resizing the preview is lost: hover state resets with
  // the view. So a move waits until the view has the size of its panel (no device preset applied).
  const viewFollowsPanel = (): Promise<void> =>
    expect
      .poll(
        async () => {
          const body = await launched.page
            .getByRole('region', { name: 'Preview', exact: true })
            .locator('[aria-busy]')
            .boundingBox()
          const view = await evaluate<{ width: number; height: number }>(
            '({ width: innerWidth, height: innerHeight })'
          )
          return (
            body !== null &&
            Math.abs(body.width - view.width) <= 1 &&
            Math.abs(body.height - view.height) <= 1
          )
        },
        { message: 'The preview view never took the size of its panel' }
      )
      .toBe(true)
  const input = (event: Parameters<WebContents['sendInputEvent']>[0]): Promise<void> =>
    launched.app.evaluate(
      ({ webContents }, { id, event }) => {
        const wc = webContents.fromId(id)
        if (!wc) throw new Error('Fixture preview closed')
        wc.sendInputEvent(event)
      },
      { id: contentsId, event }
    )
  const centerOf = async (selector: string): Promise<Point> => {
    await viewFollowsPanel()
    return evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) throw new Error('Fixture element missing');
    element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const box = element.getBoundingClientRect();
    return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
  })()`)
  }
  return {
    eval: evaluate,
    centerOf,
    async move(x, y) {
      await viewFollowsPanel()
      await input({ type: 'mouseMove', x, y })
    },
    async click(selector, modifiers = []) {
      const point = await centerOf(selector)
      await input({ type: 'mouseMove', ...point, modifiers })
      await input({ type: 'mouseDown', ...point, button: 'left', clickCount: 1, modifiers })
      await input({ type: 'mouseUp', ...point, button: 'left', clickCount: 1, modifiers })
    },
    async drag(from, to, modifiers = []) {
      await viewFollowsPanel()
      await input({ type: 'mouseMove', ...from, modifiers })
      await input({ type: 'mouseDown', ...from, button: 'left', clickCount: 1, modifiers })
      for (let step = 1; step <= 10; step++) {
        await input({
          type: 'mouseMove',
          x: Math.round(from.x + ((to.x - from.x) * step) / 10),
          y: Math.round(from.y + ((to.y - from.y) * step) / 10),
          button: 'left',
          modifiers
        })
      }
      await input({ type: 'mouseUp', ...to, button: 'left', clickCount: 1, modifiers })
    },
    async key(keyCode, modifiers = []) {
      await input({ type: 'keyDown', keyCode, modifiers })
      await input({ type: 'keyUp', keyCode, modifiers })
    },
    scroll: (y) => input({ type: 'mouseWheel', x: 1, y: 1, deltaY: -y })
  }
}

export type Sides = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>

export function sides(element: Locator): Promise<Sides> {
  return element.evaluate((node) => {
    const { left, right, top, bottom } = node.getBoundingClientRect()
    return { left, right, top, bottom }
  })
}

export function sendEvent(app: ElectronApplication, event: MolyEvent): Promise<void> {
  return app.evaluate(({ BrowserWindow }, sent) => {
    BrowserWindow.getAllWindows()[0].webContents.send('moly:event', sent)
  }, event)
}

export async function openFixture(seed?: Parameters<typeof launch>[0]): Promise<FixtureRun> {
  const launched = await launch(seed)
  let server: ViteDevServer | undefined
  const cleanup = async (): Promise<void> => {
    try {
      await server?.close()
    } finally {
      await close(launched)
    }
  }
  try {
    await cp(resolve('tests/fixtures/frontend-app'), launched.repo, { recursive: true })
    const env = fixtureGitEnv(launched.dir)
    await runGit(env, launched.repo, 'add', '.')
    await runGit(env, launched.repo, 'commit', '-m', 'Frontend fixture')
    const { task, session } = await launched.page.evaluate(async (repoPath) => {
      const state = await window.moly.getState()
      const project = await window.moly.addProject({ repoPath, spaceId: state.spaces[0].id })
      return window.moly.createTask({
        projectId: project.id,
        title: 'Frontend fixture',
        agent: 'claude'
      })
    }, launched.repo)
    const worktree = task.worktreePath
    await symlink(resolve('node_modules'), join(worktree, 'node_modules'), 'dir')
    server = await createServer({
      root: worktree,
      cacheDir: join(launched.dir, 'vite-cache'),
      server: { host: '127.0.0.1', port: 0 }
    })
    await server.listen()
    const address = server.httpServer?.address()
    if (!address || typeof address === 'string') throw new Error('Missing fixture port')
    const url = `http://127.0.0.1:${address.port}/`
    await launched.page.evaluate(() => window.moly.updateSettings({ previewWidth: 640 }))
    await openSpace(launched.page, 'Default')
    await launched.page.evaluate(
      async ({ sessionId, url }) => {
        await window.moly.navigatePreview(sessionId, url)
      },
      { sessionId: session.id, url }
    )
    let contentsId: number | undefined
    await expect
      .poll(async () => {
        contentsId = await launched.app.evaluate(
          ({ webContents }, url) =>
            webContents.getAllWebContents().find((wc) => wc.getURL() === url)?.id,
          url
        )
        return contentsId
      })
      .toBeDefined()
    if (contentsId === undefined) throw new Error('Missing fixture preview')
    const preview = previewHandle(launched, contentsId)
    await expect(launched.page.getByRole('region', { name: 'Preview', exact: true })).toBeVisible()
    await expect
      .poll(() => preview.eval('!!document.querySelector(\'[data-testid="page"]\')'))
      .toBe(true)
    return {
      launched,
      taskId: task.id,
      sessionId: session.id,
      worktree,
      url,
      preview,
      close: cleanup
    }
  } catch (error) {
    await cleanup()
    throw error
  }
}

export interface Jpeg {
  width: number
  height: number
  outlinePixels: number
  drawnPixels: number
}

export interface Crop {
  rect: { x: number; y: number; width: number; height: number }
  image: { width: number; height: number }
}

// Image methods are own properties of each image, so the capture itself is wrapped: every image
// derived from it records its size and its overlay-coloured pixels when it is encoded, and every
// crop records its rectangle. The function runs in the main process, so it uses nothing outside it.
export const RECORD_JPEGS = ({
  webContents
}: Pick<typeof import('electron'), 'webContents'>): void => {
  const seen: Jpeg[] = []
  const crops: Crop[] = []
  Object.assign(globalThis, { moly_jpegs: seen, moly_crops: crops })
  const near = (value: number, expected: number, tolerance: number): boolean =>
    Math.abs(value - expected) <= tolerance
  const wrap = (image: NativeImage): NativeImage =>
    new Proxy(image, {
      get(target, name) {
        const member = Reflect.get(target, name)
        if (typeof member !== 'function') return member
        return (...args: unknown[]) => {
          if (name === 'toJPEG') {
            const { width, height } = target.getSize()
            const bitmap = target.toBitmap()
            let outlinePixels = 0
            let drawnPixels = 0
            for (let at = 0; at + 3 < bitmap.length; at += 4) {
              const [blue, green, red] = [bitmap[at], bitmap[at + 1], bitmap[at + 2]]
              if (near(red, 47, 12) && near(green, 107, 12) && near(blue, 220, 12)) outlinePixels++
              if (near(red, 229, 40) && near(green, 72, 40) && near(blue, 77, 40)) drawnPixels++
            }
            seen.push({ width, height, outlinePixels, drawnPixels })
          }
          if (name === 'crop') {
            const { width, height } = target.getSize()
            crops.push({ rect: args[0] as Crop['rect'], image: { width, height } })
          }
          const result = member.apply(target, args)
          return name === 'crop' || name === 'resize' ? wrap(result) : result
        }
      }
    })
  const proto = Object.getPrototypeOf(webContents.getAllWebContents()[0])
  const capturePage = proto.capturePage
  proto.capturePage = async function capture(this: unknown, ...args: unknown[]) {
    return wrap(await capturePage.apply(this, args))
  }
}

export function jpegs(fixture: FixtureRun): Promise<Jpeg[]> {
  return fixture.launched.app.evaluate(() =>
    (globalThis as unknown as { moly_jpegs: Jpeg[] }).moly_jpegs.slice()
  )
}

export function crops(fixture: FixtureRun): Promise<Crop[]> {
  return fixture.launched.app.evaluate(() =>
    (globalThis as unknown as { moly_crops: Crop[] }).moly_crops.slice()
  )
}
