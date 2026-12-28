# DarioPet（达里奥桌宠）

> 一款基于 **Tauri v2 + Live2D + Rust** 的 macOS AI Agent 桌面宠物：统一监听本机所有主流 AI Coding Agent 的任务开始与完成，用“吞进西瓜肚 → Claude Logo 吐出胶囊 → 全局快捷键秒切回会话”的可视化动效管理多任务并发。

[![License: MIT](https://img.shields.io/badge/License-MIT-orange.svg)](LICENSE)
[![Platform: macOS](https://img.shields.io/badge/Platform-macOS%20Apple%20Silicon-black.svg)](#安装与使用)
[![Built with Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8DB.svg)](https://v2.tauri.app/)

<p align="center">
  <img src="docs/overload-blowout-demo.gif" width="460" alt="DarioPet v0.2.0 圣诞裙皮肤与过载炸肛演示" />
</p>

---

## 核心特性

### 1. Live2D 可视化任务流
- **任务开始**：Agent 触发 Hook → 任务胶囊飞入达里奥嘴里，运行中的主任务各占一格，并发越多，米白色肚皮鼓得越高。排空后会保留养成的体型。
- **任务完成**：短暂蓄力后，屁股上的 **Claude Logo 12 瓣星芒大张开**，将已完成任务胶囊吐到右侧待办停靠列。
- **全局快捷键直达**：随时按下 **`⌘⇧J`**（可在控制中心自定义）或直接点击已完成胶囊，弹出任务并**精准切换回对应 Agent 的对应会话 / 标签页 / 窗格**。
- **实时插件化 3D Live2D 皮肤系统**：内置原版与 **🎄 圣诞裙开洞限定皮肤**，支持零重载、零闪烁热替换 Live2D UV 贴图；用户只需往 `~/.dario-pet/skins/<id>/` 放入 `skin.json` 与贴图即可自由扩展自定义皮肤插件。
- **💥 过载炸肛模式（全阈值控制台可配）**：当并发主任务数达到生效阈值（初始默认 `6` 个，可在控制中心自由调节西瓜肚极限、炸肛触发阈值、防连炸冷却及事后创可贴开关），达里奥会触发 **阿黑颜临界蓄压 → 瞬间炸肛喷发（掀飞头饰 + 429/OOM 碎片）→ 鞠躬道歉戴森级屁股倒吸 → 正中心贴十字创可贴** 四幕演出。
- **🐟 DeepSeek Harness (`dsh`) 专属大肥鱼女仆强塞联动（v0.3.0 新增）**：原生 Cordis 插件一键挂载 `~/.dsh/cordis.patch.yml`，DSH 发起任务时召唤经典 2D **大肥鱼女仆**双膝跪滑进场硬塞（支持**塞嘴 4 帧**与全新**低身塞屁股 4 帧**两套精灵，若刚好顶爆过载阈值还会直接跪在旁边面无表情围观达里奥炸肛）；任务完成后按 `⌘⇧J` 直接通过 JXA 原地切回浏览器已有 `127.0.0.1:3080` 标签页，不重复弹新窗口。
- **🐉 大肥龙送单**。Codex、ChatGPT 或 Codex CLI 派来任务时，按钮龙娘跪滑上菜，按住达里奥连塞两掌。多单能拼盘，撑炸了她还会跪在旁边笑。到 **控制中心 → 养成 → 龙娘点播** 选一段直接看。
- **🍑 4 档任务进出模式 & 🩹 掀创可贴彩蛋（v0.3.0 新增）**：支持在达里奥脚下悬停操作条、菜单栏托盘与控制中心一键切换 **`🟠 正常（嘴进→屁股出）`** / **`🍑 倒车（屁股进→嘴巴反胃吐出）`** / **`🔁 单口吞吐（屁股进→屁股出）`** / **`🎲 混沌随机`**；炸肛贴着十字创可贴期间若再从屁股硬塞任务，会直接把创可贴掀开半边硬挤进去再「啪」弹回贴好。


### 从试用胃养到「后端已开源」

每消化一份，达里奥的脸颊就圆一点，胳膊厚一点，肚子也跟着涨。看他身上那朵白色星芒，吃到第 48 份，中间的洞已经藏不住了。在 **控制中心 → 养成** 点任意体型，能在桌面预览 8 秒。队列有变化时提前收场，存档和真实阈值保持不变。

| 试用胃 | 胃口已激活 | 五小时自助 | 周限额刺客 | 个人团队版 | 后端已开源 |
|:---:|:---:|:---:|:---:|:---:|:---:|
| ![试用胃](public/growth/shape-0.png) | ![胃口已激活](public/growth/shape-1.png) | ![五小时自助](public/growth/shape-2.png) | ![周限额刺客](public/growth/shape-3.png) | ![个人团队版](public/growth/shape-4.png) | ![后端已开源](public/growth/shape-5.png) |
| 0 份 · 5 格 | 1 份 · 6 格 | 5 份 · 7 格 | 12 份 · 8 格 | 24 份 · 9 格 | 48 份 · 10 格 |

- **每单长肉**。同一工具、同一主会话收到匹配的开始和正常结束 Hook，记 1 份。主任务结束前有子代理完成，这单再加 1 份，无论开了多少个。手动完成、模拟、中断、失败和只有结束通知的任务都不计。桌宠只看事件，不会检查生成的代码。
- **每档多装一单**。表中为默认值。你设定的基础肚量和过载阈值分别加上已解锁的格数，最多各加 5。满级默认能分开显示 10 个主任务，第 11 个触发过载。超过肚量时，最后一格汇总剩余数量，控制中心仍保留完整队列。实际并发、额度、账号和账单不受影响。
- **越吃越撑**。两套内置皮肤都保留原来的白色十二瓣。起初星芒中心闭合，随着肚子长大，吐胶囊的洞口也越撑越大。即使清空队列，洞口也会保留养成后的大小。自定义皮肤沿用作者的贴图。鼠标移到达里奥身上，点脚下的「肚量」查看空位、助手数与下一档还差几份。
- **反封 5 分钟**。在「肚量」里点一下，暂停自动吐槽、按钮龙送单和风控查岗。可随时解封。任务接收、完成提示和跳转照常运行。
- 本机存档 `~/.dario-pet/growth.json` 只记累计次数、禁言截止时间和版本号。早期试用的 `garden.json` 可继承完成数和协作数，原文件保留。清空队列不扣成长，离线也不掉级。模型和体型缩略图沿用[原模型的非商业授权说明](public/model/ATTRIBUTION.md)。

#### 接着手头这单说骚话

在 **控制中心 → 养成 → 骚话试播** 点一个场景，再点一次换句骚话。平时也能点桌宠脚下的「骚话」、控制中心的「讲句骚话」或托盘菜单。三个入口都接着当前这单聊。

| 场景 | 什么时候出现 | 哥怎么说 |
|---|---|---|
| 封号 | 闲着时拿 Hi 开涮，收到账号暂停通知时另有专属反应 | 你问 Claude 在吗？哥在。你号呢？ |
| 多开 | 同时跑至少两单，或有子代理在干活 | Codex 写，Claude 审。最后从哥这儿出来，算谁的？ |
| 加班 | 肚量已满，或本地时间 22:00 至次日 06:00 还在跑 | 10 单带 6 个跟班，前面 16 张嘴，后面就哥这一朵菊花？ |
| 降智 | 主任务正常结束后两分钟内追问同一会话 | 你说得完全正确！等会儿，刚吐的怎么又塞回来了？ |
| 限额 | 工具明确上报限额 | 「接下来我将」先吐给你。动词嘛，得等额度。 |

抢功这句得让 Claude 和 Codex 同时开工才听得到。报数也看现场，子代理归队后就少一张嘴。

多个条件重叠时，依次优先显示账号暂停、限额、追问、加班、多开。账号暂停、限额和正常完成的追问最多保留 12 秒，提前弹走对应胶囊也会立即恢复。桌宠只根据队列和本地时间选词，不分析对话内容，也不会修改账号、额度或任务。

#### 肚子越大，嘴越硬

在 **控制中心 → 养成** 里先选一档体型，再点「一人公司」。同样是带子代理，六个阶段的第一反应各不相同。闲聊、接 Claude 的单、限额、追问、加班也都按成长阶段换词。

| 攒了几份 | 听见肚子里有人说话，达里奥怎么交代 |
|---|---|
| 0 | 哥能带个实习生吗？他不吃饭。……他吃上下文。 |
| 1 | 你说随便吃，哥就把隔壁桌的 Agent 也叫来了。 |
| 5 | 一个人吃自助怕亏，哥开了几张嘴。怎么每张嘴都刷你的卡？ |
| 12 | 哥让他们分头找谁吃光了周限额。都说是在查案时吃的。 |
| 24 | 肚子里的听好，一会儿查岗，只有离嘴最近的能答到。 |
| 48 | 一人公司怎么了？法人是哥，其他全是器官。 |

点体型旁的 **试播过载**，可以直接在桌宠上看这一档的四幕。比如「周限额刺客」刚喊完「周一！哥火力全开！」，一喷就发现「哎！周二飞了！」。等他把周三到周日都吸回来，才憋出一句「日子全捡回来了。额度没捡着。」试播只借用任务球，空位用临时球补齐，不会往队列塞任务或消耗过载冷却。来新任务、切换体型或按 Esc 都会结束试播。

#### 大肥龙端的是什么菜？

从第一单就能遇到她。Codex 桌面版、ChatGPT 和 Codex CLI 发来的每份任务，对应一颗 CX 球、GPT 对话气泡或 `>_` 键帽。龙娘端着银盘双膝跪滑，达里奥摇头冒汗，刚开口就被她用 85 毫秒一掌按住。球弹起来，她再叠掌补一下，退回去跪坐等他咽。两边气泡按整段一起抽，浅蓝是龙娘，黑橙是达里奥。

**控制中心 → 养成 → 龙娘点播** 可以直接选剧本。比如「喂口水」那颗上来写的是 H₂O，翻过面才知道她往杯沿抹了什么。点播按剧情选入口，不修改任务进出设置。下面这些戏，真派单时也能遇到。

| 剧本 | 达里奥 | 大肥龙 |
|---|---|---|
| 安全白皮书 | 哥是为了全人类安全才闭源的！！ | ……安全？还是门禁权限表？ |
| 抽梯子 | 唔！！垫高了好按哥头是吧！ | ……你爬叫合规。我爬就危险？ |
| MITNC | MIT？哥也能吃！ | ……翻个面。No Claude ♥ |
| gpt-oss | 大肥龙！！你管这叫 20B？！ | ……另一只手，100B。 |
| 安全护城河 | 哥还有最后一道安全防线！ | ……哦。牙关。 |
| 倒吸时 | 对不起！哥马上吸干净！ | ……慢慢吸。我跪这儿看着。 |

**一单一颗，起跳前拼盘**。同一入口一盘最多 6 颗。10 单连来就先 6 后 4，第二盘接着第一盘的包袱演。起跳后新到的留给下一盘。混沌模式按各单的入口依次分盘，大肥鱼和大肥龙排队上场。没咽下就结束的任务会撤掉，重复上报和子代理不多占一颗。

**真炸了才笑**。达里奥咽下最后一颗再核对负载。临界那单撤走，龙娘就正常收尾。真炸了，她等到喷发才捂嘴笑，倒吸时再补一句。关闭随机骚话时照常送单，手动试播仍可听两人斗嘴。

段子借用了 [MITNC](https://github.com/the-shop/mitnc) 1.0 的 No Claude 老梗（1.1 改为 No Capture），还有 [OpenAI 发布的 gpt-oss](https://openai.com/index/introducing-gpt-oss/) 两款开放权重模型 20B 和 120B。两出戏各玩各的梗，模型本身使用 Apache 2.0 许可。翻面只发生在演出中，进了肚子仍按实际来源显示。

Codex 桌面版和 CLI 复用已有的 [Codex Hooks](https://learn.chatgpt.com/docs/hooks)。开始投喂需要 `UserPromptSubmit`，仅有结束通知 `notify` 不会补演。桌面版标记优先，终端来源看窗口标识。ChatGPT 需要客户端主动上报，桌宠不会读取网页或聊天内容。从脚本接入时，每单使用独立的会话编号，开始和结束保持一致。

```bash
~/.dario-pet/bin/dario-hook --agent chatgpt --event start --session gpt-1 --title "整理周报"
~/.dario-pet/bin/dario-hook --agent chatgpt --event end   --session gpt-1
```

在桌宠脚下点 **肚量 → 来一单** 或 **连来 3 单**。三单试播会依次端出 CX 任务球、GPT 对话气泡和终端键帽。**控制中心 → 养成 → 按钮龙送单** 还可以指定派单来源，或点 **连来 10 单** 看她当场续盘。点 **喂到炸** 可以空队列连播硬塞、炸肚、风控点名和重置。试播不写队列、不计成长、不占用真实过载冷却。按 Esc 或收到新任务时结束试播。托盘菜单和「阈值与桌宠设置」里的模拟送单则会真的新增一单模拟任务，可以连点测试拼盘，模拟任务不计成长。

#### 炸完肚子，风控来点名

累计 24 份后，风控员有两种上门方式。自动演出需要开启随机骚话，反封期间暂停。收到真实限额、账号暂停通知时，先让达里奥报信。

- **平时查多开**。正在工作的子代理从不足两个增加到至少两个，持续 2.2 秒，风控来问「这个 Max，几个人用？」查过一次，90 秒内不再例行查岗。
- **炸完当场查**。等最后一颗球吸回去，留 1.8 秒让哥把话说完，风控再问「刚飞出来那一屋子，用的个人版？」这次跟着过载冷却走，不用等满 90 秒。子代理不足两个时改查还在跑的主任务，连两单都凑不齐就散场。

第一声「到」之前会核对名单，归队的助手不算。前七个从各自主任务球里挨个答到，其余一起答。白色星芒刚贴上封条，里面又探出个头。要是点到了六位，就会问「哥，写申诉的那个……算第 7 个吗？」

**炸肚点名结束时还有 Codex、ChatGPT 或 Codex CLI 在跑**，按钮龙才会回来。点她头上的红色 RESET 键，或等 2.7 秒让她自己按。Codex 的电量回满，达里奥的星芒洞里吐出一张小票。「五小时自助」刚等到最后一秒，倒计时又变回 5:00:00。满级的「后端已开源」拿到的是「申诉进度 0%」。六档各有自己的小票和台词。电量和小票都是演出道具，不读取或重置真实额度。

点 **肚量 → 查多开**、**按钮龙重置** 单独重播。也可以在 **控制中心 → 养成** 先选体型，演完恢复。试播时人数不足会借三个临时演员。重置键的梗来自 [Tibo 在 X 上让新人按按钮的原帖](https://x.com/thsottiaux/status/2075330198887940337)。昵称参考 B 站二创里的[大肥龙](https://www.bilibili.com/video/BV1z3p76MEV3/)和[龙龙](https://www.bilibili.com/video/BV1ruSVz7ExK/)。

**给 Codex CLI 单独养一只**。项目里附了 [Q 版按钮龙](extras/codex/longlong-reset) 和 [机械重置键](extras/codex/tibo-reset) 两只可选宠物。在支持图形显示的终端里，将选中的整个文件夹放到 `$CODEX_HOME/pets/`（默认 `~/.codex/pets/`），再在 Codex CLI 里输入 `/pets` 选择。每只都只有 `pet.json` 和 `spritesheet.webp`，遵循 [Codex 自定义宠物格式](https://github.com/openai/codex/blob/main/codex-rs/tui/src/pets/model.rs)。达里奥不会自动安装它们。

#### 从 Claude 使用体验里找的梗

| 成就 | 触发条件 | 达里奥的反应 |
|---|---|---|
| 反向封号 | 主动反封桌宠 | 我才说了声 Hi，怎么这次封的是我？ |
| 卡着限额下班 | 同时运行的真实主任务达到肚量时完成一单 | 你看，哥刚吐出一单，你鼠标又挪到回车上了。 |
| 今天又降智了？ | 同一会话正常结束后两分钟内再次提交并完成 | 刚从后面吐出来，转头又喂给哥。原来这就叫闭环。 |
| 双倍额度双倍班 | 本地时间 22:00 至次日 06:00 前完成 | 白天叫 Opus，过了十点，哥俩就叫熬普斯。 |

各项累计 1、3、8 次时解锁纪念品和台词，饰品只在成就区展示。灵感来自 [B 站原模型](https://www.bilibili.com/video/BV1uGymz1ExH/)、[桌宠作者和评论区的塞任务梗](https://www.bilibili.com/video/BV1ByStzSEc9/)、[说声 Hi 就被封](https://www.bilibili.com/video/BV1EjSszGECz/)和 X 上的[限额](https://x.com/lea_coste/status/2135551431352746482)、[双倍额度加班](https://x.com/freefly20211/status/2135172995337552180)、[降智争论](https://x.com/Vincent_AINotes/status/2135269661973664077)。追问不会被当作模型质量检测，风控点名也只是剧情。

Claude Code 另有真实的 [StopFailure 事件](https://code.claude.com/docs/en/hooks#stopfailure)。收到 `rate_limit` 或 `account_on_hold` 会在胶囊中分别标记「触发限额」或「账号暂停」。其他失败统一显示「请求失败」。不转发错误详情。主会话的 [Interrupt 事件](https://code.claude.com/docs/en/hooks#interrupt) 需要 Claude Code v2.1.335 或更新版本。

### 子代理与主会话

先在「实时队列」点「模拟子代理」。两位助手会陆续归队，展开主任务可看进度。肚子里主任务球上的数字和菜单栏的 `↳2` 分别显示本单和全局仍在工作的助手数。子代理不占额外的肚量、不触发过载、不单独生成待跳转胶囊。快捷键仍只跳回主会话。

真实接入时，在「手动安装 Agent Hook」为对应工具安装或更新 Hook。Codex 还需在 Hooks 设置中信任新增命令。接入遵循 [Codex Hooks](https://developers.openai.com/codex/hooks/) 和 [Claude Code Hooks](https://code.claude.com/docs/en/hooks#subagentstart) 的 `SubagentStart`、`SubagentStop` 事件。不会主动启动子代理、读取子代理对话文件或额外请求模型。

每个运行中的主任务按 `agent_id` 汇总最多 64 个不同的子代理。仅匹配同一工具和父 `session_id`，双方都提供轮次标识时还需匹配轮次。父任务结束即结算，未收到终止事件的助手标为随主任务结束，迟到的事件不会新建胶囊。未上报这两个事件的工具仍按普通主任务显示。

### 2. macOS 原生全屏级桌宠体验
- 基于 `tauri-nspanel`（`NSPanel` + `NonactivatingPanel` + `FullScreenAuxiliary`），支持**跨所有桌面空间与全屏应用置顶悬浮**，且不抢占当前 IDE 焦点。
- **30Hz CoreGraphics 智能穿透**：空白区域鼠标穿透，人物与胶囊精准响应拖拽、点击、滚轮无极缩放（`50% ~ 145%`）及全屏实时鼠标注视。
- **会话显示大小**：在桌宠上按住 Option 滚动，或在「桌宠与快捷键设置」中调整会话大小（75%～150%，默认 100%）。桌面会话胶囊和管理面板队列文字同步缩放，桌宠大小保持不变。会话较多时，在胶囊上滚动即可查看更多。
- **常驻状态栏托盘 & 脚下悬停操作条**：支持一键开关各 Agent Hook、触发骚话气泡、模拟演示与随时退出。

### 3. 插件化接入 8 大主流 Agent + 自定义扩展
所有内置插件均采用**无损合并 + `.dario.bak` 自动备份**，且原生 Rust Hook 上报二进制 `dario-hook` 冷启动 `< 5ms`、离线静默降级 `exit 0`，绝不阻塞任何 Agent。

| Agent | 接入方式 | 跳转策略 | 精准度 |
|---|---|---|---|
| **Antigravity** | `~/.gemini/config/hooks.json` (`PreInvocation` / `Stop`) | 读取 `conversation_summaries.db` 真实侧边栏标题 + 激活后自动 `⌘K → ⌘V → Return` | 会话级直达（需辅助功能权限） |
| **DeepSeek Harness (`dsh`)** | `~/.dsh/cordis.patch.yml` 挂载原生 Cordis 插件 (`agent/status`) | `lsappinfo` + JXA 原地切回 Chrome/Edge/Arc/Brave/Safari 已有 `127.0.0.1:3080` 标签页并匹配 `?session=` | 会话标签页原地直达（不弹新窗） |
| **Cursor / Grok Build** | `~/.cursor/hooks.json` (`beforeSubmitPrompt` / `stop`) | 官方深度链接 `cursor://anysphere.cursor-deeplink/agent?id=<id>` + Bundle ID 兜底 | 会话级直达 |
| **Codex (Desktop & CLI)** | `~/.codex/hooks.json` (`UserPromptSubmit` / `Stop` / `Interrupt` / `SubagentStart` / `SubagentStop`)，可选 `notify` 兜底 | 桌面版 `codex://threads/<id>` / `com.openai.codex`；CLI 走终端精准路由 | Desktop 线程级 / CLI 标签页级 |
| **Claude Code** | `~/.claude/settings.json` (`UserPromptSubmit` / `Stop` / `StopFailure` / `Interrupt` / `SubagentStart` / `SubagentStop`) | 终端复用器 + 宿主终端精准定位 | Tab / Split Pane 级 |
| **Gemini CLI** | `~/.gemini/settings.json` (`BeforeAgent` / `AfterAgent`) | 终端复用器 + 宿主终端精准定位 | Tab / Split Pane 级 |
| **Windsurf Cascade** | `~/.codeium/windsurf/hooks.json` (`pre_user_prompt` / `post_cascade_response`) | Bundle ID `com.exafunction.windsurf` + 工作区窗口 `AXRaise` | 工作区窗口级 |
| **OpenCode** | `~/.config/opencode/plugins/dario-pet.js` | 桌面版 `opencode://session/<id>`；TUI 走终端精准路由 | Desktop 会话级 / TUI 标签页级 |

#### CLI Agent 终端宿主精准聚焦支持
- **tmux**：支持自定义 socket `-S` 切回精确 Window/Pane，并反查外层终端 `client_tty` 同步激活宿主标签页。
- **iTerm2**：`ITERM_SESSION_ID` 优先、TTY 兜底，精准选中 Tab 与 Split Pane。
- **macOS Terminal.app**：基于控制终端 TTY 设备路径精准选中对应 Tab（免辅助功能权限）。
- **Ghostty**：原生 AppleScript 字典按 `working directory` 定位对应 Tab。
- **Kitty / WezTerm**：原生 CLI `focus-window` / `activate-pane`。
- **Cursor / Windsurf / VS Code 内置终端**：通过 macOS 原生 `$__CFBundleIdentifier` 精准识别真实宿主 IDE，避免误跳 VS Code。

---

## 安装与使用

### 方式一：直接下载 DMG（推荐）
1. 前往 [Releases](https://github.com/WcpDDD/dario-desktop-pet/releases) 下载最新 `DarioPet_0.3.0_aarch64.dmg`。
2. 双击挂载后将 `DarioPet.app` 拖入 `/Applications` 并启动。
3. 首次启动因本地 ad-hoc 签名若遇系统拦截，请在「系统设置 → 隐私与安全性」点击 **仍要打开**，或执行：
   ```bash
   xattr -cr /Applications/DarioPet.app
   ```
4. 打开达里奥控制中心（或状态栏托盘菜单），点击 **一键安装已检测到的 Agent Hook** 即可开始使用。

> **权限、进程与退出说明**
> - **Antigravity 自动切会话**：需在「系统设置 → 隐私与安全性 → 辅助功能」勾选 `DarioPet`（重装/重编后请先用 `-` 删除旧条目再用 `+` 重新添加）。
> - **DSH 浏览器原地切标签页**：首次按 `⌘⇧J` 跳回 `dsh web` 时，系统会弹出一次「DarioPet 想要控制 Microsoft Edge / Chrome / Safari」，点击 **允许** 即可每次原地切回已有标签页不弹新窗口。
> - **进程名与强制退出**：因启用了 `ActivationPolicy::Accessory`（支持全屏置顶且不占 Dock），`⌘⌥Esc` 不会列出本应用；常规退出请点击状态栏达里奥图标或悬停栏 `⏻`，在活动监视器中进程名为 `dario-desktop-pet`，终端强退命令：`pkill -9 -x dario-desktop-pet`。
> - **Codex 桌面版**：安装或升级后，在 **Settings → Hooks** 中核对并信任 DarioPet 的提交、停止、中断及子代理命令。中断会将对应线程移入完成队列。若 `config.toml` 已配置其他 `notify`，安装器会保留原命令，此时正常完成依赖 `Stop`。

### 方式二：从源码构建

前置依赖：macOS (Apple Silicon)、Node.js >= 20、Rust toolchain (`cargo`)。

```bash
git clone https://github.com/WcpDDD/dario-desktop-pet.git
cd dario-desktop-pet
npm install

# 开发模式运行
npm run tauri:dev

# 校验成长、送单与对话规则，运行 Rust 单元测试，验证 7 种 Agent 协议和 ChatGPT 主动上报
node --test scripts/test-growth.mjs
(cd src-tauri && cargo test && cargo build --release --bin dario-hook)
npm run test:hooks

# 一键编译并打包 DMG 安装镜像
npm run package:dmg
```

---

## 自定义皮肤插件扩展（v0.2.0+）

无需重新编译 App，只需在 `~/.dario-pet/skins/<skin-id>/` 下放入 `skin.json` 与基于 `2048×1024` 原始 UV 重绘的 `texture_00.png`（可选透明 3D 头饰 `hat.png`），在控制中心 **「👗 皮肤插件」** 页点击刷新即可热加载切换：

```json
{
  "id": "my-skin",
  "name": "🧧 新春皮肤",
  "description": "自定义 Live2D UV 皮肤插件",
  "author": "Community",
  "texture": "texture_00.png",
  "hat": "hat.png",
  "snow": false,
  "hatScaleRatio": 0.36,
  "hatOffsetY": -0.42
}
```

---

## 自定义 Agent 插件扩展

无需重新编译，只需在 `~/.dario-pet/plugins/` 下放置 `.json` 清单即可接入任意支持命令行 Hook 的新 Agent：

```json
{
  "id": "my-agent",
  "name": "My Custom Agent",
  "description": "自定义 Agent Hook 适配器",
  "configRelativePath": ".my-agent/hooks.json",
  "startEvent": "BeforeRun",
  "endEvent": "AfterRun",
  "detectApps": ["MyAgent.app"],
  "jsonAck": false,
  "color": "#38bdf8",
  "short": "MYA"
}
```

也可以在任意脚本中直接调用原生上报 CLI：

```bash
~/.dario-pet/bin/dario-hook --agent custom --event start --session s1 --title "运行全量测试" --cwd "$PWD"
~/.dario-pet/bin/dario-hook --agent custom --event end   --session s1
```

---

## 架构概览

```mermaid
flowchart LR
  A["7 大 Agent Hooks / 自定义插件"] -->|"stdin / argv JSON (<5ms)"| B["dario-hook (Native Rust CLI)"]
  B -->|"POST 127.0.0.1:47821/api/hook"| C["DarioPet Core (Tauri v2 + Axum)"]
  C -->|"Tauri Events"| D["Live2D 宠物层 (PixiJS + NSPanel 置顶)"]
  C -->|"Tauri Events"| E["控制中心 Dashboard"]
  D -->|"全局快捷键 ⌘⇧J / 点击胶囊"| F["Focus Router (focus.rs)"]
  F -->|"Deep Link / AppleScript / CGEvent / tmux"| A
```

---

## Live2D 模型原始来源与致谢

本项目 `public/model/` 目录中使用的达里奥 Live2D 模型（`刚的门`）来源于社区开源分享，特此致谢原作者：

- **原始视频出处**：Bilibili [《L2D免费模型\|含PSD工程—达芬，这么可爱的达里奥到底要统治人类到什么时候》](https://www.bilibili.com/video/BV1uGymz1ExH/)
- **B 站 UP 主**：`小小小名不是小明`
- **模型制作**：`瓜Po`
- **原始模型仓库**：[Xnmk029/L2D_library](https://github.com/Xnmk029/L2D_library)（目录：`刚的门/`）
- **模型授权协议**：`GPLv3-NC Custom (GPL-3.0-NC-CUSTOM-1.0)` — **仅限个人、学习与非商业用途**，完整条款请参见原仓库 [LICENSE](https://github.com/Xnmk029/L2D_library/blob/main/LICENSE) 及 [public/model/ATTRIBUTION.md](public/model/ATTRIBUTION.md)。

---

## 许可证

- **项目代码**（Tauri / Rust / 前端脚本与交互动效逻辑）：基于 [MIT License](LICENSE) 开源。
- **Live2D 模型资源**（`public/model/`）：版权归原作者所有，遵循 `Xnmk029/L2D_library` 原仓库的 `GPLv3-NC Custom` 非商用协议；如涉及商业用途请替换为您自有或已获商用授权的 Live2D 模型。
