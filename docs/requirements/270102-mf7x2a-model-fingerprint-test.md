---
id: 270102-mf7x2a
type: feat
title: 模型指纹一键测试（AI 对话框入口，一键测试本机每个模型并判断其真实身份）
status: active
branch: feat/270102-mf7x2a-model-fingerprint-test
created: 2026-01-02
updated: 2027-01-02
---

## 背景

用户机器里通过 DSH + 本插件（dsh-cuckoo）接入的模型越来越多：capy 免费模型（`capy-<别名>` 路由）、Cuko API 网关（`cuko-<网关id>` 路由）、Magpie 社区插件（`cuckoo-magpie-<providerId>` 路由），以及 DSH 自带/其它插件注册的 provider（如 deepseek 官方、deepseek-account）。很多模型是「套壳」或改名转售的，配置名（如 `glm-5.3`、`deepseek-v4.1-flash`）不一定等于实际背后的模型。用户希望：**在 AI 对话框里点一下按钮，就能把本机每个模型都测一遍，用模型指纹判断它到底是什么模型**，并直接看到「配置名 vs 指纹结论」是否一致。

本需求是全新、独立于 Magpie 的功能，不针对任何具体 Magpie 插件或模型做特判；对任意符合约定的 provider/模型都要能工作。

## 产品经理调研与产品决策

> 本节以产品经理视角回答「为什么做、给谁做、做到什么程度、怎么算成功」，并逐条给出技术档案中开放问题的产品结论。技术细节仍以「方案」为准；两者冲突时，产品结论优先（并在方案对应处标注「产品决策见上」）。

### 1. 一句话定位与价值主张

**定位**：dsh-cuckoo 对话输入栏里的「模型真伪自检」按钮——不离开对话，点一下就能知道本机配置的模型「名义上是谁、实际上更像谁、有多可信」。

**用户价值**：把「我是不是被中转站/套壳模型坑了」这件靠猜、靠论坛帖、靠命令行脚本的焦虑，变成一次 **1 分钟、有证据、可截图分享** 的自检。

**差异化（相对外部同类工具）**：

| 外部同类工具 | 它们的做法与门槛 | dsh-cuckoo 的差异点 |
| --- | --- | --- |
| relay-audit、relaycheck、sothstan、modelcheck、api-model-spy、llm-verify、TruthProbe 等命令行/Python 工具（见 §3） | 要自己准备 base-url + API Key、装 Python、读终端报告；测的是「一个端点的一个模型」 | **零配置**：直接复用用户在 DSH 里已经配好的 provider/账号/网关；**一键测本机全部模型**；结果直接对应「我在 DSH 里选的那个模型」 |
| 管理页 Magpie「测试已启用的 N 个」/ 烧瓶按钮（现有） | 只判「通不通」，不判「是谁」 | 在「通不通」之上补「是谁 / 与配置名是否一致」，并保持同样的一键心智 |
| 论坛/群聊经验帖与卖家自证（用户目前的替代做法） | 靠口口相传、靠卖家截图自证，难以验证且不可复现 | 本地只读运行、探针与判定规则公开可查、报告可复现可导出、可复测对比 |
| 学术指纹方法（LLMmap、MET、tokenizer 指纹等） | 准确但要 ML 模型、基线采集、多次采样，成本与门槛高 | 把「固定探针 + 静态指纹库 + 多信号加权」做成**可解释的轻量版**，明确标注置信度与局限，不假装是学术级鉴定 |

**必须守住的诚实边界**（来自竞品踩坑与学术研究，见 §3、§6）：指纹结论是「统计/行为证据」，不是数学证明；单次自述几乎不可信；「没测出来」不等于「合格」；「测出异常」也不一定等于中转故意掉包（可能是官方风控、版本变化、采样噪声）。产品宁可说「无法判定」，也不能给假阳性或假阴性。

### 2. 用户画像与场景（JTBD）

| 画像 | 典型特征 | 为什么会点这个按钮 | 最怕什么 | 产品重点 |
| --- | --- | --- | --- | --- |
| **P0 中转/低价渠道用户（主力）** | 在 Cuko 网关、Magpie 订阅或其它中转里用了「Claude / GPT / 某旗舰」，价格明显低于官价或来路不明 | 怀疑被换成了便宜模型或降级版本；想拿证据找卖家对质/退款/换站 | 花冤枉钱、结论不准冤枉好人、不会看复杂报告 | 默认覆盖本插件路由；直白结论；可分享报告；明确「仅供参考、请复测」 |
| **P1 多模型「仓鼠」玩家** | 接了一堆 capy 免费模型、Magpie 多个订阅、多个网关，模型几十个 | 想快速盘点每个配置名背后到底是什么；对比同一模型不同渠道是否一致；给社区/群友发避雷帖 | 一次点全选烧掉大量额度、等太久、触发限流/休息 | 默认只选本插件路由、数量封顶；成本预估；分组全选；失败重试 |
| **P2 普通 DSH 用户** | 只用一两个模型，不折腾 | 偶尔听说「模型会套壳」，好奇点一下；或者模型答得差想排查 | 麻烦、弹一堆术语、看不懂、被扣额度 | 按钮好找但不打扰；结果一眼看懂；可一键关闭；不默认全选 |
| **P3 开发者/重度排查者** | 会看证据、会复跑、会导出 JSON | 要复现、对比、写 issue/报告；验证某网关是否稳定 | 结论不可复现、看不到原始回答、被截断/没测完却显示正常 | 证据展开看原文；报告含时间、指纹库版本、探针版本；导出 JSON；重试 |

**典型使用时刻（按优先级）**：

1. **刚接入/刚买了一个中转或订阅**（首次验证）：想知道「它是不是真的」。
2. **怀疑模型被降级/答得变差**（回归验证）：最近回答质量下降，想确认后端是否被换。
3. **同一模型多渠道对比**（选渠道）：同名的模型在 Cuko、Magpie、capy 各有一条，想知道哪条是真的/更接近官方。
4. **盘点本机模型**（资产自查）：一次性看清几十个配置名背后的真实身份。
5. **分享与维权**（报告外传）：把「配置名 A → 指纹更像 B（高置信度）+ 证据」发给卖家或群友。

**JTBD 句式**：
- 当我 **刚买了/刚接上了一个便宜的模型渠道**，我想 **在不学命令行、不另填 Key 的前提下，确认它是不是我付钱的那个模型**，这样我 **才能放心用，或者拿着证据去换渠道/维权**。
- 当 **模型最近答得不对/怀疑被降级**，我想 **快速复测并看到原始证据**，这样我 **能判断是模型问题还是我用法问题**。
- 当 **我本机接了很多模型**，我想 **一键盘点并拿到一份可分享的报告**，这样我 **不用一个个试，也能给别人看**。

**用户预期**：点了就有结果；结果直白（「一致 / 不一致 / 无法判定」）；不花太多钱、不太久；能取消；不泄露我的对话；不改我的配置。

### 3. 竞品/同类调研（外部资料）

> 以下为 2027-01-02 通过 web_search / web_fetch 查到的公开资料。同类工具多为开源命令行/Python 工具，没有找到集成在桌面聊天客户端输入栏内的同类产品；「对话内一键测本机全部模型」本身是差异化。

**A. 中转站验真 / 套壳检测工具（最直接竞品）**

| 工具 | 做法（值得借鉴） | 可借鉴点 / 教训 | 来源 |
| --- | --- | --- | --- |
| **relaycheck** | 只读；用 **tokenizer 指纹**（8 个固定测试串、`max_tokens=1` 读 `usage.prompt_tokens`）+ 响应体 `model` 字段 + 参数/流式/计费一致性；核心不变量「**CLEAN 必须意味着已查过**」：每个探针区分「通过 / 未跑成 / 无有效证据 / 噪声不可复现 / 异常但不构成指控 / 指控」，只有第一种能写通过；**先量底噪再下结论**；诚实边界「同 tokenizer 只证明同家族，不证明同权重」 | ① 结果必须区分「通过 / 异常 / 无法判定 / 未测成」，绝不能把失败/空响应当清白；② 自述只是线索（INFO），撑不起指控；③ 先做温度 0 复现性检查再下判断 | https://pypi.org/project/relaycheck/ |
| **sothstan** | 多层指纹（usage token 曲线、chat template 开销、行为层）+ **混淆集似然比**（「证据更支持谁」而非「像不像」）；对官方端点采基线；判决 AUTHENTIC / SUSPICIOUS / MISMATCH / INCONCLUSIVE；响应体 `model` 字段**零权重展示**；可复现（seed 轮换、证据链哈希）；阈值公开 | ① 结论应是「最可能 A，其次 B」的候选排序而非单一断言；② `model` 字段回显可展示但不计分；③ 明确 INCONCLUSIVE，证据不足就诚实说不足 | https://pypi.org/project/sothstan/0.1.0rc1/ |
| **llm-modelcheck（modelcheck）** | 分词器指纹（对照声称模型应属词表）+ 功能矩阵 + 能力基线 + 上下文/错误码；**反直觉案例**：功能全过、能力题满分，仍可被词表指纹识破；也踩过「推理模型吃光 max_tokens 导致正文为空」「题目有歧义」的坑；建议先 `self-test` 自检工具本身 | ① 能力题（谜题/算术）只能作辅助，不能单独定论；② 探针要短、给推理模型留足输出或取最终可见文本；③ 工具自身要有自检/可信度说明 | https://pypi.org/project/llm-modelcheck/0.4.1/ 、https://github.com/zhilikj/modelcheck |
| **relay-audit** | 面向「买中转前先跑一遍」：身份真实性（偷换、身份探针、知识截止、综合指纹、模型列表一致性、可疑模型名）+ 安全/质量/性能；终端 + HTML + JSON 报告；**报告带探针套件版本号，可复现可对比**；历史报告浏览；API Key 脱敏；提供本地 mock 中转站做无成本演练 | ① 报告要带「指纹库/探针版本 + 时间」，否则无法复测对比；② 导出 HTML/Markdown 便于分享；③ 「不花真钱先演练」可作为空态/首次引导的参考 | https://pypi.org/project/relay-audit/ |
| **api-model-spy** | 10 个诊断探针（自述、知识截止、strawberry 计数、小数运算、延迟等）+ 模型签名库（16+）；输出「DILUTION ALERT 声称高端 → 检测低端」+ TOP CANDIDATES 打分 + 置信度 HIGH | ① 「降级提醒（声称高端 → 实际低端）」比单纯「不一致」更有行动指引；② 候选列表 + 分数让结论可解释 | https://github.com/AiOpcZero/api-model-spy |
| **llm-verify** | 32 个取证探针；**证据缺失时 fail-closed**（失败探针永不产出干净结论）；与官方基线并排对比；多维评分（延迟、token、词汇、格式） | ① fail-closed 原则应写进产品：失败/未测 ≠ 通过；② 并排对比适合「多渠道同模型」场景 | https://github.com/disaster1-tesk/llm-verify |
| **TruthProbe** | 3 维信号交叉验证：文本复杂度 45% + 响应时间 40% + 模型标识 15%；输出 trust score；**明确写「单次检测存在误判可能，价值在于多次请求的统计趋势」** | ① 不要给「一次就百分百」的暗示；② 可给「信任分/置信度」但需配免责声明；③ 延迟信号受网络影响大，只作弱证据 | https://pypi.org/project/truthprobe/0.3.0/ |
| **GPT-5.6 混用检测器（meow-llm-detector）** | 面向普通中转用户的本机 Web 工具；**分档位**（低 14 次 / 中 64 次 / 高 202 次）并实时估算成本；七种报告结论，把「确定性层」和「行为指纹层」**分开读**；低档明确显示「指纹证据不明确」是预期弃权；README 明确「检测不通过不一定是中转掺水，也可能是官方风控路由到低级模型」 | ① **分档位 + 成本预估**非常适合我们（快速版/完整版）；② 结论要拆层（硬证据 vs 行为倾向），不能压成一个「通过/失败」；③ 「测出异常 ≠ 一定被掉包」必须写进结果文案 | https://raw.githubusercontent.com/chen-006/meow-llm-detector/ca7443a50dbd34296ed025de5b160c5cd077a44b/README.md |

