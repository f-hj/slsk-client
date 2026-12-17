import EventEmitter from 'events'
import net from 'net'
import zlib from 'zlib'
import createDebug from 'debug'
import Messages from '../src/utils/messages'
import Message from '../src/utils/message'
import { parseFileSearchResult, type FileSearchResult } from '../src/peer/default-peer/messages'
import type { ServerAddress } from '../src/types'

const debug = createDebug('slsk:mock:peer:default')

/** UserInfoResponse (16), as a real peer puts it on the wire */
function userInfoResponse (info: MockUserInfo): Buffer {
  const msg = new Message()
    .int32(16)
    .str(info.description)

  if (info.picture) {
    msg.int8(1)
    msg.int32(info.picture.length)
    msg.writeBuffer(info.picture)
  } else {
    msg.int8(0)
  }

  msg
    .int32(info.uploadSlots)
    .int32(info.queueSize)
    .int8(info.slotsFree ? 1 : 0)

  if (info.uploadPermitted !== undefined) msg.int32(info.uploadPermitted)

  return msg.getBuff()
}

/** SharedFileListResponse (5), as a real peer puts it on the wire */
function sharedFileListResponse (files: MockSharedFile[]): Buffer {
  const folders = new Map<string, MockSharedFile[]>()
  for (const file of files) {
    const entries = folders.get(file.folder)
    if (entries) entries.push(file)
    else folders.set(file.folder, [file])
  }

  const payload = new Message().int32(folders.size)
  folders.forEach((entries, folder) => {
    payload.str(folder).int32(entries.length)
    entries.forEach(file => {
      const dot = file.name.lastIndexOf('.')
      const extension = file.extension ?? (dot > 0 ? file.name.substring(dot + 1) : '')
      const attribs = file.attribs ?? {}

      payload
        .int8(1) // file code
        .str(file.name)
        .int64(file.size)
        .str(extension)
      const codes = Object.keys(attribs).map(Number)
      payload.int32(codes.length)
      codes.forEach(code => {
        payload.int32(code).int32(attribs[code])
      })
    })
  })
  payload.int32(0) // unknown
  payload.int32(0) // private folders

  return new Message()
    .int32(5)
    .writeBuffer(zlib.deflateSync(payload.data))
    .getBuff()
}

export interface MockDefaultPeerEvents {
  'file-search-result': [result: FileSearchResult]
  /** The client asked what this peer tells about itself */
  'user-info-request': []
  /** The client asked for the files this peer shares */
  'shared-file-list-request': []
}

/** A file a mock peer announces in its SharedFileListResponse */
export interface MockSharedFile {
  folder: string
  name: string
  size: number
  extension?: string
  attribs?: Record<number, number>
}

/** Info a mock peer answers with, written by hand so the parser is checked against real bytes */
export interface MockUserInfo {
  description: string
  picture?: Buffer
  uploadSlots: number
  queueSize: number
  slotsFree: boolean
  uploadPermitted?: number
}

export interface MockDefaultPeerOptions {
  /** Answered to a UserInfoRequest, nothing is answered when unset */
  userInfo?: MockUserInfo
  /** Answered to a SharedFileListRequest, nothing is answered when unset */
  sharedFiles?: MockSharedFile[]
}

export default class MockDefaultPeer extends EventEmitter<MockDefaultPeerEvents> {
  private server: net.Server

  constructor (address: ServerAddress, readonly options: MockDefaultPeerOptions = {}) {
    super()

    this.server = net.createServer(client => {
      debug('Peer connected')
      const msgs = new Messages()

      client.on('data', data => {
        msgs.write(data)
      })

      msgs.on('message', (msg: Message) => {
        const size = msg.int32()
        if (size < 4) return
        const code = msg.int32()
        switch (code) {
          case 4: {
            debug('recv SharedFileListRequest')
            this.emit('shared-file-list-request')
            const files = this.options.sharedFiles
            if (files) client.write(sharedFileListResponse(files))
            break
          }
          case 9: {
            debug('recv FileSearchResult')
            const content = msg.data.subarray(msg.pointer, size + 4)
            zlib.unzip(content, (err, buffer) => {
              if (err) {
                debug(err)
                return
              }

              this.emit('file-search-result', parseFileSearchResult(buffer))
            })
            break
          }
          case 15: {
            debug('recv UserInfoRequest')
            this.emit('user-info-request')
            const info = this.options.userInfo
            if (info) client.write(userInfoResponse(info))
            break
          }
          default: {
            debug(`unknown default peer message code: ${code}`)
          }
        }
      })
    })

    this.server.on('error', (err: NodeJS.ErrnoException) => {
      debug(`Error ${err.code}`)
    })

    this.server.listen(address.port, address.host, () => {
      debug(`MockDefaultPeer bound on ${address.host}:${address.port}`)
    })
  }

  destroy (): void {
    this.server.close()
  }
}
