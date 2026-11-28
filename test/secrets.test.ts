/**
 * Opt-in password encryption: AES-256-GCM round trips, wrong-passphrase and
 * tamper failures, and the plaintext-passthrough helpers used by the store.
 */
import { describe, expect, test } from "bun:test"
import {
  SECRET_PREFIX,
  isSealedSecret,
  masterPassphrase,
  openIfSealed,
  openSecret,
  sealIfEnabled,
  sealSecret,
  SecretError,
} from "@/config/secrets"

const PASS = "correct horse battery staple"

describe("sealSecret/openSecret", () => {
  test("round trips text and unicode", () => {
    const sealed = sealSecret("hunter2", PASS)
    expect(isSealedSecret(sealed)).toBe(true)
    expect(sealed.startsWith(SECRET_PREFIX)).toBe(true)
    expect(sealed).not.toContain("hunter2")
    expect(openSecret(sealed, PASS)).toBe("hunter2")

    const unicode = "pässwörd 🔐"
    expect(openSecret(sealSecret(unicode, PASS), PASS)).toBe(unicode)
  })

  test("the same plaintext seals differently every time", () => {
    expect(sealSecret("same", PASS)).not.toBe(sealSecret("same", PASS))
  })

  test("a wrong passphrase fails cleanly", () => {
    const sealed = sealSecret("secret", PASS)
    expect(() => openSecret(sealed, "wrong")).toThrow(SecretError)
    expect(() => openSecret(sealed, "wrong")).toThrow(/wrong passphrase or corrupted/)
  })

  test("tampered ciphertext fails authentication", () => {
    const sealed = sealSecret("secret", PASS)
    const [prefix, salt, iv, tag, data] = sealed.split(":")
    const flipped = data!.slice(0, -2) + (data!.endsWith("A") ? "BB" : "AA")
    expect(() => openSecret([prefix, salt, iv, tag, flipped].join(":"), PASS)).toThrow(SecretError)
  })

  test("plaintext and malformed values are rejected", () => {
    expect(() => openSecret("hunter2", PASS)).toThrow(/not encrypted/)
    expect(() => openSecret(`${SECRET_PREFIX}garbage`, PASS)).toThrow(/malformed/)
  })

  test("an empty passphrase cannot seal", () => {
    expect(() => sealSecret("x", "")).toThrow(/empty/)
  })
})

describe("opt-in helpers", () => {
  test("sealIfEnabled is a no-op without a passphrase", () => {
    expect(sealIfEnabled("hunter2", undefined)).toBe("hunter2")
    expect(sealIfEnabled(undefined, PASS)).toBeUndefined()
  })

  test("sealIfEnabled encrypts once and passes sealed values through", () => {
    const sealed = sealIfEnabled("hunter2", PASS)!
    expect(isSealedSecret(sealed)).toBe(true)
    expect(sealIfEnabled(sealed, PASS)).toBe(sealed)
  })

  test("openIfSealed leaves plaintext alone and opens sealed values", () => {
    expect(openIfSealed("hunter2", PASS)).toBe("hunter2")
    expect(openIfSealed(undefined, PASS)).toBeUndefined()
    expect(openIfSealed(sealSecret("hunter2", PASS), PASS)).toBe("hunter2")
  })

  test("a sealed value without a passphrase names the environment variable", () => {
    const sealed = sealSecret("hunter2", PASS)
    expect(() => openIfSealed(sealed, undefined)).toThrow(/DIENT_MASTER_PASSPHRASE/)
  })

  test("masterPassphrase treats empty as disabled", () => {
    expect(masterPassphrase({})).toBeUndefined()
    expect(masterPassphrase({ DIENT_MASTER_PASSPHRASE: "" })).toBeUndefined()
    expect(masterPassphrase({ DIENT_MASTER_PASSPHRASE: PASS })).toBe(PASS)
  })
})
