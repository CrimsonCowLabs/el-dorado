// @ts-check
// The Robinhood check script's guard (#121). Deny by default: a `tools/call` leaves this machine
// only if the tool is on the allowlist AND `tools/list` annotated it read-only AND it isn't a
// tool that places, replaces or cancels an order, which is refused whatever the allowlist says.
//
// The guard sits in the one fetch every request goes through (`guardFetch`), so no code path
// can call a tool around it, and it reads the JSON-RPC body itself rather than trusting the
// caller. Nothing turns it off: it takes no option, and no argument, environment variable or
// setting reaches this file.

/** Robinhood's Agentic Trading MCP server, written out here rather than read from anywhere. */
export const MCP_URL = "https://agent.robinhood.com/mcp/trading";

/** The JSON-RPC methods the script may send to the MCP server. Anything else is refused. */
const ALLOWED_METHODS = new Set(["initialize", "notifications/initialized", "ping", "tools/list", "tools/call", "notifications/cancelled"]);

/**
 * Words in a tool's name that mean it may place, replace or cancel an order, or move money.
 * Matched on the name split into words, so `get_orders` is refused too: reading orders waits for
 * the order tickets.
 */
const ORDER_NAME = /order|trade|trading|buy|sell|cancel|replace|place|submit|execute|transfer|withdraw|deposit/i;
/** A description that says the tool acts on an order. */
const ORDER_DESCRIPTION = /\b(place[sd]?|placing|submit(s|ted|ting)?|cancel(s|led|ling|ed|ing)?|replace[sd]?|replacing|modif(y|ies|ied|ying)|amend(s|ed|ing)?)\b[^.]{0,60}\border/i;

/** A request the guard refused. It is never sent. */
export class ProbeGuardError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "ProbeGuardError";
  }
}

/**
 * A tool as `tools/list` describes it.
 * @typedef {{ name: string; description?: string; inputSchema?: any; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; [k: string]: unknown } }} Tool
 */

/** Whether a tool may place, replace or cancel an order (or move money). @param {Tool} tool */
export function isOrderTool(tool) {
  return ORDER_NAME.test(tool.name) || ORDER_DESCRIPTION.test(tool.description ?? "");
}

/**
 * Whether the guard lets `name` be called, and why not.
 * @param {string} name
 * @param {{ tools: Tool[] | undefined; allowlist: ReadonlySet<string> }} state
 * @returns {{ allowed: true } | { allowed: false; reason: string }}
 */
export function toolVerdict(name, { tools, allowlist }) {
  if (ORDER_NAME.test(name)) return { allowed: false, reason: `"${name}" may place, replace or cancel an order; refused whatever the allowlist says.` };
  if (!tools) return { allowed: false, reason: `refused "${name}": tools/list hasn't been read yet.` };
  const tool = tools.find((t) => t.name === name);
  if (!tool) return { allowed: false, reason: `refused "${name}": tools/list doesn't offer it.` };
  if (isOrderTool(tool)) return { allowed: false, reason: `"${name}" may place, replace or cancel an order; refused whatever the allowlist says.` };
  if (!allowlist.has(name)) return { allowed: false, reason: `refused "${name}": it isn't on the allowlist.` };
  if (tool.annotations?.readOnlyHint !== true) return { allowed: false, reason: `refused "${name}": tools/list doesn't annotate it read-only.` };
  if (tool.annotations?.destructiveHint === true) return { allowed: false, reason: `refused "${name}": tools/list annotates it destructive.` };
  return { allowed: true };
}

/**
 * The guard for one run: the allowlist it was made with, and the tools `tools/list` returned,
 * which only this guard records, from the server's own answers.
 * @param {Iterable<string>} allowlist
 */
