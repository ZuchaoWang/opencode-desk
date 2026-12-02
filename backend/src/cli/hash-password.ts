// Prints a scrypt password hash for pasting into the application configuration.
// Usage: node dist/cli/hash-password.js <password>   (or pipe the password).
import { hashPassword } from "../auth/passwords.js";

const readStdin = async (): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
};

const usage = "usage: hash-password <password>   (or pipe the password to stdin)";

const arg = process.argv[2];
let password: string;
if (arg !== undefined) {
  password = arg;
} else {
  password = (await readStdin()).replace(/\r?\n$/, "");
}
if (password === "") {
  console.error(usage);
  process.exit(1);
}
process.stdout.write(`${await hashPassword(password)}\n`);
