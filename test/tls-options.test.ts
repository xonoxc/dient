import { describe, expect, test } from "bun:test"
import { buildTlsOptions } from "@/drivers/tls"

const read = (path: string): string => `contents:${path}`

describe("buildTlsOptions", () => {
  test("returns undefined when TLS is off", () => {
    expect(buildTlsOptions({ tlsCa: "/ca.pem" }, read)).toBeUndefined()
    expect(buildTlsOptions({ tls: false, tlsCa: "/ca.pem" }, read)).toBeUndefined()
  })

  test("verification is on unless explicitly disabled", () => {
    expect(buildTlsOptions({ tls: true }, read)).toEqual({ rejectUnauthorized: true })
    expect(buildTlsOptions({ tls: true, tlsRejectUnauthorized: false }, read)).toEqual({
      rejectUnauthorized: false,
    })
  })

  test("reads the CA, certificate, and key files that are configured", () => {
    expect(
      buildTlsOptions(
        { tls: true, tlsCa: "/ca.pem", tlsCert: "/client.pem", tlsKey: "/client.key" },
        read
      )
    ).toEqual({
      ca: "contents:/ca.pem",
      cert: "contents:/client.pem",
      key: "contents:/client.key",
      rejectUnauthorized: true,
    })
  })

  test("omits blank paths rather than reading the empty string", () => {
    expect(buildTlsOptions({ tls: true, tlsCa: "", tlsCert: "" }, read)).toEqual({
      rejectUnauthorized: true,
    })
  })
})
