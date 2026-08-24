import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execFile, spawn } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * pi-vault: let an agent use a secret without ever seeing it.
 *
 * The agent names a secret and a command. The human approves or denies. On
 * approval the secret is read from the macOS login keychain and handed to that
 * one child process as $PI_VAULT_SECRET. It is never returned to the model,
 * and any occurrence of it in the command output is redacted.
 *
 * The approval prompt lives inside execute() on purpose. A separate "ask first"
 * tool would only be a promise the agent could skip; this is a gate it cannot.
 */

const SERVICE = "pi-vault";
const AUDIT = join(homedir(), ".local/state/pi-vault/audit.log");
const REDACTED = "<redacted by pi-vault>";

export default function vault(pi: ExtensionAPI) {
  pi.registerTool({
    name: "vault_use",
    label: "Use Vault Secret",
    description:
      "Run one command with a secret from the user's vault injected as $PI_VAULT_SECRET. " +
      "The user must approve each use. The secret is never shown to you and is redacted from the output. " +
      "Use this instead of asking the user to paste a credential into the chat.",
    promptSnippet:
      "Use a stored secret in a single command without seeing its value. Requires the user to approve.",
    promptGuidelines: [
      "Give a specific reason; the user sees it verbatim when deciding.",
      "Reference the secret as $PI_VAULT_SECRET inside the command, never interpolate it yourself.",
      "One command per call. If the user denies, do not retry with a different wording.",
    ],
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Name of the secret in the vault, for example OPENAI_API_KEY.",
        },
        reason: {
          type: "string",
          description: "Why you need it, in one line. Shown to the user verbatim.",
        },
        command: {
          type: "array",
          items: { type: "string" },
          description:
            'Command and arguments, e.g. ["sh","-c","curl -H \\"Authorization: Bearer $PI_VAULT_SECRET\\" https://api.example.com"].',
        },
      },
      required: ["name", "reason", "command"],
    },

    async execute(_id: string, params: any, _signal: any, _onUpdate: any, ctx: any) {
      const name = String(params.name ?? "").trim();
      const reason = String(params.reason ?? "").trim();
      const command: string[] = Array.isArray(params.command) ? params.command.map(String) : [];

      if (!name || !reason || command.length === 0) {
        return text("vault_use needs name, reason and a non-empty command.");
      }

      // No UI means nobody can approve, so nothing is released.
      if (!ctx.hasUI) {
        audit({ name, reason, command, decision: "denied", note: "no interactive UI" });
        return text(`Denied: no interactive UI available to approve use of "${name}".`);
      }

      // ctx.ui.confirm() puts "Yes" first, so a reflexive Enter would release the
      // secret. Drive the selector directly instead, with denial as the default.
      const deny = `No, deny "${name}"`;
      const allow = `Yes, release "${name}"`;
      const choice = await ctx.ui.select(
        [
          `Release secret "${name}"?`,
          reason,
          "",
          `cwd:     ${process.cwd()}`,
          `command: ${command.join(" ")}`,
        ].join("\n"),
        [deny, allow],
      );

      // Cancelling or dismissing is a denial, never a release.
      if (choice !== allow) {
        audit({ name, reason, command, decision: "denied" });
        return text(`Denied by user: "${name}" was not released.`);
      }

      let secret: string;
      try {
        secret = await readSecret(name);
      } catch {
        audit({ name, reason, command, decision: "error", note: "not in keychain" });
        return text(`No secret named "${name}" in the vault. Add it with:\n  security add-generic-password -U -s ${SERVICE} -a ${name} -w`);
      }

      const result = await run(command, secret);
      audit({ name, reason, command, decision: "approved", exitCode: result.code });

      return text(
        [
          `Ran with $PI_VAULT_SECRET from "${name}" (exit ${result.code}).`,
          result.stdout && `stdout:\n${redact(result.stdout, secret)}`,
          result.stderr && `stderr:\n${redact(result.stderr, secret)}`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      );
    },
  });
}

/** Reads one generic password. The value goes to stdout only, never argv. */
function readSecret(name: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("security", ["find-generic-password", "-s", SERVICE, "-a", name, "-w"], (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.replace(/\n$/, ""));
    });
  });
}

/** The secret reaches the child through the environment, so it never hits a command line. */
function run(command: string[], secret: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), {
      env: { ...process.env, PI_VAULT_SECRET: secret },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e) => resolve({ code: 1, stdout, stderr: stderr + String(e) }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

/** Last line of defence: a command that echoes the secret still cannot leak it. */
function redact(value: string, secret: string): string {
  return secret ? value.split(secret).join(REDACTED) : value;
}

function audit(entry: Record<string, unknown>): void {
  try {
    mkdirSync(dirname(AUDIT), { recursive: true });
    appendFileSync(AUDIT, JSON.stringify({ ts: new Date().toISOString(), cwd: process.cwd(), ...entry }) + "\n");
  } catch {
    // An unwritable log must not silently become a released secret, but the
    // release already happened or was denied above, so there is nothing to undo.
  }
}

function text(content: string) {
  return { content: [{ type: "text", text: content }] };
}
