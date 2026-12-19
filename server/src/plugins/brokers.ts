// The Broker registry (Plugin API 1.2.0, ADR-0011, eodgooch/OpenTerminal#196). A plugin's server entry registers at
// most one Broker, which the core keeps under the plugin's id. The core's routes (and Plugins
// holding a Trade Grant, through plugins/trading.ts, eodgooch/OpenTerminal#203) reach a Broker only through here,
// never by importing its plugin, and only while that plugin is switched on.
//
// A Broker's credentials are each User's own (Plugin API 2.6.0, ADR-0021, #65), so the core gets
// a Broker for one User, whose account it reaches: every call to it runs for that User (see
// actingUser.ts), and the plugin reads that User's credentials. Ask for the User whose Portfolio
// or request it is, never anyone else.
import {
  BROKER_INSTRUMENT_TYPES,
  BROKER_MAX_LEGS,
  BROKER_ORDER_TYPES,
  BROKER_SESSIONS,
  BROKER_TIME_IN_FORCE,
  type Broker,
  type BrokerLimits,
  type BrokerSession,
} from "@crimsoncowlabs/el-dorado-plugin-api";
import { actAsUser } from "./actingUser.js";

/** A plugin's Broker as the loader hands it over. */
export interface RegisteredBroker {
  /** The plugin's manifest id, which is also the Broker's id. */
  pluginId: string;
  /** Whether its plugin is switched on right now, asked on every call. */
  enabled: () => boolean;
  broker: Broker;
}

/** One Broker as the account picker lists it. */
export interface BrokerSummary {
  /** Its plugin's id. */
  id: string;
  name: string;
  /** Whether its plugin is switched on right now. */
  enabled: boolean;
  limits: BrokerLimits;
}

export interface BrokerRegistry {
  register(entry: RegisteredBroker): void;
  /** Every registered Broker, switched on or off, in plugins config order. */
  list(): BrokerSummary[];
  /** Whether plugin `id` registered a Broker and is switched on: whether its Broker can be reached. */
  available(id: string): boolean;
  /**
   * The Broker registered by plugin `id`, as `userId` reaches it (#65): each of its calls runs for
   * them, with their credentials. The same object each time for the same User. Undefined when
   * there's none or its plugin is off.
   */
  get(id: string, userId: number): Broker | undefined;
}

/** `broker` with every call run for `userId` (#65), so the plugin reads that User's credentials. */
function forUser(broker: Broker, userId: number): Broker {
  // Each method is looked up on every call, as calling the Broker itself would.
  const as =
    (method: (typeof BROKER_METHODS)[number] | "subscribeFills") =>
    (...args: unknown[]) =>
      actAsUser(userId, () => (broker[method] as (...a: unknown[]) => unknown).apply(broker, args));
  return {
    name: broker.name,
    limits: broker.limits,
    ...Object.fromEntries(BROKER_METHODS.map((m) => [m, as(m)])),
    ...(broker.subscribeFills ? { subscribeFills: as("subscribeFills") } : {}),
  } as Broker;
}

export function createBrokerRegistry(): BrokerRegistry {
  const entries: RegisteredBroker[] = [];
  /** Each entry's Broker as each User reaches it, made once. */
  const users = new Map<RegisteredBroker, Map<number, Broker>>();
  const entry = (id: string) => entries.find((e) => e.pluginId === id);
  return {
    register(entry) {
      if (entries.some((e) => e.pluginId === entry.pluginId)) throw new Error(`a Broker is already registered as "${entry.pluginId}"`);
      entries.push(entry);
    },
    list() {
      return entries.map(({ pluginId, enabled, broker }) => ({
        id: pluginId,
        name: broker.name,
        enabled: enabled(),
        limits: broker.limits,
      }));
    },
    available(id) {
      return entry(id)?.enabled() === true;
    },
    get(id, userId) {
      const found = entry(id);
      if (!found || !found.enabled()) return undefined;
      let byUser = users.get(found);
      if (!byUser) users.set(found, (byUser = new Map()));
      let broker = byUser.get(userId);
      if (!broker) byUser.set(userId, (broker = forUser(found.broker, userId)));
      return broker;
    },
  };

}

/** The server's one registry, filled by the plugin loader at start-up. */
export const brokerRegistry = createBrokerRegistry();

/** Every required method of the Broker contract; a Broker missing any one fails its plugin. */
const BROKER_METHODS = [
  "accounts",
  "balances",
  "positions",
  "fills",
  "orders",
  "previewOrder",
  "placeOrder",
  "replaceOrder",
  "cancelOrder",
] as const satisfies ReadonlyArray<keyof Broker>;

/** A list drawn from `allowed`, without repeats and not empty unless `mayBeEmpty`, or throws naming the field. */
function someOf<T extends string>(value: unknown, allowed: readonly T[], field: string, { mayBeEmpty = false } = {}): T[] {
  const ok =
    Array.isArray(value) &&
    (value.length > 0 || mayBeEmpty) &&
    value.every((v) => (allowed as readonly unknown[]).includes(v)) &&
    new Set(value).size === value.length;
  if (!ok) throw new Error(`its Broker's limits.${field} must list some of ${allowed.join(", ")}`);
  return [...(value as T[])];
}

