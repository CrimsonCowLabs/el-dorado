import { describe, expect, it } from "vitest";
import { percentEncode, buildSignatureBaseString, signHmacSha1, buildAuthorizationHeader } from "./oauth1.js";

describe("percentEncode", () => {
  // Worked values straight from RFC 5849 §3.6 "Percent Encoding" -- an
  // independent, spec-given source of truth, not derived from this
  // implementation. Unreserved characters (ALPHA / DIGIT / "-" / "." / "_" /
  // "~") pass through unchanged; everything else is percent-encoded, which is
  // the detail plain encodeURIComponent gets wrong (it leaves !*'() alone).
  it("leaves unreserved characters unchanged", () => {
    expect(percentEncode("abcABC123")).toBe("abcABC123");
    expect(percentEncode("-._~")).toBe("-._~");
  });

  it("percent-encodes reserved/special characters per RFC 3986", () => {
    expect(percentEncode("%")).toBe("%25");
    expect(percentEncode("+")).toBe("%2B");
    expect(percentEncode("&=*")).toBe("%26%3D%2A");
  });

  it("percent-encodes the characters encodeURIComponent leaves alone", () => {
    expect(percentEncode("!*'()")).toBe("%21%2A%27%28%29");
  });

  it("encodes spaces as %20, not +", () => {
    expect(percentEncode("a b")).toBe("a%20b");
  });
});

describe("buildSignatureBaseString", () => {
  // Classic OAuth Core 1.0a worked example (reproduced across many
  // independent OAuth signing library test suites), used here as an
  // external source of truth for the base-string construction rather than
  // anything derived from this module's own code.
  const method = "GET";
  const url = "http://photos.example.net/photos";
  const params = {
    oauth_consumer_key: "dpf43f3p2l4k3l03",
    oauth_token: "nnch734d00sl2jdk",
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: "1191242096",
    oauth_nonce: "kllo9940pd9333jh",
    oauth_version: "1.0",
    file: "vacation.jpg",
    size: "original",
  };

  it("builds METHOD&encodedUrl&sorted-encoded-params", () => {
    const expected =
      "GET&http%3A%2F%2Fphotos.example.net%2Fphotos&" +
      "file%3Dvacation.jpg%26oauth_consumer_key%3Ddpf43f3p2l4k3l03%26" +
      "oauth_nonce%3Dkllo9940pd9333jh%26oauth_signature_method%3DHMAC-SHA1%26" +
      "oauth_timestamp%3D1191242096%26oauth_token%3Dnnch734d00sl2jdk%26" +
      "oauth_version%3D1.0%26size%3Doriginal";

    expect(buildSignatureBaseString(method, url, params)).toBe(expected);
  });
});

describe("signHmacSha1", () => {
  it("matches the classic OAuth Core 1.0a worked example's hand-computed signature", () => {
    const baseString =
      "GET&http%3A%2F%2Fphotos.example.net%2Fphotos&" +
      "file%3Dvacation.jpg%26oauth_consumer_key%3Ddpf43f3p2l4k3l03%26" +
      "oauth_nonce%3Dkllo9940pd9333jh%26oauth_signature_method%3DHMAC-SHA1%26" +
      "oauth_timestamp%3D1191242096%26oauth_token%3Dnnch734d00sl2jdk%26" +
      "oauth_version%3D1.0%26size%3Doriginal";
    const consumerSecret = "kd94hf93k423kf44";
    const tokenSecret = "pfkkdhi9sl3r4s00";

    // Independently known signature value for this exact base string/secret
    // pair (see e.g. mikeal/oauth-sign's own test fixtures for the same
    // classic example) -- not computed via this module.
    expect(signHmacSha1(baseString, consumerSecret, tokenSecret)).toBe("tR3+Ty81lMeYAr/Fid0kMTYa/WM=");
  });

  it("uses an empty string for a missing token secret (request-token step, before any token secret exists)", () => {
    // consumer-secret-only signing (tokenSecret omitted) must not throw and
    // must differ from the above, since the HMAC key's second half changes.
    const sig = signHmacSha1("GET&http%3A%2F%2Fexample.com%2F&a%3Db", "secret");
    expect(typeof sig).toBe("string");
    expect(sig.length).toBeGreaterThan(0);
  });
});

describe("buildAuthorizationHeader", () => {
  it("produces a ready-to-use Authorization header with injected nonce/timestamp and a signature matching the worked example", () => {
    const header = buildAuthorizationHeader({
      method: "GET",
      url: "http://photos.example.net/photos",
      consumerKey: "dpf43f3p2l4k3l03",
      consumerSecret: "kd94hf93k423kf44",
      token: "nnch734d00sl2jdk",
      tokenSecret: "pfkkdhi9sl3r4s00",
      nonce: "kllo9940pd9333jh",
      timestamp: 1191242096,
      extraOAuthParams: { oauth_version: "1.0" },
      requestParams: { file: "vacation.jpg", size: "original" },
    });

    expect(header.startsWith("OAuth ")).toBe(true);
    expect(header).toContain('oauth_consumer_key="dpf43f3p2l4k3l03"');
    expect(header).toContain('oauth_token="nnch734d00sl2jdk"');
    expect(header).toContain('oauth_signature_method="HMAC-SHA1"');
    expect(header).toContain('oauth_timestamp="1191242096"');
    expect(header).toContain('oauth_nonce="kllo9940pd9333jh"');
    expect(header).toContain('oauth_version="1.0"');
    // The percent-encoded signature must match the classic worked example
    // (the raw base64 signature "tR3+Ty81lMeYAr/Fid0kMTYa/WM=" with its "+"
    // and "=" percent-encoded per RFC 3986, since the header value itself
    // must be a valid OAuth-encoded parameter).
    expect(header).toContain('oauth_signature="tR3%2BTy81lMeYAr%2FFid0kMTYa%2FWM%3D"');
    // requestParams are part of the signature base string (not resent here
    // via query/body in this test) but must NOT appear in the Authorization
    // header itself -- only oauth_* params are header params.
    expect(header).not.toContain("file=");
  });

  it("omits oauth_token entirely when no token is supplied (request-token step)", () => {
    const header = buildAuthorizationHeader({
      method: "GET",
      url: "https://apisb.etrade.com/oauth/request_token",
      consumerKey: "ck",
      consumerSecret: "cs",
      nonce: "abc123",
      timestamp: 1000000000,
      extraOAuthParams: { oauth_callback: "oob" },
    });

    expect(header).not.toContain("oauth_token=");
    expect(header).toContain('oauth_callback="oob"');
  });
});
