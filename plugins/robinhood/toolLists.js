// @ts-check
// Reading the lists Robinhood's tools answer with (#125), page by page.
import { unreadable } from "./accountData.js";

/** One of Robinhood's tools, called as one User. @typedef {(name: string, args?: Record<string, unknown>) => Promise<any>} CallTool */

/** A runaway guard: more pages than this is an error, not an answer. */
const MAX_PAGES = 100;

/** A tool's list, which Robinhood may send as null when it is empty. @param {any} data @param {string} key @returns {any[]} */
export function listOf(data, key) {
  const list = data?.[key];
  if (list === null) return [];
  if (!Array.isArray(list)) throw unreadable("a list");
  return list;
}

/** Every page of a tool's list. A page that fails fails it all. @param {CallTool} call @param {string} tool @param {Record<string, unknown>} args @param {string} key */
export async function everyPage(call, tool, args, key) {
  /** @type {any[]} */
  const items = [];
  /** @type {Set<string>} */
  const seen = new Set();
  for (let cursor = ""; ; ) {
    const data = await call(tool, cursor ? { ...args, cursor } : args);
    items.push(...listOf(data, key));
    const { next } = data;
    if (next === undefined || next === null || next === "") return items;
    if (typeof next !== "string" || seen.has(next) || seen.size >= MAX_PAGES) throw unreadable("pages");
    seen.add(next);
    cursor = next;
  }
}
