import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

/**
 * AES-256-GCM sealing for the Constant Contact refresh token at rest.
 *
 * `node:crypto` only — no new dependency. GCM authenticates as well as encrypts,
 * so a tampered or swapped row fails to open instead of yielding a wrong token.
 * The associated data binds a ciphertext to the row it was written for: copying
 * it to another credential row makes it undecryptable.
 */
export interface SealedSecret {
  ciphertext: string
  iv: string
  authTag: string
}

const ALGORITHM = 'aes-256-gcm'
/** NIST SP 800-38D's recommended IV length for GCM. */
const IV_BYTES = 12
/** Pinned on both sides: a decipher without it would accept a truncated (weaker) tag. */
const AUTH_TAG_BYTES = 16

export function encryptSecret(plaintext: string, key: Buffer, associatedData: string): SealedSecret {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES })
  cipher.setAAD(Buffer.from(associatedData, 'utf8'))

  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])

  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
  }
}

/** Throws on a wrong key, tampered data or mismatched associated data; the error never carries the secret. */
export function decryptSecret(sealed: SealedSecret, key: Buffer, associatedData: string): string {
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(sealed.iv, 'base64'), {
    authTagLength: AUTH_TAG_BYTES,
  })
  decipher.setAAD(Buffer.from(associatedData, 'utf8'))
  decipher.setAuthTag(Buffer.from(sealed.authTag, 'base64'))

  return Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, 'base64')), decipher.final()]).toString('utf8')
}
