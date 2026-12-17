# dsh-cuckoo

![dsh-cuckoo](docs/assets/banner.jpg)

[中文](README.md) | [English](README.en.md)

Brings capy free models into DSH (DeepSeek Harness) and ships a management page for accounts, login, egress and models.

## What it is

DSH knows a provider through an LlmAdapter. This plugin registers two kinds of provider:

- `cuckoo`: direct capy access, every capy account's free models in one place. It also stays as the compatibility route.
- `capy-<alias>`: one route per capy account, so the model picker shows which account serves a model.

Every Cuko API v1 gateway added in the page becomes its own provider as well, routed as `cuko-<gateway id>`.

Model ids keep the shape `cukoo/<alias>/<model>`, for example:

    cukoo/wangyongpengaliyuncom/deepseek/deepseek-v4.1-flash-ads

## Features

- Multiple capy accounts, one alias each, one provider each.
- Host login: a temporary Chrome profile with CDP cookie capture, cleaned up afterwards; no dependency on the DSH desktop shell.
- Reasoning levels: shipped per model as low / high / max, selectable in DSH, sent as `model.reasoningMode` on every capy message.
- Context usage: the provider-reported prompt size feeds DSH's token-meter, so the occupancy ring has a numerator; the declared window supplies the denominator.
- Cuko API gateways: any service exposing `GET /v1/models` and `POST /v1/responses` over SSE can be attached. Only incremental input is sent; the continuation rides on the returned `providerSessionId`.
- Magpie plugins: the management page's "Magpie 插件" view browses and installs magpie-community "subscription" provider plugins (reverse proxies). A plugin brings its own sign-in, model list and request forwarding; each account gets a route `cuckoo-magpie-<providerId>` (suffix for extra accounts).
- Hot reload: edits under `lib/` rebuild and re-register without restarting DSH.

## Install

The plugin installs into a DSH profile, not globally. Start DSH once so the profile exists (the desktop app uses ~/.dsh/profiles/desktop), then:

    pnpm add dsh-cuckoo@0.0.3 --dir "$env:USERPROFILE\.dsh\profiles\desktop"

Then add dsh-cuckoo to the dsh.profile.bundles array in that profile's package.json:

    "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "dsh-cuckoo"]

Restart DSH and the entry button appears on the new-session row.

The Plugins page inside DSH does the same two steps for you.

Note: npm install -g dsh-cuckoo does not work; DSH resolves plugins from the profile's node_modules only.

## Data

Runtime data lives under `DSH_CUCKOO_DATA`, defaulting to `~/.dsh/cuckoo`. Nothing is written inside the repository:

    accounts.json   accounts, orgs, devices
    jams.json       session to capy jam bindings
    settings.json   gateways, proxy, prompt overrides, window overrides, efforts
    build/          hot reload artifacts

## Management page

A button on the new-session row opens a full-screen page: accounts and login, egress IP check, model catalog and capacities, Cuko gateway management, proxy settings.

## Magpie plugins

The "Magpie 插件" view lists the provider ("subscription") entries of magpie-community/plugins' registry.json; installed plugins can be enabled, disabled or removed, and each provider exposes its accounts and sign-in buttons (API key / OAuth, multiple accounts).

- Plugins install into `~/.dsh/cuckoo/magpie/plugins` using the pnpm and Node bundled with DSH; data lives in `~/.dsh/cuckoo/magpie/`.
- A separate Node child process (`lib/magpie/loader-host.js`) loads plugins by the public OpenCode 1.x provider hook contract (auth / provider.models / loader.fetch); magpie itself and its data directory are not used.
- One DSH route per account (`cuckoo-magpie-<providerId>`), native model ids, and three wire protocols chosen per model from its `npm`: Anthropic Messages, OpenAI Chat Completions, OpenAI Responses.
- Provider plugins only: magpie middleware / tools / page / agent plugins are not loaded; usage / checkin / options are deferred.

## Development

    npm run build:client      # regenerate client/client.js

Edits under `lib/` are handled by the plugin's own watcher: it rebuilds into the data directory, releases the previous generation, then installs the new one. The bootstrap itself (`lib/index.js`, `lib/hotload.js`) still needs one restart.

## License

Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).

- Full license text: [LICENSE](LICENSE)
- Official page: https://www.gnu.org/licenses/agpl-3.0.html

In short: you may use, modify and distribute it freely; but if you offer it to others as a network service, you must give those users the corresponding source, and derivative works stay under AGPL-3.0.

## Community

| WeChat group | QQ group: 250383183 |
| --- | --- |
| ![WeChat group](docs/assets/wechat-group.jpg) | ![QQ group](docs/assets/qq-group.jpg) |
