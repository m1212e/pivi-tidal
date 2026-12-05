# TIDAL

Browse TIDAL and play track previews on the TV. An app for [pivi](https://github.com/m1212e/pivi).

```sh
bun install
bun run dev        # run against a fake pivi host, type "help" for commands
bun run validate   # static checks
bun test
bun run image      # bundle the app and build its image with buildah (or podman)
```

See `AGENTS.md` for what each file does.

Install the published image in pivi with `ghcr.io/m1212e/pivi-tidal`. A version tag (`v*`)
publishes it from CI (`.github/workflows/publish.yml`).

To install your own build, publish it to any OCI registry and enter the printed reference on
pivi's Apps page:

```sh
bun run publish -- ghcr.io/<you>/pivi-tidal
```

The image is described by `Containerfile`: your `main.ts`, bundled with tsdown into one file, on
Node, for linux/amd64 and linux/arm64.

Full tracks are DRM protected and cannot be played by pivi; the app plays the 30-second
previews TIDAL serves unencrypted, and says so where none exist.