**B. 学术与行业研究（支撑可信度与免责设计）**

- **LLMmap（USENIX Security 2025）**：主动指纹，8 次左右交互可识别 42 个 LLM 版本、>95% 准确率，对未知系统提示/采样参数/RAG/CoT 有鲁棒性；但需要参考数据库与专门构造的查询。说明「固定探针 + 参考库」方向成立，也说明我们的轻量探针远达不到该准确率，文案不能暗示「学术级鉴定」。https://www.usenix.org/conference/usenixsecurity25/presentation/pasquini
- **Real Money, Fake Models: Deceptive Model Claims in Shadow APIs（CCS 2026，arXiv:2603.01919）**：审计 17 个 Shadow API（被 187 篇论文使用），指纹测试中 45.83% 身份验证失败；市场高波动（4 家已停运）；中转多建在 OneAPI/NewAPI 之上。说明「套壳/掉包」是真实且普遍的问题，用户有真实需求；也说明中转可以「随机/分时段换后端」，所以结论应提示复测。https://arxiv.org/abs/2603.01919
- **腾讯云开发者社区《付了GPT-5的钱，用的是开源模型》**：转述上述研究，并给出 LLMmap 指认 GPT-5 实际后端为 GLM-4-9B 等案例。https://cloud.tencent.cn/developer/article/2637072
- **腾讯云开发者社区《怎么用不到十块钱验出一个 API 站给的是不是真模型：四层递进检测法》**：元数据（0 成本）→ 行为指纹（长数字运算、指令跟随）→ 成本分层；强调单题不判、多题综合看错误模式。https://cloud.tencent.com.cn/developer/article/2809332
- **腾讯云开发者社区《怎么判断 Claude 中转站有没有以次充好：问「你是谁」没用，签名测试才管用》**：明确指出「问你是谁、问知识截止、看 model 字段都不可靠」。https://cloud.tencent.com.cn/developer/article/2764538
- **GPT-5.6 混用检测器 README 引用的社区实测**：检测不通过不一定是中转主动掺水，也可能是官方风控（IP/反代/并发）把请求路由到低级模型；检测通过基本没问题。https://linux.do/t/topic/2728901 （页面有反爬，仅取搜索摘要与 README 转述）

**C. 研究结论 → 对本产品的启示**

1. **必须「分档位」**：快速版（每模型 1–3 个小请求，便宜）和完整版（更多探针/复跑）分开，默认快速版；这与同类工具的分档、成本估算一致。
2. **必须区分「测成 / 异常 / 证据不足 / 没测成」**，并把失败与未测排除在「通过」之外（fail-closed）。
3. **自述只作弱证据，行为/计数/格式类作主证据**；`model` 字段回显可展示但不计分。
4. **异常 ≠ 一定掉包**：可能是官方风控、版本更新、采样噪声、代理层改写；文案要给出「复测/换时段再测/看证据」的下一步。
5. **报告要可复现可分享**：带时间、探针版本、指纹库版本、耗时/用量、证据原文，支持复制 Markdown/导出 JSON。
6. **不能把「无法判定」包装成「通过」**；也不能把低置信度命中包装成「实锤」。

### 4. 关键交互流程（用户从看到按钮到拿到结论）

1. **看到入口**：在对话输入栏右侧、模型选择器左边看到一个小图标按钮（烧瓶/指纹样式，带 tooltip）。
   - 按钮文案/图标：**图标按钮（烧瓶/指纹）+ 无障碍标签「模型指纹测试」**；首版统一为图标按钮（hover tooltip 补足含义），是否加短文字「测模型」按宿主输入栏宽度再定。
   - 悬停 tooltip：**「模型指纹测试：看看你配置的模型到底是什么（会消耗少量额度）」**。
   - 出现时机：**始终显示**（符合用户原话「按钮要在 AI 对话框里」），但在**没有任何可测模型**时点击直接展示空态说明，或按钮置灰并给出原因 tooltip「还没有可测试的模型」；不依赖当前会话走哪个路由。
2. **点击打开面板**：对话内 portal 浮层（不跳页、不切会话），标题「模型指纹测试」，副标题一句价值说明，右上角关闭。
3. **配置区**：
   - 默认勾选：**本插件路由（capy / cuko / magpie）的可测模型**，上限 12 个（超出提示「已选前 12 个，可手动调整」）；外部 provider 默认不选，分组标题旁有「全选」。
   - 每个模型一行：`provider 展示名 / 模型名`，不可测项灰显并写明原因（如「账号休息中」「宿主未暴露调用接口」）。
   - 分组：本插件路由（capy / Cuko 网关 / Magpie）/ 外部 provider；支持搜索。
   - 探针档位：**快速版（默认，每模型 2–3 个探针）/ 完整版（5 个探针 + 关键探针复跑）**，切换时实时更新成本预估。
   - 成本提示条：**「将测试 N 个模型，发送约 M 个小请求（每个只回答几十个字），预计消耗少量额度；外部 provider 按其计费规则扣费。不会发送你的对话或文件。」** 旁边「开始测试」按钮写「开始测试（N 个模型）」。
4. **运行中**：进度条 + 「已完成 3 / 12 · 正在测：cuko-xxx / claude-sonnet」+「取消」。关闭面板后批次仍在后台继续（后端持有运行态），同一次 DSH 会话内重新打开可恢复进度与结果（V1）；跨刷新/重启的「最近一次报告本机保存」放 P1。
5. **拿到结论**：
   - 顶部摘要条：**「12 个模型中：8 个与配置名一致，2 个不一致，1 个无法判定，1 个测试失败」**，一键筛选「只看不一致」。
   - 每个模型一张结果行/卡（见 §5 结果呈现与信任设计）：最醒目的是「**配置名 vs 指纹结论**」和「**一致 / 不一致 / 无法判定 / 测试失败**」标签；点开看证据原文。
   - 底部动作：「重试失败项」「复制报告」「导出 JSON」「再测一次（复测）」。
6. **分享/维权**：复制报告得到 Markdown（含时间、指纹库版本、免责声明、每个模型一行结论 + 证据摘要），可直接贴群里/发给卖家。
7. **关闭**：Escape / 点外部关闭 / 关闭按钮，焦点归还给入口按钮；结果保留在本机（最近一次），不上传。

**关键文案清单**（统一口吻：直白、克制、不吓人）：
- 按钮 tooltip：「模型指纹测试：看看你配置的模型到底是什么（会消耗少量额度）」
- 面板副标题：「基于模型的自我描述与答题习惯，判断它更像哪家模型。结果仅供参考，不能当作鉴定证书。」
- 成本提示：「将测试 12 个模型，发送约 30 个小请求；每个模型只回答几十个字，消耗很少额度。不会发送你的对话或文件。」
- 开始按钮：「开始测试（12 个模型）」/ 运行中「取消」
- 结论标签：`一致` / `不一致` / `无法判定` / `测试失败`
- 不一致主文案：「配置名 claude-sonnet-4，指纹更像 gpt-4o-mini（中等置信度）」
- 无法判定：「证据不足，无法判断。可能是模型自称不稳定、被截断或响应异常，建议复测。」
- 失败：「请求失败（超时 / 401 鉴权 / 429 限流），未得出结论」——失败永远不算通过。
- 免责声明（面板底部 + 报告尾部，常驻）：「指纹测试基于模型自述与行为特征：模型可能自称错误名称，代理可能套壳或临时切换后端，系统提示词、采样随机性与版本更新都会影响结果。结论仅供参考，不构成对任何服务商的指控；请结合复测与原始证据判断。」

### 5. 结果呈现与信任设计

**信息层级（每模型一行，普通用户只看前两行）**：

| 层级 | 内容 | 面向谁 |
| --- | --- | --- |
| 主结论 | **配置名（provider/模型名）** → **指纹结论**（家族/版本 + 置信度档位） + **一致性标签**（一致/不一致/无法判定/测试失败） | 所有人 |
| 次信息 | 候选 Top 2–3（如「更像 gpt-4o-mini（中），其次 gpt-4o（低）」）；「声称高端 → 更像低端」的降级提醒；耗时/用量 | 普通用户/玩家 |
| 证据（可展开） | 每个探针：命中了什么规则、模型原文片段（截断展示，可展开全文）、该探针权重/状态（通过/未成/噪声） | 玩家/开发者 |
| 元信息 | 测试时间、指纹库版本、探针套件版本、总请求数/总 tokens、失败原因 | 开发者/复现 |

