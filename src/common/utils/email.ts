import z from 'zod'

/**
 * What this system accepts as an e-mail address, and how it normalises one.
 *
 * It lives in `core` rather than under `http/schemas` because it is not a
 * property of the HTTP layer: `AuthenticateUserUseCase` uses it to decide
 * whether a login string is an address or a username, and `ForgotPasswordUseCase`
 * uses it to reject a malformed address before touching the repository. Both are
 * domain decisions, and reaching into `@http/schemas` for them made two
 * use-cases depend on the transport — an inward-pointing dependency inverted.
 *
 * The HTTP request schemas import it from here too, which is the direction the
 * architecture expects: outer layers depend on the core, never the reverse.
 */
/** RFC 5321: at most 64 characters before the `@`, and 254 in all. */
const MAX_LOCAL_PART = 64
const MAX_ADDRESS = 254

/**
 * Zod's address syntax plus the lengths RFC 5321 allows. Longer addresses pass a
 * syntax check yet no mail server delivers to them — an account registered with
 * one could never receive its password-reset e-mail. Reported as the usual
 * invalid-e-mail issue, so the message is the same as for any malformed address.
 */
export const emailSchema = z
  .email()
  .superRefine((email, ctx) => {
    if (email.length > MAX_ADDRESS || email.indexOf('@') > MAX_LOCAL_PART) {
      ctx.addIssue({ code: 'invalid_format', format: 'email', input: email })
    }
  })
  .transform((email) => email.toLowerCase())
