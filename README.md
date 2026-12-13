# CS3141 Team Software Project: Email Client

A project for MTU-CS3141 Team Software Project. The application is a frontend client with an API for communication with Google's SMTP and IMAP servers. Utilizes a Deno + Typescript + React + Vite tech stack.

## Getting Started

Open [Getting Started](./getting-started.md).

## Start the Desktop App

Install [Deno](https://deno.com/) and pnpm, then run this from the repository root to start dev app:

```sh
deno task dev
```

To build a "release" version, run:

```sh
deno task package
```

If electron gives you a fit about "Electron Uninstall," run this and allow permissions:

```sh
pnpm electron_fix
```

For installing packages, use pnpm, _not deno_!


## Offline Mode

The desktop client is offline-first for previously synchronized mail:

- Previously downloaded messages and their extracted attachments are read from the local SQLite/EML cache.
- The mailbox list falls back to folders that have been synchronized before.
- The application displays an offline banner when the operating system reports no network connection.
- Messages composed and sent while offline are persisted in the local `OutgoingQueue` table. The main process retries the queue every 30 seconds while online and removes messages only after SMTP accepts them.
- When connectivity returns, the inbox refreshes its current mailbox automatically.

Only mail already downloaded to this device is available offline. The first synchronization of an account or folder, downloading new messages, and server-side mailbox changes require a connection. Outgoing messages remain queued until delivery can be attempted. The local cache and outgoing queue are stored in the app's user-data SQLite database; message bodies and attachments use the existing local mail-store directory.

## Appendix

### Jira Link

https://mtu-cs3141-team-11.atlassian.net/jira/

## IMAP/SMTP Testing

I have found that this website here is very helpful for faking an account:

https://ethereal.email/create
