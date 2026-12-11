# dsh-cuckoo

[中文](README.md) | [English](README.en.md)

把 capy 的免费模型接进 DSH（DeepSeek Harness），并在 DSH 里提供一整套管理页：账号登录、出口检测、模型目录、Cuko API 网关。

## 这是什么

DSH 通过 LlmAdapter 认识 provider。这个插件注册了两类 provider：

- `cuckoo`：capy 直连，把所有 capy 账号的免费模型聚在一处；同时它也作为兼容路由保留。
- `capy-<别名>`：每个 capy 账号一条独立路由，模型选择器里能直接看出是哪个账号在供货。

另外，页面上添加的每个 Cuko API v1 网关也会各自成为一条 provider，路由名为 `cuko-<网关id>`。

模型 id 统一是 `cukoo/<别名>/<模型>`，例如：

    cukoo/wangyongpengaliyuncom/deepseek/deepseek-v4.1-flash-ads

## 功能

- 多 capy 账号：一个账号一个别名，各自独立 provider，互不影响。
- 宿主登录：临时 Chrome 配置 + CDP 抓取会话，登录完自动清理，不依赖 DSH 桌面壳。
- 思考强度：按模型声明 low / high / max 档位，DSH 里可选，选择结果随每轮请求以 `model.reasoningMode` 发给 capy。
- 上下文用量：把 provider 报的整段 prompt 用量喂给 DSH 的 token-meter，界面上的上下文占用环因此有分子；模型声明的容量提供分母。
- Cuko API 网关：任何实现 `GET /v1/models` 与 `POST /v1/responses`（SSE）的服务都能挂进来，只发增量输入，续接靠对方返回的 `providerSessionId`。
- 热重载：改 `lib/` 下的代码不需要重启 DSH，插件自己重建并重建注册。

## 安装

    npm install -g dsh-cuckoo

然后在 DSH profile 的 patch 里插入插件，见仓库中的 `cordis.patch.yml`：

    - insert:
        - id: cuckoo
          name: 'dsh-cuckoo'

## 配置与数据

运行数据全部落在 `DSH_CUCKOO_DATA` 指定的目录，默认是 `~/.dsh/cuckoo`，仓库里不写任何运行时文件：

    accounts.json   账号、组织、设备
    jams.json       会话与 capy jam 的绑定
    settings.json   网关、代理、提示词覆盖、容量覆盖、思考档位
    build/          热重载的构建产物

## 管理页

新建会话那一行有个入口按钮，点开是全屏管理页，包含：账号列表与登录、出口 IP 检测、模型目录与容量、Cuko 网关增删与拉取模型、代理设置。

## 开发

    npm run build:client      # 重新生成 client/client.js

`lib/` 下的改动由插件自己的 watcher 接管：重建到数据目录、换一代实例，先释放旧一代再装新的。注意入口本身（`lib/index.js`、`lib/hotload.js`）的改动仍需重启一次。

## 许可证

AGPL-3.0。完整文本见仓库根目录的 LICENSE。

## 交流

**微信群**

![群二维码](docs/assets/wechat-group.jpg)

**QQ 群**

![群二维码](docs/assets/qq-group.jpg)