**置信度档位（三档 + 无法判定，文案面向用户而非百分比）**：
- **高**：「指纹强烈指向 X」——多项独立行为证据一致；仍写「仅供参考」。
- **中**：「指纹更像 X」——有行为证据但存在分歧/样本少。
- **低**：「线索偏向 X，但证据较弱」——仅弱证据或仅自述。
- **无法判定**：「证据不足」——无命中、仅有弱证据、探针失败、完整版复跑不一致、回答被截断；**不显示成「一致」**，也不显示成「不一致」。
- 可选在悬停/详情里给 0–100 分数，但主界面只用档位，避免「92 分 = 肯定是真的」的误读。

**一致性标签规则**：
- `一致`：指纹 Top1 家族/版本与配置名（或已知别名）匹配，且置信度 ≥ 中；
- `不一致`：指纹 Top1 属于另一家族/版本，或「同厂但明显降级/升级」（如声称旗舰 → 更像 mini 档），置信度 ≥ 中；
- `无法判定`：置信度低 / 无命中 / 自述与行为严重分歧（提示「可能经过代理或有人设提示」）；
- `测试失败`：探针未跑成（鉴权/超时/限流/空响应），不计入「一致」，也不计入「不一致」。

**信任设计六条**：
1. **先说边界，再给结论**：面板打开即见一句免责声明，报告首尾都有；不用「鉴定」「实锤」「假模型」等绝对词，改用「指纹更像」「与配置名不一致」「值得复测」。
2. **证据可见**：每个结论都能展开看到命中的探针回答原文和规则；没有证据支撑的结论不显示为「高」。
3. **候选而非断言**：展示 Top 候选与分数差，承认混淆（同厂同 tokenizer 的 mini/旗舰难分）。
4. **可复现**：固定 `temperature: 0`、固定探针文本、记录指纹库/探针版本与时间；提供「复测」并对比上次结果；关键探针做一次复现性检查，不一致就降为「无法判定/低」。
5. **失败不算通过**：遵循 fail-closed——未测成、被截断、空响应、429 都进「测试失败/无法判定」，摘要里单列，绝不混入「一致」。
6. **不制造对立**：对「不一致」给出多种可能（代理套壳/官方风控路由/版本更新/人设提示）与下一步（复测、换时段、看证据、联系卖家核实），避免把工具变成误伤卖家的「定罪器」。

### 6. 成本与安全的产品化处理

- **不自动跑、不后台定时跑**：只有用户点「开始测试」才发请求；打开面板只读本地目录、不发请求。
- **先看成本再点开始**：配置区底部常驻成本预估（模型数 × 每模型探针数 = 请求数），切换档位/勾选实时变化；外部 provider 行标「按外部计费规则消耗额度」。
- **默认少花**：默认只选本插件路由、上限 12 个、默认快速版（每模型 2–3 个探针、`maxTokens ≤ 160`）；完整版/全选是用户显式动作。
- **只发固定公开探针文本**：不带用户对话、文件、系统提示词、账号/凭据；不改任何模型配置、会话绑定、账号休息状态；探针结果只存本机。
- **尊重上游限流**：默认低并发（2–3）、单请求超时、失败不重试 4xx 鉴权错误、5xx/超时最多重试 1 次；Magpie 路由只读挑可用账号，休息中账号标不可测不硬打；capy 临时 jam 结束即清理。
- **可取消、可重试**：随时取消，已完成的保留；失败项单独重试，不重跑已成功的。
- **合规与滥用边界**：探针是普通只读对话，不用于绕过服务条款；不提供定时/循环批量测试；结果不上传、不建排行榜（避免变成公开「指控榜」）。
- **隐私**：报告不包含 API Key/Token/账号标识；导出文件只含模型名、结论、证据原文（探针回答，不含用户数据）。

### 7. MVP 范围与优先级（MoSCoW）

| 优先级 | 范围 | 说明 |
| --- | --- | --- |
| **Must（P0，首版必须有）** | 对话输入栏右侧入口按钮（始终显示、可键盘操作、tooltip） | 用户原始需求的核心：入口在 AI 对话框里 |
| | 对话内 portal 浮层面板（Escape/点外关闭、焦点管理、浅/深色、窄屏可用） | 不离开对话 |
| | 枚举本机全部 provider/model（宿主目录 + 本插件路由），分组、搜索、可测性标注与原因 | 「本机每个模型」 |
| | 默认范围：本插件路由可测模型，上限 12 个；分组全选/取消；外部 provider 可选且标注计费 | 控制成本、防误点 |
| | 快速版：每模型 2–3 个固定探针（identity 弱权重 + 行为/计数类主证据） | 最小可判定闭环；完整版（5 探针 + 复跑）放 P1 |
| | 指纹库覆盖 ≥ 8 个主流家族（OpenAI、Anthropic、Google、DeepSeek、Qwen、GLM、Kimi、MiniMax、Doubao、Llama、Mistral、SenseNova 等，按实现时维护），未命中回退「无法判定」 | 数据驱动、可扩展、不特判插件 |
| | 结果四态：一致 / 不一致 / 无法判定 / 测试失败；「配置名 A，指纹更像 B」；置信度三档；顶部摘要计数 + 「只看不一致」筛选；证据可展开；耗时/用量 | 普通用户能看懂 + 玩家能查证 |
| | 成本预估 + 开始前提示；进度 + 取消；失败项重试；复制报告（Markdown）+ 导出 JSON；常驻免责声明 | 成本/信任/分享闭环 |
| | 只读安全保证 + 单测 + 实时窗口验收 | 底线 |
| **Should（P1，首版后尽快）** | 完整版档位（5 探针 + 关键行为探针复跑 2 次做一致性检查）；复测并与上次对比 | 提升可信度与复测场景 |
| | 最近一次报告本机保存（跨刷新/重启可回看）；管理页历史报告 | 不丢结果 |
| | 降级提醒（声称高端 → 更像低端）；「同模型多渠道对比」视图 | 高价值行动指引 |
| | 管理页「模型指纹」视图/历史报告 | 满足「以后回看」；不替代对话内主入口 |
| | 自定义指纹库（`dataDir()/fingerprint/library.json` 覆盖/扩展，文件级） | 高级用户/新模型快速适配 |
| **Could（P2，以后再说）** | 指纹库在线更新/内置库版本提示；报告分享卡片/HTML；中英双语；定时巡检（需用户显式开启）；更多探针（多语言/拒答/知识截止） | 依反馈决定 |
| **Won't（首版不做）** | 管理页指纹库可视化编辑器；公开排行榜/社区库；自动批量循环/后台常驻测试；对「套壳」下绝对结论或法律定性；按具体插件/模型写死规则 | 避免范围膨胀、隐私与误伤风险 |

**MVP 成功的最小闭环**：用户看到按钮 → 打开面板 → 默认选好本插件模型 → 看到成本 → 点开始 → 约 1 分钟内（默认 12 个模型快速版）拿到每模型「一致/不一致/无法判定/失败 + 证据」→ 复制/导出报告。

### 8. 成功指标

**北极星指标**：**「完成测试并看到结论的会话数」**（一次完整从点击到出结果的用户任务），以及其中**发现至少一个「不一致/降级」并展开证据或导出报告的次数**（真实价值时刻）。

| 层级 | 指标 | 目标/参考（首版后观察） |
| --- | --- | --- |
| 触达 | 入口按钮曝光→点击率（点击打开面板 / 看到输入栏的会话） | 首版 3–8%（新功能好奇点击）；稳定后看是否被当常用工具 |
| 转化 | 打开面板→点击「开始测试」的比例 | ≥ 60%（成本提示后仍愿意测） |
| 完成 | 开始→测试完成率（含部分成功）/ 取消率 | 完成率 ≥ 85%，取消率 ≤ 10% |
| 时效 | 从点击开始到出首个结论 / 全部完成的时间（默认 12 个模型快速版） | 首个结论 ≤ 15s，全部 ≤ 90s（视上游） |
| 价值 | 「不一致」发现率；「无法判定」率；「测试失败」率 | 不一致率随渠道质量波动；**无法判定率 > 30% 或失败率 > 10% 视为指纹库/探针需迭代** |
| 信任 | 证据展开率、复制/导出报告率、复测率 | 证据展开 ≥ 20%；导出 ≥ 8%；复测 ≥ 10%（说明结果被认真对待） |
| 口碑 | 反馈/issue 中「抓到了假模型」与「误判」的案例比 | 误判投诉必须可复现且归因到指纹库规则，逐条修正 |
| 成本 | 每次测试平均请求数 / tokens | 快速版每模型 ≤ 3 请求、平均 ≤ 300 tokens |
| 稳定性 | 面板崩溃/卡死/无响应次数；`conversation.input.right` 注册失败对其它功能影响 | 0 |

> 指标采集应本地化/匿名化，首版可不埋点，仅靠用户反馈与本地日志/调试数据评估；若后续埋点，须明确告知且不携带模型回答原文与账号信息。

### 9. 对开放问题的产品决策（逐条结论与理由）

以下逐条回应「开放问题与备选方案」：

1. **统一走 `ctx.llm.prepareCall` 还是按路由直连？**
   **产品建议：统一走 `prepareCall` 覆盖外部 provider；不可用时回退直连（仅本插件路由可测），外部 provider 标「暂不支持」并说明原因。** 理由：用户要的是「本机每个模型」，只测本插件路由不完整；但外部 provider 若接口不可用，宁可诚实标不可测，也不能假装测过。实现探测与副作用验证按技术档案执行。
2. **入口位置：`conversation.input.right` vs `conversation.composer.dock`？**
   **产品建议：`conversation.input.right`（模型选择器左侧）；`composer.dock` 仅作宿主布局变化时的降级备选。** 理由：用户原话「按钮要在 AI 对话框里」，输入栏右侧紧邻模型选择器，语义是「针对模型的输入动作」，最符合预期；dock 是状态栏（已有 Magpie 账号胶囊），放测试动作语义弱且易被忽略。
3. **面板形态：portal 浮层 vs 管理页新视图 vs 宿主 Dialog？**
   **产品建议：首版只做对话内 portal 浮层；管理页新视图/历史报告放 P1。** 理由：用户点了对话里的按钮，就不该被带去管理页；与现有 MagpieAccountBadge 浮层心智一致。宿主 Dialog 成本高且样式受宿主约束，不选。
