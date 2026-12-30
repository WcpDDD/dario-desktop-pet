# DarioPet 固定 BDD 回归测试方案

每次重构或接入新功能后，直接运行：

```bash
npm run test:bdd
```

## 覆盖的 Feature 与行为契约

1. **`01-agent-contract-and-rust.bdd.mjs`**（Rust 后端契约与回归）
   - 统一 Agent 契约三层合并（内置默认 → `~/.dario-pet/agents/<id>/agent.json` 目录扩展包 → 控制台 UI 覆写）
   - 静态资源服务安全（防 `../` 路径穿越、非图片后缀拦截、单文件大小校验）
   - 旧版 2-event Hook 升级检测（`needs_update`）与无损合并（保留用户外部 Hook 与 Codex 原有 `notify`）
   - 统一 Agent 扩展包多事件 Hook（`start/end/childstart/childend`）与旧版 `~/.dario-pet/plugins/*.json` 向后兼容
   - 队列 FIFO/LIFO、子代理归属与乱序结束保护、皮肤/太鼓安全扫描、端口冲突自动回退
2. **`02-feeder-alignment-and-director.bdd.mjs`**（前端投喂对齐数学与调度器）
   - 归一化发力锚点在 `50% / 92% / 145%` 缩放与非正方形贴图下严格锁死 `mouth` / `logo`
   - `facing: "right"` / `flipX: true` 自动水平镜像并对称翻转锚点与头部避让盒 (`headBox`)
   - 别名解析、缺失贴图自动静默降级为 `none`、契约专属台词提取
   - `FeedQueueDirector` 并发多访客轮流排队、`served()` 过载保护、提前结束自动撤单
3. **`03-hook-cli-and-build.bdd.mjs`**（原生 `dario-hook` 协议与前端构建）
   - 全部主流 Agent 协议载荷（含 Cursor `subagentStart` 应答 `{"permission":"allow"}`、Claude Code `StopFailure`、Codex `SubagentStop {}`、WorkBuddy 子代理、Antigravity 原生协议、离线 4ms 降级）
   - Vite 前端生产构建校验
