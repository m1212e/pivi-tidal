# TIDAL, a pivi app

This is an app for pivi, a TV box. It is a small program that the pivi host runs in a sandbox and
talks to over JSON-RPC on stdin/stdout. It sends data (home cards, screens as a tree of nodes)
and answers requests. The host renders everything.

**Read `node_modules/@pivi/sdk/skills/pivi-app/SKILL.md` first.** It is the guide to building a
pivi app, and `node_modules/@pivi/sdk/skills/pivi-app/references/protocol.md` is the exact
protocol. The comments in `node_modules/@pivi/sdk/src/*.ts` are the specification of every field.

## Files

- `manifest.json`: what the app is, which features it implements, and which hosts it may reach
  (`network.domains`). Every host the app contacts must be listed, or it fails silently in pivi.
  `auth.tidal.com` issues the tokens, `openapi.tidal.com` serves the catalog, `listen.tidal.com`
  the streams, `resources.tidal.com` the covers.
- `config.ts`: your own TIDAL developer app's client pair. The device login the TV needs is
  only offered to registered clients (free at developer.tidal.com, ten apps per account), and
  the pair belongs to the app's owner rather than to every installation. Register your own,
  set both, then publish your own image.
- `main.ts`: connects the app to pivi with `defineApp`: the sign-in prompt (the SDK's device
  login), the account's favorite tracks, an album's tracks, search, and the playback session
  (a card's sessionId is the track id, which `resolveStream` maps to its stream).
- `auth.ts`: sign-in with TIDAL's device login, the one its official SDKs offer for devices
  with limited input: the TV shows a code, the person enters it at link.tidal.com on their
  phone. Tokens live in the storage volume (per profile, across restarts) and are refreshed
  shortly before they expire; a definitive refusal clears the session, a network error keeps it.
- `api.ts`: TIDAL's documented developer API: the JSON:API catalog at openapi.tidal.com/v2
  (search, albums, tracks, the account's favorites) and the playback endpoint of the older app
  API at listen.tidal.com/v1, which answers an unencrypted AAC stream for the LOW quality tier.

## What is implemented

Sign-in via the device login, the account's favorite tracks, albums and search through the
documented catalog, and playback of the LOW quality tier's unencrypted AAC stream — the lossless
tiers are DRM protected, which pivi's player cannot decrypt. Everything needing an account is
built against the documented shapes and covered by unit tests; a live sign-in needs a
registered developer app and a TIDAL account, which this build environment has neither of.

Not implemented: playlists, mixes and radio (the catalog's editorial endpoints are not part of
the public documentation), gapless playback, lyrics.

## Commands

- `bun install`
- `bun run dev`: run the app against a fake pivi host. Try `status`, `dashboard`, `screen main`,
  `domains`, `problems`. `bun run dev -- --exec "domains"` runs commands once and exits non-zero
  when the host would reject something.
- `bun run validate`: static checks. `bun test`, `bun run typecheck`.
- `bun run image`: bundle the app and build its image from `Containerfile` with buildah
  (or podman).
- `bun run publish -- <registry>/<repository>`: build and push to any OCI registry, tagged with
  the manifest version and `latest`.

## Tools for agents

`pivi-app mcp` serves the dev harness as MCP tools (validate, start, status, screen, event,
stream, domains, problems, logs, build), registered for Claude Code in `.mcp.json`.
`bun run dev -- --preview` also shows the screens in a browser.

## Rules

- The app is bundled into one file with tsdown and runs on Node (`Containerfile`), and
  `bun run dev` runs that same bundle on Node. Use web standards and `node:` built-ins: no
  `Bun.*`, no `Deno.*`. Bun is the package manager and test runner, not an API.
- Never write to stdout: it is the protocol channel. Use `app.log` or `console.error`.
- Declare a feature for every handler you add, and add every contacted host to `network.domains`.
- Run `bun run dev` and check `problems` and `domains` after every change that touches the network
  or what the app publishes.