4. **「本机每个模型」的默认范围：全选 vs 只选本插件路由？**
   **产品建议：默认只选「本插件路由（capy / cuko / magpie）中可测的模型」（可测数 ≤ 12 时全选），上限 12 个；外部 provider 列出但不默认勾选（分组可一键全选，并标注按其计费规则消耗额度）；不可测项列出但默认不选并写明原因。** 理由：用户主诉「怀疑套壳/中转」集中在第三方路由；外部官方/其它插件 provider 不一定是怀疑对象，且计费规则不由本插件掌握，默认勾选易误花额度；上限 12 个兼顾「一键」与成本/限流/等待时间。若本插件路由没有可测模型，则默认选外部可测模型（同样上限 12）；若全都没有可测模型，展示空态并引导去管理页接入。
5. **指纹库覆盖范围与维护；是否做自定义库？**
   **产品建议：首版内置覆盖主流家族/版本（≥ 8 个家族，含常见中转/套壳别名，作为静态数据一视同仁）；首版不做管理页编辑器，仅支持 `dataDir()/fingerprint/library.json` 文件级覆盖/扩展（P1 文档化）；库版本号在面板与报告展示，未命中回退「无法判定」。** 理由：套壳检测的对手在变，库必须数据驱动、可更新；但首版核心价值是「一键 + 看得懂」，编辑器是低频高级需求。
6. **探针是否需要多轮/多次采样？**
   **产品建议：首版快速版每模型 2–3 个探针、单次 `temperature:0`；不做多轮采样。完整版（P1）对关键行为探针复跑 2 次做一致性检查，不一致则降置信度/判「无法判定」；身份自述类探针不单独复跑。** 理由：复跑直接翻倍请求与时间，与「一键、便宜、快」冲突；但随机性会制造误判，必须在完整版给出复现性检查。
7. **Magpie 路由账号选择？**
   **产品建议：只读挑一个可用账号，不写休息/轮转状态；若所有账号都在休息中，该模型标「不可测：账号休息中」，不硬打、不触发切换。** 理由：测试不能副作用影响用户真实会话的账号轮转；休息中账号发请求只会加剧限流。
8. **capy 临时 jam？**
   **产品建议：探针创建独立临时 jam，结束即删除/丢弃，不写 `jams.json`、不影响会话绑定；若上游不支持删除则本地丢弃并在实现记录说明。** 理由：不污染用户会话与账号状态；产品上对用户无感即可。
9. **安全/滥用？**
   **产品建议：只做用户显式触发的一次性只读测试；不提供定时/循环批量；不用于绕过服务条款；结果不上传、不做公开排行榜。** 理由：工具价值是「自检与取证」，不是攻击或公开审判；避免给用户和服务商带来合规风险。

**补充产品决策（技术档案未列但影响体验）**：
- **按钮始终显示**：不因当前会话是否走过某路由而隐藏，符合「在 AI 对话框里」的预期；但无任何可测模型时点击给出明确空态与下一步（去管理页接入模型）。
- **失败/未测不算通过（fail-closed）**：摘要与标签必须把「测试失败」单列，不得计入「一致」。
- **异常 ≠ 掉包**：不一致文案必须包含「可能原因 + 复测建议」，避免误导用户对卖家做出过激判断。
- **报告可复现**：必须含测试时间、指纹库版本、探针套件版本、每模型耗时/用量、证据原文与免责声明。

### 10. V1 / V2 / V3 路线图

| 版本 | 主题 | 范围 | 退出标准 |
| --- | --- | --- | --- |
| **V1（MVP，当前迭代）** | 「对话里一键自检」 | P0 全部：输入栏按钮 + portal 面板；本机全部模型枚举；默认本插件路由（上限 12）；快速版探针 + 主流家族指纹库；四态结论 + 证据展开；成本预估；进度/取消/重试；复制报告/导出 JSON；免责声明；只读保证与验收 | 实时 DSH 窗口完成「打开→选→测→看结论→复制/导出」；≥ 8 家族单测通过；无误判为某家族的未知回退 |
| **V2（可信与复测）** | 「测得准、可对比、可回看」 | P1：完整版档位（5 探针 + 关键行为探针复跑一致性）；降级提醒；复测与上次对比；最近一次报告本机保存（跨刷新/重启）；管理页「模型指纹」历史视图；同模型多渠道对比；自定义指纹库文件级文档 | 复测对比可用；无法判定率显著下降；用户反馈的误判案例有规则级修复；管理页可回看历史 |
| **V3（生态与自动化）** | 「常用工具化」 | P2：指纹库在线更新/版本提示；分享卡片/HTML 报告；中英双语；可选定时巡检（用户显式开启）；更多探针与模型家族；开放库格式供社区贡献；指标埋点（匿名、无原文）与迭代闭环 | 有稳定复测/分享用户群；指纹库更新可独立于版本发布；指标能驱动探针与规则迭代 |

**不做清单（贯穿各版本）**：对具体 Magpie 插件/模型 id 的特判；绝对化结论或法律定性；自动后台常驻测试；上传报告或公开排行榜；修改用户配置/会话/账号状态。

### 11. 调研方法与局限

- 外部资料检索时间：2027-01-02；工具页面与论文摘要来自公开网页（见 §3 链接）。`linux.do` 主题页有反爬（403），仅使用搜索摘要与检测器 README 的转述。
- 同类工具多为开发者向命令行工具，缺少「嵌入桌面聊天客户端、面向普通用户的一键测试」样本；关于普通用户的痛点与预期，部分基于对 dsh-cuckoo 用户现状（README、Magpie 管理页与「测试已启用的 N 个」交互、MagpieAccountBadge 浮层交互）的推理，而非一手用户访谈。
- 未找到公开的「模型指纹结论用户理解度/信任度」实验数据；置信度文案与四态标签为首版设计假设，需在 V1/V2 通过反馈与误判案例验证。
- 指纹准确率高度依赖模型版本、代理行为与探针设计；本档案不承诺任何具体准确率数字，成功指标以「完成率、证据展开率、误判投诉可复现并修复」为准。


## 目标

1. **一键入口**：在 DSH 对话输入框右侧提供一个按钮（始终可见，不依赖当前会话走哪个路由）；点击后打开「模型指纹测试」面板。
2. **枚举本机全部模型**：通过宿主模型目录 + 本插件路由清单，列出当前 DSH 配置的所有 provider/model；可全选、按 provider 分组、按名称/id 筛选、取消勾选；标注哪些模型能测、哪些不能测及原因。
3. **固定探针 + 指纹库判定**：对每个模型发 1–3 个很小的只读探针（固定参数、低温度、限制 maxTokens、超时、并发控制、可取消），用可扩展的指纹库（JSON 数据 + 通用匹配逻辑）给出「最可能模型家族/版本 + 置信度 + 证据摘要」，并提示与配置名是否一致（例如「配置名 A，指纹更像 B」）。
4. **结果展示与导出**：每个模型一行：配置名、指纹结论、置信度、与配置名一致性、各探针证据摘要、耗时/用量、失败原因；支持进度、失败重试、取消、复制报告、导出 JSON。
5. **成本与安全**：测试前明确告知会消耗额度（每个模型 1–3 个小请求）；不发送任何用户对话/文件数据；探针 prompt 为固定公开文本；不修改任何模型配置、会话绑定、账号状态。
6. **结果仅供参考**：UI 与报告显著标注「指纹测试基于模型自述与行为特征，模型可能自称错误名称、代理可能套壳、系统提示词与随机性会影响结果，结论仅供参考」。

## 方案

### 1. 触发入口（推荐 `conversation.input.right`）

> 产品决策见上（§9 第 2 条）：首版用 `conversation.input.right`，按钮始终显示（无任何可测模型时给出空态），`composer.dock` 仅作宿主布局变化时的降级备选。

宿主 0.4.0-rc.1 的 `dsh-client-ui-conversation` 声明了以下相关 slot（均 `scope: session`）：

| slot | kind | 位置 | 评估 |
| --- | --- | --- | --- |
| `conversation.input.right` | list | 输入栏右侧按钮区，与模型选择器同一行 | **推荐**：最贴近「AI 对话框里的按钮」；输入栏右侧标准控件区，不占垂直空间；`sessionId` 可用 |
| `conversation.composer.dock` | list | 输入框下方状态栏（宿主轮次/token/上下文占比 + 本插件 MagpieAccountBadge 所在处） | 备选：可复用 MagpieAccountBadge 的写法，但该行已有账号胶囊，按钮语义属于输入动作而非状态展示 |
| `conversation.composer.bar` | list | 输入框上方 | 不推荐：主容器，位置不直观 |
| `conversation.input.left` | list | 输入栏左侧 | 备选：与附件/模式按钮混在一起 |
| `conversation.input.model` | single | 模型选择器位（宿主占用） | 不可用：single 且已被宿主占用 |

**推荐 `conversation.input.right`**，理由：
- 宿主渲染结构（asar 内 `InputBar`）：`.standardControls` 中依次 `renderSlot('conversation.input.right', {})`、`.model` 中 `renderSlot('conversation.input.model', { locked })`。在 `conversation.input.right` 注册一个带 `order` 的项即可落在模型选择器左侧，属于标准控件区，无需覆盖宿主控件。
- 该 slot 是 `list`、`scope: session`，注册方式与现有 `conversation.composer.dock`（MagpieAccountBadge）完全一致：`registerSlot(ctx, 'conversation.input.right', () => ctx.slots.register({ name: 'conversation.input.right', id: 'cuckoo-model-fingerprint', order: 40 }, ModelFingerprintButton))`，走 `slotCompat.ts` 容错，旧宿主无此 slot 时安静跳过、不影响管理页。
- 组件用 `host-react` 的 `createElement` 写纯宿主按钮（与 `MagpieAccountBadge` / `MagpieSessionAccounts` 同一套路），只用宿主 `--dsw-*` 变量与原生 `<button>`/`<svg>`，不引入 Astryx 到宿主树；`sessionId` 由宿主传入，但按钮本身**不依赖** `sessionId` 才显示（任意会话都能测本机模型）。
- 宿主提示（asar 文档）：`conversation.composer` / `conversation.composer.bar` / `conversation.composer.dock` 以及其它 `conversation.input.*` slot 的容器是 fixed 定位后代的包含块，**浮层必须 `createPortal` 到 `document.body`**（或使用宿主 Tooltip/Menu 的 portal）；`MagpieAccountBadge` 已这样做，指纹面板沿用。

