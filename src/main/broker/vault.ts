import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BrokerError } from '../../shared/broker.ts'

export interface Cipher {
  available: () => Promise<boolean>
  encrypt: (value: string) => Promise<Buffer>
  decrypt: (value: Buffer) => Promise<string>
}
export interface Credentials {
  appKey: string
  secretKey: string
  token?: string
  expiresAt?: string
}

/** Only the Electron main process holds the cipher and credential file. */
export class BrokerVault {
  credentials?: Credentials
  available = false
  private pending = Promise.resolve()
  private directory: string
  private cipher: Cipher
  constructor(directory: string, cipher: Cipher) {
    this.directory = directory
    this.cipher = cipher
  }

  async load() {
    this.available = await this.cipher.available()
    let bytes: Buffer
    try {
      bytes = await readFile(join(this.directory, 'credentials.enc'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    if (!this.available)
      throw new BrokerError(
        'SECURE_STORAGE_UNAVAILABLE',
        '보안 저장소를 잠금 해제한 후 앱을 다시 실행해 주세요.',
      )
    try {
      const value = JSON.parse(await this.cipher.decrypt(bytes))
      if (!value || typeof value !== 'object') throw new Error('invalid')
      const credentials = value.version === 2 ? value.credentials : value.profiles?.real
      if (
        credentials &&
        (typeof credentials.appKey !== 'string' ||
          typeof credentials.secretKey !== 'string' ||
          !credentials.appKey ||
          !credentials.secretKey)
      )
        throw new Error('invalid')
      this.credentials = credentials
    } catch {
      throw new BrokerError(
        'CREDENTIALS_LOCKED',
        '저장된 키를 읽지 못했습니다. 보안 저장소 접근 권한을 확인해 주세요.',
      )
    }
    // Upgrade existing installations, retaining only their real-account credentials.
    await this.save()
  }

  save() {
    const payload = JSON.stringify({ version: 2, credentials: this.credentials })
    const operation = this.pending.then(async () => {
      if (!(await this.cipher.available()))
        throw new BrokerError(
          'SECURE_STORAGE_UNAVAILABLE',
          '안전한 키 저장소를 사용할 수 없습니다. OS 보안 저장소를 활성화해 주세요.',
        )
      const bytes = await this.cipher.encrypt(payload)
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      const temporary = join(this.directory, 'credentials.enc.tmp')
      await writeFile(temporary, bytes, { mode: 0o600 })
      await rename(temporary, join(this.directory, 'credentials.enc'))
    })
    this.pending = operation.catch(() => {})
    return operation
  }

  async flush() {
    await this.pending
  }
}
