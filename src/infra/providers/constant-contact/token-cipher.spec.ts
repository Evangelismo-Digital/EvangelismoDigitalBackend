import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { decryptSecret, encryptSecret } from './token-cipher'

const KEY = Buffer.alloc(32, 1)
const OTHER_KEY = Buffer.alloc(32, 2)
const AAD = 'constant-contact:default'

describe('token cipher (AES-256-GCM)', () => {
  it('round-trips any secret (property)', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1 }), (secret) => {
        expect(decryptSecret(encryptSecret(secret, KEY, AAD), KEY, AAD)).toBe(secret)
      }),
    )
  })

  it('never stores the plaintext and uses a fresh 12-byte IV each time', () => {
    const a = encryptSecret('refresh-token-value', KEY, AAD)
    const b = encryptSecret('refresh-token-value', KEY, AAD)

    expect(a.ciphertext).not.toContain('refresh-token-value')
    expect(Buffer.from(a.iv, 'base64')).toHaveLength(12)
    expect(a.iv).not.toBe(b.iv)
    expect(a.ciphertext).not.toBe(b.ciphertext)
  })

  it('refuses a tampered ciphertext', () => {
    const sealed = encryptSecret('refresh-token-value', KEY, AAD)
    const bytes = Buffer.from(sealed.ciphertext, 'base64')
    bytes[0] ^= 0xff

    expect(() => decryptSecret({ ...sealed, ciphertext: bytes.toString('base64') }, KEY, AAD)).toThrow()
  })

  it('refuses the wrong key', () => {
    const sealed = encryptSecret('refresh-token-value', KEY, AAD)
    expect(() => decryptSecret(sealed, OTHER_KEY, AAD)).toThrow()
  })

  it('refuses a ciphertext moved to another row (bound by associated data)', () => {
    const sealed = encryptSecret('refresh-token-value', KEY, AAD)
    expect(() => decryptSecret(sealed, KEY, 'constant-contact:other')).toThrow()
  })

  it('never puts the secret in the error it throws', () => {
    const sealed = encryptSecret('refresh-token-value', KEY, AAD)
    try {
      decryptSecret(sealed, OTHER_KEY, AAD)
      expect.unreachable()
    } catch (error) {
      expect(String(error)).not.toContain('refresh-token-value')
    }
  })

  it('refuses a truncated authentication tag', () => {
    const sealed = encryptSecret('refresh-token-value', KEY, AAD)
    const shortTag = Buffer.from(sealed.authTag, 'base64').subarray(0, 4).toString('base64')

    expect(() => decryptSecret({ ...sealed, authTag: shortTag }, KEY, AAD)).toThrow()
  })
})
