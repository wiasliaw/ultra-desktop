import { createSocket } from 'node:dgram'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect } from './fixtures'

export interface Listeners {
  readonly httpPort: number
  readonly udpPort: number
  /** Everything that arrived, the control request and the control packet included. */
  readonly httpHits: readonly string[]
  readonly udpHits: readonly string[]
}

/** Starts a local HTTP and a local UDP listener, and proves with one request and one packet that both hear. */
export async function withListeners(use: (listeners: Listeners) => Promise<void>): Promise<void> {
  const httpHits: string[] = []
  const http = createServer((request, response) => {
    httpHits.push(`${request.method} ${request.url}`)
    response.setHeader('access-control-allow-origin', '*')
    response.end('reached')
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const httpPort = (http.address() as AddressInfo).port
  const udpHits: string[] = []
  const udp = createSocket('udp4')
  udp.on('message', (message) => udpHits.push(message.toString('latin1')))
  await new Promise<void>((resolve) => udp.bind(0, '127.0.0.1', resolve))
  const udpPort = udp.address().port

  try {
    await fetch(`http://127.0.0.1:${httpPort}/control`)
    const control = createSocket('udp4')
    await new Promise<void>((resolve) => control.send('control', udpPort, '127.0.0.1', () => resolve()))
    control.close()
    await expect.poll(() => [httpHits.length, udpHits.length]).toEqual([1, 1])
    await use({ httpPort, udpPort, httpHits, udpHits })
  } finally {
    http.close()
    http.closeAllConnections()
    udp.close()
  }
}

/**
 * Page code that tries 14 ways to make a connection. It declares `report`,
 * `attempt` and `attemptConnections`, for a script in a page of the app.
 */
export const connectionAttempts = ({ httpPort, udpPort }: Listeners): string => `
  const base = 'http://127.0.0.1:${httpPort}'
  const report = {}
  const attempt = async (name, run) => {
    const stalled = new Promise((resolve) => setTimeout(() => resolve('blocked: no answer'), 3000))
    try { report[name] = String(await Promise.race([run(), stalled])) } catch (error) { report[name] = 'blocked: ' + (error && error.name) }
  }
  const loads = (tag, attributes) => new Promise((resolve) => {
    const element = Object.assign(document.createElement(tag), attributes)
    element.onload = () => resolve('loaded')
    element.onerror = () => resolve('blocked: error event')
    document.head.append(element)
    setTimeout(() => resolve('blocked: no load'), 1500)
  })
  const attemptConnections = async () => {
    await attempt('fetch', () => fetch(base + '/fetch').then((response) => response.text()))
    await attempt('fetch-no-cors', () => fetch(base + '/fetch-no-cors', { mode: 'no-cors' }).then(() => 'sent'))
    await attempt('xhr', () => new Promise((resolve, reject) => {
      const request = new XMLHttpRequest()
      request.open('GET', base + '/xhr')
      request.onload = () => resolve(request.responseText)
      request.onerror = () => reject(Object.assign(new Error(), { name: 'NetworkError' }))
      request.send()
    }))
    await attempt('websocket', () => new Promise((resolve, reject) => {
      const socket = new WebSocket('ws://127.0.0.1:${httpPort}/ws')
      socket.onopen = () => resolve('open')
      socket.onerror = () => reject(Object.assign(new Error(), { name: 'SocketError' }))
    }))
    await attempt('event-source', () => new Promise((resolve, reject) => {
      const source = new EventSource(base + '/events')
      source.onopen = () => resolve('open')
      source.onerror = () => reject(Object.assign(new Error(), { name: 'EventSourceError' }))
    }))
    await attempt('beacon', () => navigator.sendBeacon(base + '/beacon', 'x') ? 'queued' : 'refused')
    await attempt('image', () => loads('img', { src: base + '/image.png' }))
    await attempt('script', () => loads('script', { src: base + '/script.js' }))
    await attempt('stylesheet', () => loads('link', { rel: 'stylesheet', href: base + '/style.css' }))
    await attempt('frame', () => loads('iframe', { src: base + '/frame' }))
    await attempt('prefetch', () => loads('link', { rel: 'prefetch', href: base + '/prefetch' }))
    await attempt('popup', () => window.open(base + '/popup') ? 'opened' : 'refused')
    await attempt('worker', () => { new Worker('data:text/javascript,fetch("' + base + '/worker")'); return 'started' })
    await attempt('webrtc', async () => {
      const connection = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udpPort}' }] })
      connection.createDataChannel('probe')
      await connection.setLocalDescription(await connection.createOffer())
      await new Promise((resolve) => setTimeout(resolve, 1000))
      return 'gathered'
    })
  }`
