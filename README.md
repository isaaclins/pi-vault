# pi-vault

An agentic vault for [Pi](https://github.com/earendil-works/pi-coding-agent). The agent can *use* a secret without ever *seeing* it.

Instead of pasting an API key into the chat, where it lives in the transcript forever, the agent names a secret and a command. You approve or deny. On approval the secret is read from the macOS login keychain and handed to that one child process as `$PI_VAULT_SECRET`.

## What this actually protects against

Being honest about the threat model, because a vault that oversells itself is worse than none:

**It does protect against**, the secret entering the model's context, the secret sitting in your session history, the secret appearing in a command line where `ps` can see it, and a command accidentally echoing it into the output.

**It does not protect against** an agent that is actively trying to steal it. Any process that can read an environment variable can send it somewhere. The real control there is the approval prompt, which shows you the exact command before anything is released, and the audit log, which records every request.

So: a wall against accident and drift, an audit trail against intent.

## Install

```bash
pi install git:github.com/isaaclins/pi-vault
```

Then `/reload` in Pi.

## Add a secret

The vault is your macOS login keychain. Nothing new to unlock, nothing new to back up. Add secrets yourself, so the value never passes through the agent:

```bash
security add-generic-password -U -s pi-vault -a OPENAI_API_KEY -w
```

Leaving `-w` empty makes it prompt for the value, which keeps it out of your shell history and out of `ps`.

Remove one:

```bash
security delete-generic-password -s pi-vault -a OPENAI_API_KEY
```

## Use

The agent calls one tool:

```
vault_use
  name:    OPENAI_API_KEY
  reason:  refresh the expired Codex auth token
  command: ["sh","-c","curl -sH \"Authorization: Bearer $PI_VAULT_SECRET\" https://api.openai.com/v1/models"]
```

You get a confirmation showing the name, the reason, the working directory, and the exact command. Deny and nothing is read from the keychain at all.

## Audit log

Every request, approved or denied, appends one JSON line to:

```
~/.local/state/pi-vault/audit.log
```

## Roadmap

- `vault_list` so the agent can discover names without values
- Touch ID on the release prompt, via a Secure Enclave ACL on the keychain item
- Optional second approval from a phone
- A session-scoped "go free" grant that dies with the session

## License

MIT
