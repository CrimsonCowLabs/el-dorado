import { createHmac, randomBytes } from "node:crypto";

/**
 * Percent-encodes a string per RFC 3986 (the encoding OAuth 1.0a's signature
 * base string requires -- see RFC 5849 §3.6), which is stricter than
 * `encodeURIComponent`: it also encodes `! * ' ( )`, which
 * `encodeURIComponent` leaves untouched, and encodes space as `%20` rather
 * than leaving it to become `+` anywhere downstream. Every oauth_* value and
 * every request parameter that enters a signature base string or an
 * Authorization header must go through this, never plain
 * `encodeURIComponent`, or the signature a provider computes on their end
 * won't match ours.
 */
export function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!*'()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * Builds the OAuth 1.0a signature base string: `METHOD&encodedBaseUrl&encodedNormalizedParams`
 * (RFC 5849 §3.4.1). `params` is the full flat set of params to sign over --
 * both `oauth_*` params and any ordinary request params -- as plain
 * (unencoded) string values; this function percent-encodes each key/value,
 * sorts entries by encoded key then encoded value, and joins them as
 * `key=value` pairs with `&`. The base URL itself is also percent-encoded
 * (not just query-escaped) per the same RFC section.
 */
export function buildSignatureBaseString(method: string, url: string, params: Record<string, string>): string {
  const normalizedParams = Object.entries(params)
    .map(([key, value]) => [percentEncode(key), percentEncode(value)] as const)
    .sort(([ka, va], [kb, vb]) => (ka === kb ? (va < vb ? -1 : va > vb ? 1 : 0) : ka < kb ? -1 : 1))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  return `${method.toUpperCase()}&${percentEncode(url)}&${percentEncode(normalizedParams)}`;
}

/**
 * Signs a signature base string per RFC 5849 §3.4.2: HMAC-SHA1 keyed by
 * `percentEncode(consumerSecret) + "&" + percentEncode(tokenSecret)`, where
 * `tokenSecret` is the empty string (not omitted) when there is no token yet
 * -- the request-token step signs with only the consumer secret, but the
 * trailing `&` is still part of the key per spec. Returns the raw base64
 * signature (not yet percent-encoded for header use -- see
 * `buildAuthorizationHeader`).
 */
export function signHmacSha1(baseString: string, consumerSecret: string, tokenSecret = ""): string {
  const key = `${percentEncode(consumerSecret)}&${percentEncode(tokenSecret)}`;
  return createHmac("sha1", key).update(baseString).digest("base64");
}

export interface OAuth1SignOptions {
  method: string;
  url: string;
  consumerKey: string;
  consumerSecret: string;
  /** Present for every call except the request-token step, which has no token yet. */
  token?: string;
  tokenSecret?: string;
  /** Extra oauth_* params beyond the standard set (e.g. `oauth_callback: "oob"`, `oauth_verifier`). */
  extraOAuthParams?: Record<string, string>;
  /** Non-oauth request params (query/body) that must be part of the signature base
   * string per OAuth 1.0a, but never appear in the Authorization header itself.
   * E*TRADE's own OAuth endpoints take none of these -- everything they need travels
   * as an oauth_* param -- but this stays generic rather than assuming that forever. */
  requestParams?: Record<string, string>;
  /** Injectable for tests; defaults to fresh random hex bytes. */
  nonce?: string;
  /** Injectable for tests; defaults to the current time. */
  timestamp?: number;
}

/**
 * Builds a ready-to-use `Authorization: OAuth ...` header value for one
 * request, per RFC 5849's "Authorization Header" transmission (§3.5.1) --
 * the only transmission method E*TRADE's OAuth endpoints documented accept.
 * Computes the signature over the standard oauth_* params plus
 * `extraOAuthParams` plus `requestParams`, then emits every oauth_* param
 * (never `requestParams`, which travel separately as actual query/body
 * params, not in this header) as a comma-separated, percent-encoded,
 * double-quoted `key="value"` list.
 */
export function buildAuthorizationHeader(options: OAuth1SignOptions): string {
  const nonce = options.nonce ?? randomBytes(16).toString("hex");
  const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);

  const oauthParams: Record<string, string> = {
    oauth_consumer_key: options.consumerKey,
    oauth_nonce: nonce,
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: String(timestamp),
    ...(options.token ? { oauth_token: options.token } : {}),
    ...options.extraOAuthParams,
  };

  const allParams = { ...oauthParams, ...options.requestParams };
  const baseString = buildSignatureBaseString(options.method, options.url, allParams);
  const signature = signHmacSha1(baseString, options.consumerSecret, options.tokenSecret ?? "");

  const headerParams: Record<string, string> = { ...oauthParams, oauth_signature: signature };
  const headerString = Object.keys(headerParams)
    .sort()
    .map((key) => `${percentEncode(key)}="${percentEncode(headerParams[key])}"`)
    .join(", ");

  return `OAuth ${headerString}`;
}
