/**
 * Opt-in at-rest encryption for connection passwords.
 *
 * The config database is a plain SQLite file, so a password stored as-is is
 * readable by anything with the file. When `DIENT_MASTER_PASSPHRASE` is set,
 * passwords are sealed with AES-256-GCM (key derived with scrypt) before they
 * reach the store and opened again when a driver resolves the connection.
 *
 * Format: `dient:v1:<salt>:<iv>:<tag>:<ciphertext>`, all base64url. A value
 * without the prefix is treated as legacy plaintext, so existing configs keep
 * working and users opt in simply by exporting the passphrase.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync, timingSafeEqual } from "node:crypto"

export const SECRET_PREFIX = "dient:v1:"
const ALGORITHM = "aes-256-gcm"
const KEY_LENGTH = 32
const SALT_LENGTH = 16
const IV_LENGTH = 12

export class SecretError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SecretError"
  }
}

export const isSealedSecret = (value: string): boolean => value.startsWith(SECRET_PREFIX)

const deriveKey = (passphrase: string, salt: Buffer): Buffer => scryptSync(passphrase, salt, KEY_LENGTH)

/** Encrypt one secret; the output is safe to store as text. */
export const sealSecret = (plain: string, passphrase: string): string => {
  if (passphrase === "") throw new SecretError("master passphrase is empty")
  const salt = randomBytes(SALT_LENGTH)
  const iv = randomBytes(IV_LENGTH)
  const cipher = createCipheriv(ALGORITHM, deriveKey(passphrase, salt), iv)
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return (
    SECRET_PREFIX +
    [salt.toString("base64url"), iv.toString("base64url"), tag.toString("base64url"), ciphertext.toString("base64url")].join(
      ":"
    )
  )
}

/** Decrypt a sealed secret. Throws `SecretError` on a wrong passphrase or tampering. */
export const openSecret = (sealed: string, passphrase: string): string => {
  if (!isSealedSecret(sealed)) throw new SecretError("value is not encrypted")
  const [saltText, ivText, tagText, dataText] = sealed.slice(SECRET_PREFIX.length).split(":")
  if (!saltText || !ivText || !tagText || dataText === undefined) {
    throw new SecretError("encrypted value is malformed")
  }

  const salt = Buffer.from(saltText, "base64url")
  const iv = Buffer.from(ivText, "base64url")
  const tag = Buffer.from(tagText, "base64url")
  const data = Buffer.from(dataText, "base64url")

  try {
    const decipher = createDecipheriv(ALGORITHM, deriveKey(passphrase, salt), iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8")
  } catch {
    throw new SecretError("could not decrypt the secret — wrong passphrase or corrupted config")
  }
}

/** The opt-in passphrase, or `undefined` when encryption is off. */
export const masterPassphrase = (env: NodeJS.ProcessEnv = process.env): string | undefined => {
  const value = env.DIENT_MASTER_PASSPHRASE
  return value === undefined || value === "" ? undefined : value
}

/**
 * Store-side helper: seal a plaintext secret when encryption is enabled.
 * Already-sealed values are passed through unchanged, so re-saving a connection
 * never double-encrypts.
 */
export const sealIfEnabled = (value: string | undefined, passphrase = masterPassphrase()): string | undefined => {
  if (value === undefined || passphrase === undefined) return value
  if (isSealedSecret(value)) return value
  return sealSecret(value, passphrase)
}

/** Resolve-side helper: open a stored secret when the passphrase is available. */
export const openIfSealed = (value: string | undefined, passphrase = masterPassphrase()): string | undefined => {
  if (value === undefined || !isSealedSecret(value)) return value
  if (passphrase === undefined) {
    throw new SecretError(
      "this connection's password is encrypted — set DIENT_MASTER_PASSPHRASE to unlock it"
    )
  }
  return openSecret(value, passphrase)
}

/** Constant-time comparison for tests/tools that compare sealed payloads. */
export const sealedEquals = (a: string, b: string): boolean => {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}
