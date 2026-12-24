import type { ClientRequest } from 'electron'
import { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor'

export const SILENCE_LIMIT_MS = 60_000

// electron-updater starts its own time limit on a 'socket' event, which Electron's requests never
// send, so a server that stops answering would hold up updates until the next launch.
export function limitUpdaterSilence(): void {
  const { createRequest } = ElectronHttpExecutor.prototype
  ElectronHttpExecutor.prototype.createRequest = function (options, callback) {
    const request = createRequest.call(this, options, callback)
    limitSilence(request)
    return request
  }
}

// Fails a request that brings nothing for the limit; a slow one that still brings data goes on.
export function limitSilence(request: Pick<ClientRequest, 'on' | 'emit' | 'abort'>): void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = (): void => clearTimeout(timer)
  const heard = (): void => {
    stop()
    timer = setTimeout(() => {
      request.emit('error', new Error('net::ERR_TIMED_OUT'))
      request.abort()
    }, SILENCE_LIMIT_MS)
  }
  heard()
  request.on('response', (response) => {
    heard()
    response.on('data', heard)
    response.on('end', stop)
    response.on('error', stop)
  })
  request.on('error', stop)
  // Not 'close': Electron sends it as soon as the request is written, before any answer.
  request.on('abort', stop)
}
