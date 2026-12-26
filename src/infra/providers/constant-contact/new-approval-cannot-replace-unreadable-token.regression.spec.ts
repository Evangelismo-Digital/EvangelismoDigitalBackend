/**
 * Regression — approving the app again could not fix an unreadable stored token.
 *
 * What broke: with a new CTCT_TOKEN_ENCRYPTION_KEY the stored token cannot be
 * opened. The runbook says to run `ctct:auth`, but the script took "unreadable"
 * for "nothing stored", tried to INSERT, lost to the existing row and gave up —
 * so the documented recovery path was the one case that never worked.
 *
 * Defect: CTCT-SIGNUP-4 (found in review, 2026-12-26).
 */
import { describe, expect, it } from 'vitest'
import { isErr } from '@common/utils/result'
import { InMemoryConstantContactCredentialRepository } from '@modules/marketing/repositories/in-memory-constant-contact-credential.repository'
import { EncryptedTokenStore } from './encrypted-token-store'

const tokens = { refreshToken: 'rt-old', access: null, renewedAt: null }

describe('approving the app after the encryption key changed', () => {
  it('replaces the token that can no longer be opened', async () => {
    const repository = new InMemoryConstantContactCredentialRepository()
    await new EncryptedTokenStore(repository, Buffer.alloc(32, 1)).save(tokens, null)
    const withNewKey = new EncryptedTokenStore(repository, Buffer.alloc(32, 2))

    expect(await withNewKey.authorize('rt-new')).toEqual({ success: true, value: undefined })

    expect(await withNewKey.load()).toMatchObject({ value: { refreshToken: 'rt-new' } })
  })

  it('still never replaces an unreadable token by itself during normal saves', async () => {
    const repository = new InMemoryConstantContactCredentialRepository()
    await new EncryptedTokenStore(repository, Buffer.alloc(32, 1)).save(tokens, null)
    const withNewKey = new EncryptedTokenStore(repository, Buffer.alloc(32, 2))

    const loaded = await withNewKey.load()
    expect(isErr(loaded) && loaded.error.reason).toBe('token_store_unreadable')
    expect(await withNewKey.save(tokens, null)).toEqual({ success: true, value: null })
  })
})