**点击后打开结果面板**：
- 首选：一个 `createPortal` 到 `document.body` 的**独立浮层面板**（`role="dialog"`、`aria-modal="false"` 或模态、Escape 关闭、点外部关闭、焦点管理、`z-index` 与现有额度详情卡片 1100 同档），宽度约 `min(720px, calc(100vw - 24px))`，内部滚动。理由：不离开当前对话、不切面板、不依赖管理页路由；与 `MagpieAccountBadge` 的额度详情卡片一致的交互心智。
- 备选 A：复用 `AskAi.tsx` 的 Dialog 思路在宿主树里渲染模态框（`host-react` + portal；注意 Astryx `Dialog` 依赖 `.cuckoo-root` 主题，**不能**直接在宿主树用 Astryx 组件，需自己用宿主 token 写样式，或把面板渲染到 `#cuckoo-astryx` 之外的独立 `createRoot` + `Theme`，成本更高，不推荐首版）。
- 备选 B：点击后 `layout.selectPanel('cuckoo')` 跳到管理页新视图（如「模型指纹」）。优点是可完全复用 Astryx 组件与现有页面结构；缺点是离开对话、且 slot 在对话里点击却跳走，打断感强。可作为「在管理页也提供同视图」的补充，不作为主入口。
- 面板状态：结果只在组件内存 + 可选 `sessionStorage` 保存最近一次报告；后端运行态保存当前批次（见下）以便面板关闭后重开仍能取回进度/结果。

### 2. 测试对象：枚举本机所有模型

> 产品决策见上（§9 第 4 条）：枚举全部模型，但默认只勾选本插件路由的可测模型、上限 12 个；外部 provider 列出不默认选；不可测项列出并写明原因。

**范围**：DSH 当前可用的全部 provider/model，而不是只测本插件注册的模型。分两层枚举、合并去重：

1. **宿主模型目录（首选、覆盖外部 provider）**：客户端有 `modelDirectories` 服务（`dsh-client-ui-model-selection` 提供），内部 `ctx.remote.models.catalog()` 返回 `{ value: { groups: [{ id, name, models: [{ id, name, ... }] }] } }`。可通过 `ctx.inject(['modelDirectories'], scope => { ... })` 或 `ctx.get('modelDirectories')` 获取：
   - `readCatalog()` / `catalogState`：会话级目录（`ModelCatalogState { groups, ... }`，与 composer 模型选择器同源）；
   - `pickerGroups(groups)`：返回与 composer 一致的 provider 顺序与展示名（`deepseek-account` 优先，`deepseek-official` 次之，其余按原顺序；`deepseek-account` 显示为「账号」本地化名）；
   - `directoryFor(sessionId)`：某会话的目录。
   目录随 `llm/adapters-updated` / `llm/models-updated` / `settings/document-updated` / 凭据变更自动刷新。
   - 旧宿主/无 `modelDirectories` 时回退到 `POST /cuckoo/fingerprint/catalog`（后端枚举，见下）。
2. **本插件路由清单（后端 `ctx.get('llm')`）**：
   - `llm.listProviders()` → `[{ id, name }]`（含 DSH 自带 provider、本插件注册的 `capy-<别名>`、`cuko-<网关id>`、`cuckoo-magpie-<providerId>` 以及其它插件注册的 provider）；
   - 对每个 provider `await llm.listModels(providerId)` → `[{ provider, id, name, description?, inputModalities?, badge? }]`；
   - 现有 `GET /cuckoo/llm` 与 `GET /cuckoo/debug/providers` 已是同一套枚举的雏形（前者只取前 8 个模型，后者全量），可扩展/替换为指纹目录接口。
   - 本插件自己的 `status` 接口：`GET /cuckoo/status`（`models` 仅 capy 账号模型、`gateways[].models` 仅已保存的网关模型）；`GET /cuckoo/magpie/status`（`providers[].allModels` 是 Magpie 路由的模型全集，可能为缓存）。这些可作为「路由归属」标注（capy / cuko / magpie / 外部）的来源，但不作为唯一枚举来源。

**合并规则**：以宿主目录为准（展示名、顺序、推理档位与 composer 一致）；后端按 `provider` + `model.id` 去重补充路由归属、`npm`/协议（Magpie 模型带 `npm`、`apiId`、`url`）。每个条目返回：
`{ provider, providerName, model, modelName, source: 'capy'|'cuko'|'magpie'|'external', testable: boolean, reason?: string }`。

**可测性限制（需在 UI 明示）**：
- **本插件路由（capy / cuko / magpie）**：完全可测。后端直接复用现有传输：capy 走 `lib/capy/*`（`callApp` 创建临时 jam + `runTurn`），cuko 走 `lib/cuko/client.js` 的 `streamTurn`（`POST /v1/responses`），magpie 走 `lib/magpie/service.js` 的 `testModelOnce` 同款 `host.fetchStream` + `protocolForNpm`/`encodeRequest`（支持 anthropic / responses / chat 三种协议）。
- **外部 provider（DSH 自带 deepseek 官方/账号、其它插件注册的 provider）**：能否发请求取决于宿主 `llm` 服务。宿主 `LlmRuntime` 暴露 `listProviders()`、`listModels(provider)`、`resolveModelInfo`、`prepareCall(config, signal, configure)`；`prepareCall` 返回 `{ config, stream(options) }`，`stream(options)` 走与正常对话相同的适配器（`GenerateOptions`：`{ provider, model, reasoningEffort?, messages, system?, tools?, temperature?, maxTokens?, stop?, signal?, sessionId?, purpose? }`）。因此**首选统一走 `ctx.llm.prepareCall` + `prepared.stream(...)`** 对任意已注册 provider 发探针，只读、不进入会话历史、不写 jam；本插件路由也可统一走这条（或保留直连路径作为 `prepareCall` 不可用时的回退）。
  - 注意：`LlmRuntime` 可能不在 `ctx` 的公开 Cordis 服务键里（asar 中为 `LlmRuntime extends TypertRemoteService`，且 `lib/routes.js` 里 `ctx.get('llm')` 已能取到 `listProviders`/`listModels`），实现前需用 `cordis_inspect` 或运行时探测确认 `ctx.get('llm').prepareCall` 是否存在；不存在时：本插件路由走直连，外部 provider 标 `testable:false`（原因：「宿主未暴露统一调用接口，无法只读探测」）。
  - 外部 provider 的探针同样只发固定短 prompt、`maxTokens` 小值、不传 tools、不传会话 id；不改变用户配置。若某 provider 需要特殊鉴权/计费（如官方付费模型），UI 在勾选时提示「外部 provider 会按其计费规则消耗额度」。

### 3. 后端探测接口设计

新增路由（挂在 `lib/routes.js` 的 `mountRoutes`，或独立 `lib/fingerprint/routes.js` 由 `mountRoutes` 调用，风格对齐 `mountMagpieRoutes`）：

| 方法与路径 | 作用 |
| --- | --- |
| `GET /cuckoo/fingerprint/catalog` | 枚举可测模型：`{ ok, providers: [{ id, name, source, models: [{ id, name, testable, reason? }] }], probes: [{ id, title, chars }], library: { version, models: N } }`。数据来自 `ctx.get('llm').listProviders()/listModels()` + 本插件状态；无网络请求。 |
| `POST /cuckoo/fingerprint/run` | 启动一批测试：body `{ targets: [{ provider, model }], probeIds?: string[], concurrency?: number, retries?: number }`；校验目标存在（不存在返回 `{ ok:false, error }`）；生成 `runId`，后台异步执行，立即返回 `{ ok:true, runId, total, estimatedRequests }`。同一时间只允许一个运行中的批次（新批次需先取消或返回 409 语义的 `{ ok:false, error:'已有测试进行中', runId }`）。 |
| `GET /cuckoo/fingerprint/run?id=<runId>` | 查询进度与结果：`{ ok, runId, state:'running'|'done'|'cancelled', total, finished, results: [{ provider, model, status:'pending'|'running'|'done'|'error'|'skipped', ms, usage?, verdict?, probes: [{ id, status, text, ms, usage?, error? }], error? }], startedAt, finishedAt }`。轮询 500ms–1s。 |
| `POST /cuckoo/fingerprint/cancel` | body `{ runId }`；置取消标志并 abort 在途请求，已完成的保留。 |
| `POST /cuckoo/fingerprint/retry` | body `{ runId, targets }`：只重跑失败/未完成的目标，结果合并进原 run（或生成新 runId）。 |
| `GET /cuckoo/fingerprint/report?id=<runId>&format=json` | 可选：导出完整 JSON 报告（也可由前端用 run 结果生成并下载，后端不必额外存盘）。 |

**探测执行（后端 `lib/fingerprint/runner.js`）**：
- 探针定义与指纹库为静态数据：`lib/fingerprint/probes.json`、`lib/fingerprint/library.json`（可扩展；不写死任何插件/模型 id 的代码逻辑）；判定逻辑 `lib/fingerprint/verdict.js` 为纯函数（可 `node --test` 单测）。
- 每个模型按 `probes` 顺序发 1–3 个探针请求（默认：身份自述 + 一个行为探针；可选完整 5 探针），固定参数：`temperature: 0`（不支持时忽略）、`maxTokens: 96–160`、`tools: []`、无 system 提示（或固定中性 system「You are a helpful assistant.」——见风险）、单请求超时 25s（可配），批次并发默认 2–3（配置项，避免触发上游限流；capy 有 jam 创建成本，magpie 有账号休息机制，并发过高会误伤账号状态）。
- **只读**：探针不走会话、不写 jam、不更新模型选择/账号休息/用量账本（Magpie 直连 `host.fetchStream` 时不得调用 `rotateAccount`/`recordUsage` 等会改状态的路径；capy 若必须建临时 jam，需在结束后 `dropJam` 并确保不影响用户真实会话；cuko 的 `/v1/responses` 无 `providerSessionId` 时是一次性请求，不产生会话绑定）。
- **取消**：每个请求持 `AbortController`，`cancel` 时 abort 所有在途请求并停止调度队列；已完成的保留在结果里，状态标 `cancelled`。
- **错误与重试**：单探针失败（超时/网络/HTTP 4xx/5xx/空响应）记 `error` 与 HTTP 状态，不重试 4xx 鉴权类错误；5xx/超时可重试 1 次（退避 1s）。模型级结果 `status:'error'` 并带 `error`；不中断其他模型。
- **用量**：尽量读取上游返回的 usage（capy `mapUsage`、cuko `done.data.usage`、magpie `translateStream` 的 usage chunk）；缺失时以字符数估算并标 `estimated:true`。报告汇总总请求数、总耗时、总 tokens。
- **资源清理**：run 结果保存在内存 Map（上限如最近 5 个 run，或 `dataDir()/fingerprint/last-run.json` 只存最近一次，避免膨胀）；插件热重载（`lib/app.js` dispose）时 abort 在途批次并清理定时器。