/**
 * A set of Market Sessions in its one canonical form, `BROKER_SESSIONS` order (overnight, early,
 * core, late), or null when `value` isn't a non-empty list of session names without repeats.
 * Two spellings of the same set give the same answer, so sets compare by their JSON.
 */
export function canonicalSessions(value: unknown): BrokerSession[] | null {
  if (!Array.isArray(value) || value.length === 0 || new Set(value).size !== value.length) return null;
  if (!value.every((v) => (BROKER_SESSIONS as readonly unknown[]).includes(v))) return null;
  return BROKER_SESSIONS.filter((s) => value.includes(s));
}

/** The session sets a Broker takes (Plugin API 1.4.0, ADR-0013): what it declared, or `core` alone. */
export function declaredSessions(limits: BrokerLimits): ReadonlyArray<readonly BrokerSession[]> {
  return limits.sessions ?? [["core"]];
}

/** Checks a Broker's optional limits.sessions: distinct session sets, `["core"]` among them. */
function validateSessions(raw: unknown): ReadonlyArray<readonly BrokerSession[]> {
  if (!Array.isArray(raw)) throw new Error(`its Broker's limits.sessions must list session sets, one of them ["core"]`);
  const sets = raw.map((set) => {
    const canonical = canonicalSessions(set);
    if (!canonical) throw new Error(`each of its Broker's limits.sessions must list some of ${BROKER_SESSIONS.join(", ")}, without repeats`);
    return canonical;
  });
  const keys = sets.map((s) => JSON.stringify(s));
  if (!keys.includes(JSON.stringify(["core"]))) throw new Error(`its Broker's limits.sessions must list session sets, one of them ["core"]`);
  if (new Set(keys).size !== keys.length) throw new Error("its Broker's limits.sessions lists the same set twice");
  return Object.freeze(sets.map((s) => Object.freeze(s)));
}

function validateLimits(raw: unknown): BrokerLimits {
  if (typeof raw !== "object" || raw === null) throw new Error("its Broker must declare its limits");
  const l = raw as Record<string, unknown>;
  const { maxLegs } = l;
  if (typeof maxLegs !== "number" || !Number.isInteger(maxLegs) || maxLegs < 1 || maxLegs > BROKER_MAX_LEGS) {
    throw new Error(`its Broker's limits.maxLegs must be a whole number from 1 to ${BROKER_MAX_LEGS}`);
  }
  // Optional (Plugin API 2.11.0, #130): false for a Broker that can't replace an order.
  if (l.replace !== undefined && typeof l.replace !== "boolean") throw new Error("its Broker's limits.replace must be true or false when given");
  return Object.freeze({
    maxLegs,
    instrumentTypes: Object.freeze(someOf(l.instrumentTypes, BROKER_INSTRUMENT_TYPES, "instrumentTypes")),
    // Empty for a Broker that takes no orders (Plugin API 2.9.0, #125).
    orderTypes: Object.freeze(someOf(l.orderTypes, BROKER_ORDER_TYPES, "orderTypes", { mayBeEmpty: true })),
    timeInForce: Object.freeze(someOf(l.timeInForce, BROKER_TIME_IN_FORCE, "timeInForce")),
    // Optional (Plugin API 1.4.0, ADR-0013): left out, the Broker takes `core` orders only.
    ...(l.sessions !== undefined ? { sessions: validateSessions(l.sessions) } : {}),
    ...(l.replace !== undefined ? { replace: l.replace } : {}),
  });
}

/**
 * Checks what a plugin passed to registerBroker and returns a copy the core holds: its name,
 * a frozen copy of its limits, and each method bound to the plugin's object, so a class's
 * methods keep their `this`. Throws, naming the problem, for anything else; the loader turns
 * that into the plugin's one skip line.
 */
export function validateBroker(raw: unknown): Broker {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("a Broker must be an object with the Broker contract's methods");
  }
  const fields = raw as Record<string, unknown>;
  if (typeof fields.name !== "string" || fields.name.trim() === "") throw new Error("a Broker needs a name");
  for (const method of BROKER_METHODS) {
    if (typeof fields[method] !== "function") throw new Error(`its Broker's "${method}" must be a function`);
  }
  const limits = validateLimits(fields.limits);
  const methods = Object.fromEntries(
    BROKER_METHODS.map((m) => [m, (fields[m] as (...args: unknown[]) => unknown).bind(raw)])
  ) as Pick<Broker, (typeof BROKER_METHODS)[number]>;
  // Optional: a stream of live fills (see Broker.subscribeFills). Without it, the core polls fills.
  const { subscribeFills } = fields;
  if (subscribeFills !== undefined && typeof subscribeFills !== "function") {
    throw new Error(`its Broker's "subscribeFills" must be a function when given`);
  }
  return {
    name: fields.name,
    limits,
    ...methods,
    ...(subscribeFills ? { subscribeFills: (subscribeFills as NonNullable<Broker["subscribeFills"]>).bind(raw) } : {}),
  };
}
