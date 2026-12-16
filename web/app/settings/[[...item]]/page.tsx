/**
 * Every Settings URL: /settings, an item's /settings/<item> (and /settings/brokers/<id>,
 * /settings/plugins/<id>), and today's section URLs, which go to their first item (#84). The
 * layout's SettingsShell draws the board and the panel from the URL, so it stays mounted from
 * one item to the next; there is nothing for the page itself to draw.
 */
export default function SettingsItemRoute() {
  return null;
}