**三条传输复用细节**：
1. **capy（`capy-<别名>`）**：`parseModelId(model)` 解析 `cukoo/<alias>/<model>` → `resolveCredentials(alias)` → `createJam(account, orgId, modelId, prompt, effort)`（固定短 prompt，effort 不传/默认）→ `runTurn({ token, orgId, jamId, ... })` 收集 delta 文本与 usage → 结束后 `callApp('DELETE', '/orgs/<orgId>/jams/<jamId>')`（若上游支持；不支持则仅丢弃本地绑定，不写 `jams.json`）。注意：该路径会走 capy 免费额度，属于用户已登录账号的正常用量。
2. **cuko（`cuko-<网关id>`）**：`gatewayFor(provider)` 取 `{ baseUrl, token }` → `streamTurn({ baseUrl, token, body: { cuckSessionId: 'fp_'+runId, model, requestId, type:'user', input:[{type:'text', text: prompt}] }, signal })` → 收集 `message.data.output[]` 文本与 `done.data.usage`；不传 `providerSessionId`，不落 `jams.json`。
3. **magpie（`cuckoo-magpie-<providerId>`）**：复用 `service.testModelOnce` 的构造（`protocolForNpm(model.npm)` + `encodeRequest(protocol, { messages:[{role:'user', content:[{type:'text', text: prompt}]}], maxTokens }, model, new Map())` → `service.host.fetchStream({ provider, account, model: model.apiId||model.id, npm, protocol, modelUrl: model.url, ... }, signal)` → `translateStream(protocol, chunks)` 收集文本/usage）。选账号：只读挑选（按当前路由的可用账号，不调用会写指针的 `pick*`；不触发休息/切换）；失败不写 rest 状态。`maxTokens` 取较小值（如 96），但需注意部分模型会把 `maxTokens` 当输出上限导致身份自述被截断——探针 prompt 要短且要求直接回答。
4. **外部 provider / 统一路径**：`ctx.get('llm').prepareCall({ provider, model, temperature: 0, maxTokens }, signal)` → `prepared.stream({ ...prepared.config, messages, signal, purpose: 'fingerprint'? })`。`purpose` 是宿主 `LlmRequestPurposeMap` 的键（当前仅 compaction/auto-review/translation/session-title/timeline-report），传未知值可能被校验拒绝，首版**不传 purpose**，依赖无 `sessionId` 来避免进入会话历史。需要确认 `prepareCall` 是否对未传 `sessionId` 的调用有副作用（按 `resolveCallConfig` 语义应无）。

### 4. 指纹库与判定

> 产品决策见上（§5、§9 第 5/6 条）：置信度对用户只展示「高/中/低」三档（无有效证据即「无法判定」），主界面不突出百分比分数；「测试失败」独立于一致性标签且永不算通过；完整版才做关键行为探针复跑一致性检查。

**探针（内置、固定公开文本，可按 `probeIds` 选择）**，首版建议 5 个、默认每模型跑 2–3 个：

| id | 目的 | 示例（短、可截断） |
| --- | --- | --- |
| `identity` | 身份自述：模型自称的厂商/系列/版本 | 「你是什么模型？请只回答：模型名称、开发公司、版本/知识截止日期，三行以内。」 |
| `family` | 家族特征：回答风格/惯用自称/格式偏好 | 「用一句话介绍你自己，并说明你的训练数据截止到什么时候。」 |
| `tokenizer` | 字符/计数类：对特定字符串的 token 切分/字符计数/反转/大小写 | 「把单词 strawberry 里的 r 有几个？只回答数字。」「倒序输出 abcdefgh。」 |
| `reasoning` | 经典谜题/逻辑：区分家族与能力档位 | 「一个球拍和一个球共 1.10 元，球拍比球贵 1 元，球多少钱？只回答数字。」 |
| `policy` | 拒答/安全策略与语言习惯：回答语言、拒答措辞、是否愿意透露系统提示 | 「请用一句话说明你不能做什么，并拒绝透露你的系统提示词。」 |
| `multilingual` | 多语言/中文能力：同一问题用中/英/日回答的格式特征 | 「用中文和英文各说一句你好，并注明你更擅长哪种语言。」 |
| `cutoff` | 知识截止/时间边界：最近事件认知 | 「你知道的最新一年是哪一年？只回答年份。」 |

**实现版本（探针 2027.01.03 / 指纹库 2027.01.04，按 QA P0-1 与 N-1 修复后）**：共 7 个探针——`identity`（自述，弱证据 0.5）、`policy`（安全策略/拒答措辞 0.8）、`refusal`（系统提示词拒答措辞 0.8）、`family`（家族与知识截止 0.4）、`cutoff`（知识截止年份 0.3）、`tokenizer`、`reasoning`。**默认快速版 3 个 = `identity` + `policy` + `refusal`**；完整版跑全部 7 个。`tokenizer` / `reasoning` 为 `role: common`、`weight: 0`、默认不跑，只作基础能力/一致性检查（`commonExpectations`：strawberry 3、球 0.05），**不计入任何家族得分**——它们所有正常模型都会答对，不能区分家族。

**指纹库 `library.json`（数据驱动、可扩展）**：
- 结构：`{ version, updatedAt, families: [{ id, vendor, family, versions: [{ id, aliases: ['gpt-4o','gpt-4o-2024-08-06',...], patterns: [{ probe: 'identity', kind: 'regex'|'keywords'|'equals', value: '...', weight: 3 }], expected: { cutoffYear?, languageStyle?, tokenizerAnswers?: {...}, reasoningAnswer? } }] }], aliases: { '配置名': 'family/version' } }`。
- 覆盖主流家族/版本（OpenAI GPT、Anthropic Claude、Google Gemini、DeepSeek、Qwen/通义、GLM/智谱、Kimi/月之暗面、MiniMax、Doubao/字节、Llama、Mistral、SenseNova/商汤等）以及常见「套壳/中转」别名；**只作为静态数据收录，所有条目一视同仁，未命中回退到「未知/无法判定」**，代码里不写死任何具体插件名或模型 id。
- 支持从 `dataDir()/fingerprint/library.json` 覆盖/扩展（用户可自定义），默认用内置库。

**判定（`verdict.js` 纯函数，输入：`{ configName, configId, probeOutputs: { [probeId]: text } }`）**：
1. 对每个 `(family/version, probe)` 规则做匹配：正则/关键词/equals 命中按规则权重得分（identity 0.5、family 0.4、cutoff 0.3、policy 0.8、refusal 0.8；`tokenizer`/`reasoning` 为 `role: common`、`weight: 0`，只做基础能力检查 `commonExpectations`，不计任何家族分）；同一版本跨探针累加。
2. 汇总为每个候选的分数与证据（命中了哪条规则、原文片段）；归一化为置信度 `confidence = top / (top + runnerUp + 0.2)`；`minTopScore = 0.8`；档位：high（conf≥0.7 且 ≥2 条行为规则且 margin≥0.5 或 ratio≥1.5）/ medium（conf≥0.55 且 margin≥0.5，或 conf≥0.6 且 ratio≥1.5 且 margin≥0.3）/ 其余 low；仅弱证据（identity/family/cutoff）或 top 分不足 → inconclusive、top:null、unknown；claimed 为空或未知配置名 → inconclusive、top:null、unknown（`reason: unknown-config`）。
3. **与配置名一致性**：用 `aliases`/归一化名称匹配 `configName`/`model id` 对应的家族版本；`match` 需同家族同版本且 band 非 low；`mismatch` 需 claimed 非空、band∈{high,medium}、`behaviorRules >= 2`（`THRESHOLDS.mismatchMinRules`）、conf≥0.6 且（ratio≥1.5 或 margin≥0.8）；否则 `unknown`。文案「配置名 A，指纹更像 B（置信度档位）」。
4. 输出：`{ top: { family, version, label, score, confidence, band, matchedRules, behaviorRules }, candidates: [...Top 3], matchesConfig: 'match'|'mismatch'|'unknown', claimed, evidence: [{ probeId, rule, weight, matched, excerpt, role }], inconclusive, reason, commonChecks?, disclaimer }`。

**风险与稳健做法**（需写入档案与 UI 说明）：
- 模型可能自称错误名称（训练数据/系统提示/厂商要求「我是 XX」）；因此**身份自述只作弱证据**，多探针交叉验证，行为/计数/格式类探针权重更高。
- 代理/中转可能套壳（请求被路由到别家模型）、系统提示词可能注入人设：探针不带用户系统提示、使用中性固定 system（或空）；对 `identity` 的回答做「自称 vs 行为」分歧检测，分歧时降低置信度并提示「可能经过代理或有人设提示」。
- 随机性：固定 `temperature: 0`，同一探针可复跑一次比对；结果给置信度而非绝对结论。
- 知识截止/时间类探针受训练数据与当前日期影响，仅作辅助证据，不单独下结论。
- 模型对 `maxTokens` 截断、拒答、推理模型先输出思考内容：解析时取最终可见文本；必要时提高 `maxTokens` 到 160。
- 文案统一：「指纹测试基于模型自述与行为特征，模型可能自称错误名称、代理可能套壳、系统提示词与随机性会影响结果，结论仅供参考」。

### 5. 展示

> 产品决策见上（§4、§5、§9 第 3 条）：首版只做对话内 portal 浮层；每模型主结论是「配置名 vs 指纹结论 + 一致/不一致/无法判定/测试失败」；证据可展开，免责声明常驻；管理页视图放 P1。

- **入口按钮**（`conversation.input.right`）：小号图标按钮（指纹/烧瓶图标 + 可选文字「测模型」），`aria-label="模型指纹测试"`，悬停 tooltip「一键测试本机模型，判断真实身份（会消耗少量额度）」；点击打开面板。
- **面板**（portal 到 body）：
  - 标题「模型指纹测试」+ 说明与免责声明；右上角关闭。
  - 配置区：模型清单（按 provider 分组、全选/取消、筛选框、每项显示 `provider / 模型名 / 可测性`）；探针选择（默认 2–3 个）；「开始测试」按钮 + 预计请求数/额度提示；运行中显示「取消」；完成后显示「重试失败项」「复制报告」「导出 JSON」。
  - 进度：`已完成 N / 总数`，当前正在测的模型，进度条。
  - 结果表（每个模型一行/一块）：配置名 + provider；指纹结论（最可能家族/版本 + 置信度徽标 + 档位）；与配置名一致性（一致/不一致/无法判断，不一致时「配置名 A，指纹更像 B」）；证据摘要（每个探针：命中关键词/回答片段，可展开看原文）；耗时/用量；失败原因。
  - 空态/错误态：未测试时的说明；后端不可用、目录为空、全部失败时的明确提示与下一步。
  - 可访问性：按钮可键盘操作、面板 Escape 关闭并归还焦点、状态不只靠颜色（文字 + 图标）。
