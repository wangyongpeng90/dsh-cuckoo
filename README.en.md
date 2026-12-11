# dsh-cuckoo

![dsh-cuckoo](docs/assets/banner.png)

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
- Hot reload: edits under `lib/` rebuild and re-register without restarting DSH.

## Install

    npm install -g dsh-cuckoo

Then insert the plugin into the DSH profile patch; see `cordis.patch.yml`:

    - insert:
        - id: cuckoo
          name: 'dsh-cuckoo'

## Data

Runtime data lives under `DSH_CUCKOO_DATA`, defaulting to `~/.dsh/cuckoo`. Nothing is written inside the repository:

    accounts.json   accounts, orgs, devices
    jams.json       session to capy jam bindings
    settings.json   gateways, proxy, prompt overrides, window overrides, efforts
    build/          hot reload artifacts

## Management page

A button on the new-session row opens a full-screen page: accounts and login, egress IP check, model catalog and capacities, Cuko gateway management, proxy settings.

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
| <img src="docs/assets/wechat-group.jpg" width="320" alt="WeChat group" /> | <img src="docs/assets/qq-group.jpg" width="320" alt="QQ group" /> |
