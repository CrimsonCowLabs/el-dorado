// The password-reset command (#17): `npm run reset-password [-- --username <name>]` in the server
// workspace, or in Docker `docker compose exec api npm run reset-password`. It resets the named
// User's password (#67), or the first Admin's with no name. It asks for the new password twice
// without echoing it. With stdin not a terminal (`docker compose exec -T`, a pipe), it takes the
// first line of stdin as the new password instead. See README › Signing in.
import { createInterface } from "node:readline";
import { db } from "./db.js";
import { openUserStore } from "./userStore.js";
import { resetPassword } from "./resetPassword.js";

function askHidden(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let muted = false;
    // readline echoes each key through _writeToOutput; muting it after the prompt hides the
    // password (the documented API has no hidden-input option).
    (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s) => {
      if (!muted) process.stdout.write(s);
    };
    rl.question(prompt, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
    muted = true;
  });
}

async function firstLineOfStdin(): Promise<string> {
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  return text.split(/\r?\n/)[0] ?? "";
}

function usernameArg(argv: string[]): string | undefined {
  const i = argv.indexOf("--username");
  return i === -1 ? undefined : argv[i + 1];
}

let piped: Promise<string> | null = null;
const readPassword = (prompt: string) =>
  process.stdin.isTTY ? askHidden(prompt) : (piped ??= firstLineOfStdin());

const result = await resetPassword({
  store: openUserStore(db),
  username: usernameArg(process.argv.slice(2)),
  readPassword,
});
db.close();
console.log(result.message);
process.exitCode = result.ok ? 0 : 1;