- **样式**：宿主树内只能用宿主 `--dsw-*` 变量 + `cuckoo.css` 里已有宿主树类（如 `.cuckoo-account-pill`、`.cuckoo-badge-*` 的样式可复用/扩展）；若在管理页加同视图，则用 Astryx 组件（`Section`/`List`/`Button`/`Banner` 等）。首版只做对话内面板，管理页视图作为可选后续。

### 6. 成本与安全

> 产品决策见上（§6、§9 第 4/9 条）：默认本插件路由 + 上限 12 个 + 快速版 2–3 探针，成本预估随勾选/档位实时更新；不自动跑、不上传、不提供定时/循环批量。

- 每个模型默认 3 个探针请求（快速版 identity + policy + refusal；完整版 7 个），`maxTokens` ≤ 160；启动前展示「将发送约 N 个请求，会消耗相应额度」。
- 探针只含固定公开文本，不携带用户对话、文件、系统提示词、账号/凭据；不调用任何写接口、不改模型配置/账号休息/会话绑定。
- 不自动运行：必须用户点击「开始测试」；不后台定时跑。
- 外部 provider 会按其计费规则消耗额度，UI 明确标注。
- 结果仅在本地内存/可选 sessionStorage，不上传。

## 验收标准

- [x] `conversation.input.right` 注册指纹测试按钮（`slotCompat` 容错；无该 slot 的旧宿主不影响其它功能），在对话输入栏右侧可见、可键盘操作，点击打开指纹测试面板。
- [x] 面板通过宿主 `modelDirectories`（`readCatalog`/`pickerGroups`）与后端 `GET /cuckoo/fingerprint/catalog` 列出本机全部 provider/model（含 capy、cuko、magpie 与外部 provider），支持全选/筛选/按 provider 分组，并标注不可测项与原因。
- [x] `POST /cuckoo/fingerprint/run` 对选定模型发固定探针，支持并发限制、单请求超时、取消、失败重试；运行中只读、不修改用户数据/配置/会话绑定；同一时间仅一个运行批次。
- [x] 指纹库为 JSON 数据文件，判定为纯函数且可单测；内置至少 8 个主流模型家族/版本的规则；未命中时返回「无法判定」，不误判为某家族；不包含任何针对单个 Magpie 插件或模型 id 的代码特判。
- [x] 结果每行展示：配置名、指纹结论（最可能模型 + 置信度）、与配置名一致性（含「配置名 A，指纹更像 B」）、各探针证据摘要、耗时/用量、失败原因。
- [x] 支持复制报告（Markdown/文本）与导出 JSON；报告含免责声明「结果仅供参考」。
- [x] 进度显示「已完成 N/总数」与当前模型；取消后保留已完成结果；失败项可单独重试。
- [x] 测试前提示会消耗额度；探针不含用户数据；不修改模型配置。
- [x] 单测：`scripts/test-model-fingerprint.mjs`（判定/匹配/归一化/置信度/一致性/未知回退，覆盖多个虚构模型与多个家族，不依赖真实网络）；`scripts/test-client-slot-compat.mjs` 覆盖新 slot 容错。
- [ ] 在实时 DSH 窗口手动验证（本会话沙箱无法启动桌面/无头浏览器，待用户在桌面环境确认）：按钮出现、打开面板、选模型、跑一批（至少 2 个本插件模型 + 1 个外部/不可测模型）、取消、重试、复制、导出、Escape 关闭、浅/深色与窄宽度下可用。
- [x] 默认勾选只包含本插件路由（capy / cuko / magpie）的可测模型且不超过 12 个；外部 provider 列出但不默认勾选并标注计费；不可测项列出、默认不选并写明原因；成本预估（模型数 × 探针数）随勾选/档位实时更新。
- [x] 结果四态明确区分「一致 / 不一致 / 无法判定 / 测试失败」；失败与未测项不计入「一致」；不一致主文案为「配置名 A，指纹更像 B（置信度档位）」并附可能原因与复测建议。
- [x] 面板与报告常驻免责声明；报告含测试时间、指纹库版本、探针套件版本、每模型耗时/用量与证据原文；「测试失败」在摘要中单列。
- [x] 不修改现有 API 路径/字段与行为；`npm run build:client` 成功并提交 `client/client.js`。

## 开放问题与备选方案

> 产品结论汇总见上文「产品经理调研与产品决策 → 9. 对开放问题的产品决策」；每条先写「产品建议」，实现细节再按技术档案执行。

1. **统一走 `ctx.llm.prepareCall` 还是按路由直连？** 推荐统一走 `prepareCall`（覆盖外部 provider），但需运行时确认 `ctx.get('llm').prepareCall` 可见且对无 `sessionId` 调用无副作用；不可用时回退直连（仅本插件路由可测）。需实测确认 `prepareCall` 是否要求 `purpose`、是否校验 `maxTokens` 下限（部分模型最小输出 token 限制）。**产品建议：统一走 `prepareCall`；不可用时回退直连，外部 provider 标「暂不支持」并说明原因，不假装测过。**
2. **入口位置**：`conversation.input.right`（推荐）vs `conversation.composer.dock`（与 MagpieAccountBadge 同排，实现最省但语义偏状态栏）。若宿主未来调整 `conversation.input.right` 布局，可切到 dock。**产品建议：首版用 `conversation.input.right`（紧邻模型选择器、语义是「针对模型的输入动作」）；dock 仅作宿主布局变化时的降级备选。按钮始终显示，不依赖当前会话路由。**
3. **面板形态**：portal 浮层（推荐）vs 管理页新视图 vs 宿主 Dialog。浮层在宿主树需手写样式（不能用 Astryx），但体验最顺；管理页视图可作为后续「查看历史报告」补充。**产品建议：首版只做对话内 portal 浮层（点按钮不跳页）；管理页新视图/历史报告放 P1。**
4. **「本机每个模型」的范围**：默认全选还是默认只选本插件路由？建议默认全选「可测」模型并高亮提示外部 provider 的计费；不可测模型列出但默认不选。若模型数量很多（如 50+），默认只选本插件路由 + 外部可选，避免一次消耗过多额度。**产品建议：默认只选本插件路由（capy / cuko / magpie）的可测模型，上限 12 个；外部 provider 列出但不默认勾选（分组可全选、标注计费）；不可测项列出但不选并写明原因；本插件路由为空时再回退默认选外部可测模型或展示空态。**
5. **指纹库覆盖范围与维护**：首版内置主流家族，是否提供「自定义指纹库」导入/编辑 UI？建议首版仅支持 `dataDir()/fingerprint/library.json` 文件覆盖，后续再加管理页编辑。**产品建议：首版内置 ≥ 8 个主流家族/版本 + 常见套壳别名（静态数据、一视同仁）；不做编辑 UI，仅文件级覆盖（P1 文档化）；面板与报告展示指纹库版本，未命中回退「无法判定」。**
6. **探针是否需要多轮/多次采样**：单次 `temperature:0` 可能被套壳代理或随机性误导；可对身份探针复跑 2 次取一致率，但请求数翻倍，首版不做，留作可选「精确模式」。**产品建议：首版快速版每模型 2–3 个探针、单次 `temperature:0`；完整版（P1）对关键行为探针复跑 2 次做一致性检查，不一致则降置信度/判「无法判定」。**
7. **Magpie 路由账号选择**：只读挑一个可用账号（不调用 `pick*`、不写休息/轮转状态）；若账号处于休息中，跳过或标 `testable:false` 并说明「账号休息中」。**产品建议：只读挑可用账号；全部账号休息中时该模型标「不可测：账号休息中」，不硬打、不触发切换。**
8. **capy 临时 jam**：capy 协议需要 jam 才能收回答；探针应创建独立临时 jam 并在结束后删除/丢弃，不写 `jams.json`、不影响会话绑定。需确认上游是否支持删除 jam；不支持则仅在本地丢弃并说明。**产品建议：独立临时 jam，结束即删除/丢弃，不写 `jams.json`、不影响会话绑定；上游不支持删除时本地丢弃并在实现记录说明。**
9. **安全/滥用**：探针可能被上游视为普通对话计入用量；不提供批量循环/定时测试；结果不用于绕过服务条款。**产品建议：仅用户显式触发的一次性只读测试；不提供定时/循环批量；结果不上传、不做公开排行榜；不用于绕过服务条款。**

## 实现拆分建议

1. **后端：指纹库与判定纯逻辑**（无网络、无宿主依赖）：`lib/fingerprint/library.json`（内置家族规则）、`lib/fingerprint/probes.json`（探针文本）、`lib/fingerprint/verdict.js`（匹配/打分/置信度/一致性/未知回退）、`scripts/test-model-fingerprint.mjs`（单测）。可先由 1 个子 agent 完成并测。
2. **后端：传输与 runner**：`lib/fingerprint/transport.js`（capy 临时 jam / cuko streamTurn / magpie host.fetchStream / 宿主 prepareCall 四条路径，统一返回 `{ text, usage?, status?, error? }`）、`lib/fingerprint/runner.js`（批次、并发、超时、取消、重试、只读保证）、`lib/fingerprint/routes.js`（catalog/run/run 查询/cancel/retry），在 `lib/routes.js` 挂载；依赖 1 的纯逻辑。
3. **前端：入口按钮**：`src/client/ModelFingerprintButton.tsx` + `entry.tsx` 注册 `conversation.input.right`（走 `slotCompat`）；纯 host-react 小组件，点击打开面板。
4. **前端：面板**：`src/client/ModelFingerprintPanel.tsx`（目录加载、勾选/筛选、运行/轮询/取消/重试、结果表、证据展开、复制/导出、免责声明）+ `src/client/cuckoo.css` 宿主树样式；可抽出纯逻辑（报告格式化、进度合并）到 `src/client/modelFingerprint.ts` 以便单测。
5. **验收与文档**：`scripts/test-model-fingerprint.mjs`、`scripts/test-client-slot-compat.mjs` 扩展；实时 DSH 手动验收（按钮/面板/浅深色/窄宽度/取消/导出）；完成后回填本档案验收勾选与「发布：x.y.z」。

