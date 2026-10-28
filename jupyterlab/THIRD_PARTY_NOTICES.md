# Third-party notices

This project is MIT licensed. It depends on and reuses the following
MIT-licensed DeepSeek Harness packages:

- `@deepseek-ai/dsh-client-ui-primitives` — buttons, menus, modals, segmented
  controls, tooltips, markdown rendering, icons, logo, state indicators and
  disclosure components.
- `@deepseek-ai/dsh-client-store`, `@deepseek-ai/dsh-util-code-language`,
  `@deepseek-ai/dsh-util-workspace-path` — runtime dependencies of the
  primitives package.
- The `--dsw-*` custom properties in `style/dsh-tokens.css` are extracted from
  `@deepseek-ai/dsh-client-ui-theme` and scoped to this extension.

Upstream repository: https://github.com/deepseek-ai/deepseek-harness

The compiled frontend includes a generated `third-party-licenses.json` with the
complete transitive dependency list and licenses. Additional runtime packages
include KaTeX, Shiki, micromark/mdast extensions and React; see that generated
notice inside the installed labextension for their license texts.

`simple-icons` is an optional dependency of the DSH primitives used only for
external-link site favicons. This extension does not render those glyphs and
aliases the package to a small local stub via `webpack.config.js`; no
simple-icons artwork is distributed in the built assets.