export function createGuard(allowlist) {
  const allowed = new Set([...allowlist].filter((name) => typeof name === "string"));
  /** @type {Tool[] | undefined} */
  let tools;
  /** The ids of `tools/list` requests sent, whose answers make the catalogue. */
  const listIds = new Set();

  /** @param {string} name */
  const verdict = (name) => toolVerdict(name, { tools, allowlist: allowed });

  /** Checks one outgoing message; true if it lists tools. @param {any} message */
  function checkMessage(message) {
    if (!message || typeof message !== "object") throw new ProbeGuardError("Refused a JSON-RPC message that isn't an object.");
    if (!("method" in message)) return false; // a response to the server
    const method = message.method;
    if (!ALLOWED_METHODS.has(method)) throw new ProbeGuardError(`Refused JSON-RPC method "${method}": the check script only lists and calls read-only tools.`);
    if (method === "tools/list") listIds.add(message.id);
    if (method === "tools/call") {
      const name = message.params?.name;
      const v = verdict(typeof name === "string" ? name : String(name));
      if (!v.allowed) throw new ProbeGuardError(v.reason);
    }
    return method === "tools/list";
  }

  /**
   * Wraps `fetch` so every request passes the guard first: HTTPS to robinhood.com only, never
   * api.robinhood.com, and every JSON-RPC message to the MCP server checked.
   * @param {typeof globalThis.fetch} fetch
   * @returns {typeof globalThis.fetch}
   */
  function guardFetch(fetch) {
    return async (input, init = {}) => {
      const raw = input instanceof Request ? input.url : String(input);
      let url;
      try {
        url = new URL(raw);
      } catch {
        throw new ProbeGuardError("Refused a request to a URL that doesn't parse.");
      }
      if (url.protocol !== "https:" || !(url.hostname === "robinhood.com" || url.hostname.endsWith(".robinhood.com"))) {
        throw new ProbeGuardError(`The check script talks only to robinhood.com over HTTPS; refused ${url.origin}.`);
      }
      if (url.hostname === "api.robinhood.com" && !/^\/oauth2?\//.test(url.pathname)) {
        throw new ProbeGuardError("The check script never calls Robinhood's private API; refused api.robinhood.com.");
      }
      const isMcp = `${url.origin}${url.pathname}` === MCP_URL;
      let lists = false;
      const method = (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (isMcp && method === "POST") {
        const body = typeof init.body === "string" ? init.body : null;
        if (body === null) throw new ProbeGuardError("Refused a request to the MCP server whose body the guard can't read.");
        let parsed;
        try {
          parsed = JSON.parse(body);
        } catch {
          throw new ProbeGuardError("Refused a request to the MCP server that isn't JSON-RPC.");
        }
        for (const message of Array.isArray(parsed) ? parsed : [parsed]) if (checkMessage(message)) lists = true;
      } else if (!isMcp && typeof init.body === "string" && /"jsonrpc"/.test(init.body)) {
        throw new ProbeGuardError(`Refused a JSON-RPC message to ${url.origin}${url.pathname}, which isn't the MCP server.`);
      }
      const response = await fetch(input, init);
      if (lists && response.ok) await readCatalog(response);
      return response;
    };
  }

  /** Reads the tools out of a `tools/list` answer, JSON or event stream. @param {Response} response */
  async function readCatalog(response) {
    const type = response.headers.get("content-type") ?? "";
    const text = await response.clone().text().catch(() => "");
    /** @type {any[]} */
    const messages = [];
    if (type.includes("text/event-stream")) {
      for (const line of text.split(/\r?\n/)) {
        if (!line.startsWith("data:")) continue;
        try {
          messages.push(JSON.parse(line.slice(5)));
        } catch {
          // not JSON
        }
      }
    } else {
      try {
        const parsed = JSON.parse(text);
        messages.push(...(Array.isArray(parsed) ? parsed : [parsed]));
      } catch {
        // not JSON
      }
    }
    for (const message of messages) {
      if (message && listIds.has(message.id) && Array.isArray(message.result?.tools)) {
        listIds.delete(message.id);
        tools = [...(tools ?? []), ...message.result.tools];
      }
    }
  }

  return {
    guardFetch,
    verdict,
    /** The tools the server listed, as the guard saw them. */
    tools: () => tools,
    /** Forgets the catalogue before a fresh `tools/list`. */
    resetTools: () => {
      tools = undefined;
    },
    allowlist: () => [...allowed],
  };
}

/** @typedef {ReturnType<typeof createGuard>} Guard */