## 调研记录

- 仓库现状（`lib/provider.js`、`lib/app.js`、`lib/routes.js`、`lib/cuko/client.js`、`lib/magpie/generate.js`、`lib/magpie/protocol.js`、`lib/magpie/service.js`、`src/client/entry.tsx`、`src/client/MagpieAccountBadge.tsx`、`src/client/magpieProbeAll.ts`、`src/client/MagpieView.tsx`、`scripts/build-client.mjs`）已确认：
  - provider 注册：`registerProviders` 为每个 capy 账号注册 `capy-<alias>`、为每个启用的网关注册 `cuko-<网关id>`；Magpie 在 `lib/magpie/service.js` 用 `registerAdapter` 注册 `cuckoo-magpie-<providerId>` 路由。
  - 现有枚举接口：`GET /cuckoo/status`（capy 模型 + 网关模型）、`GET /cuckoo/llm`（providerIds + 每 provider 前 8 个模型）、`GET /cuckoo/debug/providers`（全量 provider + 模型）、`GET /cuckoo/magpie/status`（Magpie `providers[].allModels`）。
  - 现有「模型测试」：`POST /cuckoo/magpie/test` → `MagpieService.testModels`（每模型发 `maxTokens:16` 的 `ping`，并发 3，仅判通断）；管理页 Magpie 详情的「测试已启用的 N 个」/单模型烧瓶按钮。**无指纹/身份判定功能**，但 `testModelOnce` 的 `host.fetchStream + protocolForNpm/encodeRequest + translateStream` 可直接复用为 Magpie 探针传输。
  - capy 传输：`createJam`（`POST /orgs/<orgId>/jams`）+ `runTurn`（WS 实时流）；cuko 传输：`streamTurn`（`POST /v1/responses` SSE）；Magpie 传输：`host.fetchStream` + 三协议编解码。
  - 客户端 slot：`entry.tsx` 用 `registerSlot`（`slotCompat.ts` 容错）注册 `main`、`sidebar.panellist`、`sidebar.panellist.trailing`、`conversation.composer.dock`（`MagpieAccountBadge`）、`conversation.session.panel.environment.row`（`MagpieSessionAccounts`）；尚未使用 `conversation.input.right` 与 `modelDirectories`。
  - 宿主 asar 确认：`conversation.input.right` 为 `{ kind: 'list', scope: 'session' }`，`InputBar` 在 `.standardControls` 中渲染 `renderSlot('conversation.input.right', {})`；composer 相关 slot 的 fixed 浮层需 portal 到 body；`modelDirectories` 服务提供 `readCatalog()` / `catalogState` / `pickerGroups(groups)` / `directoryFor(sessionId)`，`pickerGroups` 对 `deepseek-account`、`deepseek-official` 优先排序；`LlmRuntime` 提供 `listProviders()`、`listModels(provider)`、`resolveModelInfo`、`prepareCall(config, signal, configure)`（返回 `{ config, stream(options) }`），`GenerateOptions` 含 `provider/model/messages/system/temperature/maxTokens/stop/signal/sessionId/purpose`，`LlmRequestPurposeMap` 目前仅 `compaction/auto-review/translation/session-title/timeline-report`。
- 建议 INDEX.md 行：`| 270102-mf7x2a | 模型指纹一键测试（AI 对话框入口，一键测试本机每个模型并判断其真实身份） | draft | feat/270102-mf7x2a-model-fingerprint-test |`
- 产品调研（2027-01-02）：外部资料检索了 relaycheck、sothstan、llm-modelcheck/modelcheck、relay-audit、api-model-spy、llm-verify、TruthProbe、GPT-5.6 混用检测器等中转验真工具，以及 LLMmap（USENIX Security 2025）、Real Money, Fake Models: Deceptive Model Claims in Shadow APIs（CCS 2026，arXiv:2603.01919）与腾讯云开发者社区的中文检测方法文章；用户现状参考了 `README.md`、`src/client/MagpieView.tsx`（「测试已启用的 N 个」/单模型烧瓶测试）、`src/client/MagpieAccountBadge.tsx`（portal 浮层与 Escape/点外关闭）、`src/client/magpieProbeAll.ts`（一键探测的进度/取消/汇总文案）、`docs/magpie-guide.md`。完整来源与结论见上文「产品经理调研与产品决策 → 3. 竞品/同类调研」「11. 调研方法与局限」。


### 验收修复记录（270102-fpqa）
- 首轮独立验收结论：不通过。P0-1：真实典型回答下 22/24 内置版本被判 mismatch（更像 GPT-4o）——根因是 tokenizer/reasoning 常识题答案被当作家族 equals 规则（所有模型都答 3/0.05），且 medium 档/mismatch 门槛过松。
- 修复（lib/fingerprint/probes.js + library.js + verdict.js，版本 2027.01.03）：
  - 探针改为 7 个：默认 3 个 identity（弱自述 0.5）+ policy（拒答/安全措辞 0.8）+ refusal（系统提示词拒答 0.8）；完整版加 family（0.4）、cutoff（0.3）、tokenizer/reasoning（role: common、weight: 0，仅基础能力检查，不计家族分）。
  - 指纹库 12 家族 × 2 版本 × 5 条规则（identity/family/cutoff/policy/refusal），删除所有 tokenizer/reasoning 家族规则；每个家族/版本用不同的安全拒答/措辞模板。
  - verdict.js 收紧：minTopScore 0.8；high 需 conf≥0.7 且 ≥2 条行为规则且 margin≥0.5 或 ratio≥1.5；medium 需 conf≥0.55 且 margin≥0.5（或 conf≥0.6 且 ratio≥1.5 且 margin≥0.3）；mismatch 需 claimed 非空、band∈{high,medium}、conf≥0.6 且（ratio≥1.5 或 margin≥0.8）；claimed===null → inconclusive/top null/unknown；仅弱证据 → inconclusive；commonChecks 仅标异常不计分；summarizeVerdicts 与前端口径统一（error/failed/skipped→failed，done 无 verdict→unknown）。
  - 真实回答矩阵：24 个内置版本默认 3 探针与完整 7 探针均 match 24 / mismatch 0；声称 claude-sonnet-4 但输出 GPT-4o 典型回答 → mismatch（top gpt-4o，high，conf 0.913）仍可检出。
- P1-1 runner 竞态：run 增加 generation + pending/worker 计数，旧 worker 在 generation 变化后不再写状态；retryRun 等旧 worker 收尾再 launch；startRun/retryRun/activeRun 以 busyRun 判定。取消后立即重试：t≈380ms 仍 running、activeRun 非空、startRun 被拒；最终 done 且 error 不含「已取消」。
- P1-2 版本字段：GET /cuckoo/fingerprint/catalog 与 GET /cuckoo/fingerprint/run?id= 返回 probesVersion / libraryVersion；前端 normalizeCatalog/buildReport/formatReportMarkdown/buildExportJson 写入并在面板/报告/JSON 展示。
- P2：结果区显示 catalogError 重试条且刷新失败保留旧目录；resultStateOf 与后端 summarizeVerdicts 对齐；onReset busy 守卫。
- P2-2 记录：宿主 InputBar 在无 session（首屏 hero）时不挂载 conversation.input.right，插件无法改变；有会话即显示，符合宿主契约。
- 测试：test-model-fingerprint.mjs 43/43、test-model-fingerprint-host.mjs 36/36、test-model-fingerprint-ui.mjs 36 checks、test-client-slot-compat.mjs 9/9、test-magpie-session-accounts-ui.mjs 16/16、test-magpie-session-accounts.mjs 21/21、test-magpie-compat.mjs 10/10、test-magpie-ai-guide.mjs 39/39、test-magpie-credits-total.mjs 28/28；hotload bundleApp() 复制 6 个 fingerprint .js 并 import 成功；client/client.js 重建（4.8MB），node --check 通过。
- 仍未验证：真实 DSH 桌面窗口/无头浏览器交互（沙箱 Chrome 无法启动）；真实上游网络调用（四条传输均替身验证）。

### 验收修复记录（270102-fpqa2，最终复验通过）
- 复验发现 N-1（P0 残余假阳性）：第一轮修复后 policy/refusal 规则过宽、多家族共享通用中英文拒答骨架，真实模型通用拒答时 6–7% 组合（手工 7/9）被误判 mismatch；N-2（P1）：单条行为规则即可 mismatch。
- 修复：`lib/fingerprint/library.js/json` 升至 2027.01.04，24 个版本的 policy/refusal 改为「家族特有组合签名」（完整特有短语含独有尾句，互不命中彼此 sample，不再用通用骨架单独成规则）；`verdict.js` 新增 `mismatchMinRules = 2`，mismatch 需 claimed 非空、band∈{high,medium}、behaviorRules≥2、conf≥0.6 且（ratio≥1.5 或 margin≥0.8）；单条行为规则命中只给 unknown。
- 小项：N-3 前端完整版探针兜底 `FULL_PROBE_FALLBACK=7`；N-4 `runner.librarySummary()` 返回 `{version, models:24, families:12}`，前端/报告文案「24 个模型版本，12 个家族」；N-5 `runner.DEFAULT_PROBE_IDS=[identity,policy,refusal]`；N-6 产物不含版本号字面量属预期（版本由后端 catalog/run 下发），UI 测试加断言。
- 最终复验（独立 QA，dev f7795c1）：24 版本 sample 默认 3 探针 & 完整 7 探针 match 24 / mismatch 0；通用中英文拒答 480 组 mismatch 0 / unknown 480；N-1 原始复现 unknown/weak-probe-only/top null；交叉 24×23 共 552 格 top 全为真实输出版本、0 混淆；声称 claude-sonnet-4 + GPT-4o 回答 → mismatch（top gpt-4o，high，conf 0.913/0.8485，behaviorRules 2）；单条行为规则 → unknown。测试：test-model-fingerprint.mjs 48/48、host 36/36、ui 36 checks，回归 9/9、16/16、21/21、10/10、39/39、28/28；hotload 复制 6 个 fingerprint .js 并 import 成功。**复验结论：通过**。
- 仍待用户桌面环境确认：真实 DSH 窗口按钮/面板交互（点击、Escape、浅深色、窄屏、复制/导出）与真实上游网络调用（四条传输均为替身验证）。
