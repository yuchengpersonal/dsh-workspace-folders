# Contributing

Thanks for taking a look at Workspace Folders.

## Development setup

Requirements: Node.js 22 or newer, and DeepSeek Harness Desktop **0.3.0-rc.3** for manual testing.

```sh
cd plugin
node --test tests/*.test.mjs
```

The plugin has no extra runtime dependencies. For a manual test, install this
directory as a local DSH bundle (see [plugin/README.md](plugin/README.md)) and
open a workspace's **Manage folders** dialog from its `…` / context menu.

## Pull requests

- Keep changes focused and explain the user-visible behaviour.
- Run the full test suite and the `node --check` commands from
  [the CI workflow](.github/workflows/test.yml).
- If you change the UI, check both light and dark themes and note anything
  you could not verify in the PR description.
- If you change the Host API or record shape, update the relevant sections in
  [docs/03-design.md](docs/03-design.md) and
  [docs/04-verification.md](docs/04-verification.md).

## Security

This plugin grants write access to user-selected directories through DSH's
existing sandbox policy. Please do not report security issues in a public
issue; contact the repository owner privately instead.

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
