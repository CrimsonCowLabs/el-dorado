// @ts-check
// A small MCP client for Robinhood's Agentic Trading server (#124): Streamable HTTP, and only what
// the Plugin needs of it, `tools/call` after the handshake. It has no npm dependency, because the
// batteries-included image installs none for a plugin; the MCP SDK, which the check script uses,
// would bring a second Express and some twenty packages with it.
import { RobinhoodError, jsonOf, send } from "./http.js";
import { MCP_URL } from "./oauth.js";

/** The MCP version asked for; the server may answer with an older one, which is then used. */
const PROTOCOL_VERSION = "2025-11-25";
/** The longest part of a tool's own error that is passed on. */
const MAX_TOOL_ERROR = 300;

/** Robinhood answered 401: the access token is no longer good. The call wasn't run. */
export class UnauthorizedError extends Error {}
/** The MCP session is gone (404), so the call wasn't run. */
class SessionGoneError extends Error {}

/**
 * The JSON-RPC message answering `id` in an event stream, read only until it arrives, so a stream
 * the server keeps open can't hang the call.
 * @param {Response} res @param {number} id
 * @returns {Promise<any>}
 */
async function answerInStream(res, id) {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  /** @type {string[]} */
  let data = [];
  /** @param {string} line */
  const take = (line) => {
    if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    if (line !== "" || data.length === 0) return null;
    const event = data.join("\n");
    data = [];
    try {
      const message = JSON.parse(event);
      return message?.id === id ? message : null;
    } catch {
      return null;
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? "\n\n" : decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r\n|\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const message = take(line);
        if (message) return message;
      }
      if (done) return null;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

/**
 * One sign-in's MCP session: the handshake, made once and again when the server forgets it, and
 * tool calls. `accessToken` is given to each call, so a refreshed one is used at once.
 * @param {import("./http.js").Fetch} fetch
 */
export function createMcpSession(fetch) {
  let nextId = 1;
  /** @type {Promise<{ version: string; sessionId: string | null }> | null} */
  let session = null;

  /**
   * @param {string} accessToken @param {Record<string, unknown>} message
   * @param {{ version: string; sessionId: string | null }} [current]
   */
  async function post(accessToken, message, current) {
    const res = await send(fetch, MCP_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${accessToken}`,
        ...(current ? { "mcp-protocol-version": current.version } : {}),
        ...(current?.sessionId ? { "mcp-session-id": current.sessionId } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...message }),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (res.status === 404 && current?.sessionId) throw new SessionGoneError();
    if (!res.ok) throw new RobinhoodError("failed", `Robinhood refused El Dorado's request (HTTP ${res.status}).`);
    return res;
  }

  /**
   * Sends a request and answers its result.
   * @param {string} accessToken @param {string} method @param {Record<string, unknown>} params
   * @param {{ version: string; sessionId: string | null }} [current]
   */
  async function request(accessToken, method, params, current) {
    const id = nextId++;
    const res = await post(accessToken, { id, method, params }, current);
    const stream = (res.headers.get("content-type") ?? "").includes("text/event-stream");
    const message = await (stream ? answerInStream(res, id) : jsonOf(res)).catch(() => {
      throw new RobinhoodError("unreachable", "Robinhood's answer was cut short.");
    });
    if (message?.error) throw new RobinhoodError("failed", `Robinhood couldn't do that: ${toolError(message.error.message)}`);
    if (!message?.result) throw new RobinhoodError("failed", "Robinhood answered in a way El Dorado doesn't know.");
    return { result: message.result, sessionId: res.headers.get("mcp-session-id") };
  }

  /** @param {string} accessToken */
  async function handshake(accessToken) {
    const { result, sessionId } = await request(accessToken, "initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "el-dorado", version: "0.1.0" },
    });
    const current = { version: typeof result.protocolVersion === "string" ? result.protocolVersion : PROTOCOL_VERSION, sessionId };
    const res = await post(accessToken, { method: "notifications/initialized" }, current);
    await res.body?.cancel().catch(() => {});
    return current;
  }

  /** The session, made if there is none; one that fails to start is tried afresh next time. @param {string} accessToken */
  function open(accessToken) {
    if (!session) {
      const opening = handshake(accessToken);
      session = opening;
      opening.catch(() => {
        if (session === opening) session = null;
      });
    }
    return session;
  }

  /**
   * Calls one tool and answers its `data`. Throws UnauthorizedError on a 401, when the tool wasn't
   * run. Only a call the server says it never ran is sent again (its session was gone), so a tool
   * that places an order is never run twice by this client.
   * @param {string} accessToken @param {string} name @param {Record<string, unknown>} args
   * @returns {Promise<any>}
   */
  async function callTool(accessToken, name, args) {
    for (let again = false; ; again = true) {
      const opened = open(accessToken);
      const current = await opened;
      try {
        return toolData((await request(accessToken, "tools/call", { name, arguments: args }, current)).result);
      } catch (err) {
        if (!(err instanceof SessionGoneError)) throw err;
        if (session === opened) session = null;
        if (again) throw new RobinhoodError("failed", "Robinhood keeps ending El Dorado's session.");
      }
    }
  }

  return { callTool };
}

/** @param {unknown} text */
function toolError(text) {
  return typeof text === "string" && text.trim() !== "" ? text.trim().slice(0, MAX_TOOL_ERROR) : "no reason given.";
}

/**
 * A tool result's data. Robinhood answers every tool with `{ data, guide }`, as structured content
 * or as JSON text; `guide` is prose for a chat agent and is dropped.
 * @param {any} result
 */
function toolData(result) {
  const text = Array.isArray(result.content) ? result.content.find((/** @type {any} */ c) => c?.type === "text")?.text : undefined;
  if (result.isError) throw new RobinhoodError("tool", `Robinhood answered: ${toolError(text)}`);
  let answer = result.structuredContent;
  if (answer === undefined && typeof text === "string") {
    try {
      answer = JSON.parse(text);
    } catch {
      // not JSON: refused below
    }
  }
  if (!answer || typeof answer !== "object" || !("data" in answer)) {
    throw new RobinhoodError("failed", "Robinhood answered in a way El Dorado doesn't know.");
  }
  return answer.data;
}
