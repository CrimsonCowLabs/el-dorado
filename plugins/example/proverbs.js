// @ts-check
// The example plugin's "data": a fixed list of market proverbs, shared by its route and its AI tool.

export const TOPICS = /** @type {const} */ (["risk", "trend", "patience", "crowd"]);

/** @type {Record<(typeof TOPICS)[number], string[]>} */
const PROVERBS = {
  risk: ["Cut your losses short and let your winners run.", "Never risk more than you can afford to lose."],
  trend: ["The trend is your friend until the end when it bends.", "Don't try to catch a falling knife."],
  patience: ["Markets can stay irrational longer than you can stay solvent.", "Time in the market beats timing the market."],
  crowd: ["Be fearful when others are greedy, and greedy when others are fearful.", "Buy the rumour, sell the news."],
};

/**
 * Picks a proverb, optionally about one topic. Unknown topics fall back to any topic.
 *
 * @param {unknown} topic
 * @param {() => number} [random]
 */
export function pickProverb(topic, random = Math.random) {
  const known = TOPICS.find((t) => t === topic);
  const chosen = known ?? TOPICS[Math.floor(random() * TOPICS.length)];
  const list = PROVERBS[chosen];
  return { topic: chosen, proverb: list[Math.floor(random() * list.length)] };
}
