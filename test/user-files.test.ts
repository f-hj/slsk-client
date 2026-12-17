import assert from 'assert'
import { SlskClient, type UserFile } from '../src/index'
import connectClient from './connect-client'
import MockServer, { type LoginEvent } from './mock-server'
import MockDefaultPeer, { type MockSharedFile } from './mock-default-peer'

describe('getUserFiles', () => {
  const serverAddress = { host: '127.0.0.1', port: 2249 }
  const peerAddress = { host: '127.0.0.1', port: 4255 }
  const incomingPort = 2299

  const peerName = 'alice'
  const shared: MockSharedFile[] = [
    {
      folder: 'music\\Album',
      name: '01 - song.mp3',
      size: 1234,
      attribs: { 0: 320, 1: 245 }
    },
    {
      folder: 'music\\live',
      name: 'encore.flac',
      size: 6 * 1024 * 1024 * 1024 // bigger than 4 GiB
    }
  ]

  let client: SlskClient
  let mockServer: MockServer
  let mockPeer: MockDefaultPeer

  before(async () => {
    mockServer = new MockServer(serverAddress)
    mockServer
      .on('login', (login: LoginEvent) => mockServer.loginSuccess(login.client))
      .on('get-peer-address', evt =>
        mockServer.returnPeerAddress(
          evt.client,
          evt.user,
          peerAddress.host,
          // the slsk server answers port 0 for a user that is not connected
          evt.user === peerName ? peerAddress.port : 0
        ))

    mockPeer = new MockDefaultPeer(peerAddress, { sharedFiles: shared })

    client = await connectClient({
      user: 'me',
      pass: 'secret',
      host: serverAddress.host,
      port: serverAddress.port,
      incomingPort
    })
  })

  after(() => {
    if (client) client.destroy()
    mockPeer.destroy()
    mockServer.destroy()
  })

  it('asks a peer for the files it shares', async () => {
    const asked = new Promise<void>(resolve => mockPeer.once('shared-file-list-request', resolve))

    const received = await client.getUserFiles(peerName)

    await asked
    assert.deepStrictEqual(received, [
      {
        user: peerName,
        file: 'music\\Album\\01 - song.mp3',
        size: 1234,
        attribs: { 0: 320, 1: 245 }
      },
      {
        user: peerName,
        file: 'music\\live\\encore.flac',
        size: 6 * 1024 * 1024 * 1024,
        attribs: {}
      }
    ] satisfies UserFile[])
  })

  it('rejects when the peer never answers', async () => {
    const silent = new MockDefaultPeer({ host: '127.0.0.1', port: 4256 })
    const silentServer = new MockServer({ host: '127.0.0.1', port: 2250 })
    silentServer
      .on('login', (login: LoginEvent) => silentServer.loginSuccess(login.client))
      .on('get-peer-address', evt =>
        silentServer.returnPeerAddress(evt.client, evt.user, '127.0.0.1', 4256))

    const other = await connectClient({
      user: 'me',
      pass: 'secret',
      host: '127.0.0.1',
      port: 2250,
      incomingPort: 2293
    })

    try {
      await assert.rejects(other.getUserFiles('bob', 200), {
        message: 'SharedFileList timed out for bob'
      })
    } finally {
      other.destroy()
      silent.destroy()
      silentServer.destroy()
    }
  })
})
