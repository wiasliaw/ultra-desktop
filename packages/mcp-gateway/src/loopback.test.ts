import { Server } from 'node:net'
import { expect, it, onTestFinished, vi } from 'vitest'
import { startLoopbackReceiver } from './loopback.ts'

async function startReceiver() {
  const listen = vi.spyOn(Server.prototype, 'listen')
  const receiver = await startLoopbackReceiver('expected-state', new AbortController().signal)
  const server = listen.mock.contexts.at(-1) as Server
  listen.mockRestore()
  onTestFinished(() => receiver.close())
  const settled = vi.fn()
  void receiver.callback.then(settled)
  return { receiver, server, settled }
}

it('listens on 127.0.0.1 only', async () => {
  const { receiver, server } = await startReceiver()
  expect(server.address()).toMatchObject({ address: '127.0.0.1', port: Number(new URL(receiver.redirectUrl).port) })
})

it.each([
  ['a wrong state', '?code=other&state=wrong', 400],
  ['no state', '?code=other', 400],
  ['an error and a wrong state', '?error=access_denied&state=wrong', 400]
])('refuses a callback with %s and keeps waiting', async (_, query, status) => {
  const { receiver, settled } = await startReceiver()

  expect((await fetch(`${receiver.redirectUrl}${query}`)).status).toBe(status)
  expect(settled).not.toHaveBeenCalled()

  await fetch(`${receiver.redirectUrl}?code=mine&state=expected-state`)
  expect(await receiver.callback).toEqual({ kind: 'code', code: 'mine', iss: undefined })
})

it('refuses another path or method, also with the right state', async () => {
  const { receiver, settled } = await startReceiver()
  const query = '?code=other&state=expected-state'

  expect((await fetch(`${receiver.redirectUrl}${query}`, { method: 'POST' })).status).toBe(404)
  expect((await fetch(`${new URL('/other', receiver.redirectUrl)}${query}`)).status).toBe(404)

  expect(settled).not.toHaveBeenCalled()
})

it.each([
  ['access_denied', 'denied'],
  ['server_error', 'error']
])('reports the error %s as %s', async (error, kind) => {
  const { receiver } = await startReceiver()
  await fetch(`${receiver.redirectUrl}?error=${error}&state=expected-state`)
  expect(await receiver.callback).toEqual({ kind })
})
