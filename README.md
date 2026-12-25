# Token usage

<img src="dashboard/public/token-usage-icon.png" alt="Token usage 黑底白色 Claw 图标" width="112" />

Token usage 是基于 [TokenTracker v1.5.41](https://github.com/xiufengsun/TokenTracker/releases/tag/v1.5.41) 修改的个人版，用来在本机查看 AI 工具的 Token 用量、会话和限额。支持 48 款 AI 编码工具（详见[支持的工具](README.zh-CN.md)），并额外原生支持 **ZXA code**。

相比原版，这个版本简化了界面，改用横向导航和黑底白色 Claw 图标，默认开启个人版构建并关闭云同步与使用统计上报。

## 下载与安装

当前版本为 [v1.5.41-personal.20](https://github.com/zxa1one/token-usage/releases/tag/v1.5.41-personal.20)。[查看所有版本](https://github.com/zxa1one/token-usage/releases) · [下载 SHA-256 校验值](https://github.com/zxa1one/token-usage/releases/latest/download/SHA256SUMS)

| 平台 | 下载 | 安装方式 |
| --- | --- | --- |
| macOS 通用版（Apple 芯片和 Intel） | [DMG](https://github.com/zxa1one/token-usage/releases/latest/download/Token-usage-macOS-universal.dmg) | 打开磁盘映像，将 Token usage 拖到「应用程序」。 |
| Windows x64 安装版 | [EXE](https://github.com/zxa1one/token-usage/releases/latest/download/Token-usage-Windows-x64-Setup.exe) | 运行安装程序，按提示完成安装。 |
| Windows x64 便携版 | [ZIP](https://github.com/zxa1one/token-usage/releases/latest/download/Token-usage-Windows-x64-Portable.zip) | 完整解压后运行文件夹中的 `TokenTracker.exe`。 |

### macOS 安装说明

DMG 使用临时签名。通过 Finder 安装时，如果系统提示无法验证开发者，先尝试打开一次，再到「系统设置 → 隐私与安全性」选择「仍要打开」。[Apple 的打开说明](https://support.apple.com/zh-cn/102445)

也可以在终端运行安装脚本。脚本会先校验 GitHub 发布包的 SHA-256 和应用签名，再安装并打开 Token usage。

```sh
curl -fsSL https://github.com/zxa1one/token-usage/releases/latest/download/install-token-usage-macos.sh -o /tmp/install-token-usage-macos.sh
bash /tmp/install-token-usage-macos.sh
```

## Personal.20 · 手动检查更新

在 macOS 或 Windows 主界面打开 **更多 → 检查更新**，按钮位于“服务状态”下方。首次升级到 Personal.20 的用户请先从上方下载对应的安装包，旧版里还没有这个按钮。

- 点击后，应用会查询 [Token usage 个人版的 GitHub 发布页](https://github.com/zxa1one/token-usage/releases)，同时比较基础版本和个人版构建号。检查时不会上传本机用量或会话内容。
- 有新版本时，弹窗会显示版本号。点击“下载”打开对应的 GitHub 发布页，自行选择安装包。应用不会自动下载或安装。
- 如果已是最新版本，应用会直接提示。检查失败时，请确认网络可以访问 GitHub 后重试。

## Personal.19 · macOS 菜单栏静态 Claw

- 菜单栏的白色 Claw 固定为睁眼站姿。右侧的 Token、费用和任务指标继续实时更新。
- 点击菜单栏后，小窗内的橙色 Claw 仍会跟随任务做动作，点击角色可以换台词。

Windows x64 安装版和便携版沿用 Personal.15。

## Personal.18 · macOS 反重力实时任务

- Antigravity 开始运行时，菜单栏 Claw 会跟着动，小窗显示任务状态、项目和耗时。继续旧会话时，即使本轮时间稍后才写入，也能先显示运行状态。
- 自动监听本机会话状态，打开小窗、手动刷新或唤醒 Mac 时重新检查。多个会话独立显示，同一会话中的子任务只计一次。主会话空闲时，仍在执行的后台步骤会继续显示。任务结束后保留 15 秒。
- 运行状态来自 Antigravity 本地会话数据库。首次连接时可从本地日志补齐开始时间，任务快照只保留必要的元数据。

Windows x64 安装版和便携版沿用 Personal.15。

## Personal.17 · macOS 实时任务

- Codex 桌面端启动任务后，小窗会结合本地运行记录和会话日志，同一会话只显示一行。
- 云端会话仅提供活动时间时，Claw 会短暂踏步，小窗显示「最近有活动 · 运行状态未知」和活动时间。记录保留 10 分钟，运行数仅统计有运行信号的任务。Token 和费用以可用的用量记录为准。
- 打开小窗、点击刷新或唤醒 Mac 时，重新扫描 Codex 会话并更新任务列表。桌面端状态数据在本机只读处理。
- 小窗任务和限额字号调整为 11–12 pt，用量数字调整为 14–15 pt。

Windows x64 安装版和便携版沿用 Personal.15。

## Personal.16 · macOS 菜单栏小窗

- 修复升级后 Dock 偶尔沿用旧图标的问题。应用启动和打开仪表盘时会刷新黑底白色 Claw 图标。
- 小窗左上角恢复橙色 Claw。点击角色或气泡可以换台词，角色也会跟随实时任务做动作。
- 统一任务和限额区域的字号，按列对齐剩余比例和重置时间。能读取 API 余额时，余额与今日用量、今日费用并排显示，低余额以橙色提示。
- 「显示内容」的开关统一靠右。新增「Codex 近一分钟柱状图」，默认关闭。可在小窗底部的「显示内容」或「小组件 → 菜单栏弹窗显示内容」里开启。图表在显示实时任务且有分钟数据时出现。

Windows x64 安装版和便携版沿用 Personal.15。

## Personal.15 · Live Monitor

- macOS 菜单栏新增实时任务。打开「小组件」，在「显示内容」中开启实时任务，在「显示的 AI」中选择客户端。支持按任务查看状态、项目和耗时，可用时显示本轮 Token 数、模型、渠道和费用。
- 修复 Preview 14 中 Codex 继续旧会话时任务偶尔消失的问题。直接监听会话文件，并定期检查漏掉的写入。压缩上下文、运行长命令时，任务状态独立于 Token 增量。
- 等待授权的任务置顶，超过三条可以展开。任务结束后保留 15 秒，随后恢复常规用量视图。支持玻璃、标准和纯色外观。默认开启等待授权和失败通知。
- macOS 菜单栏使用白色动画 Claw，小窗同步显示动作，支持系统「减少动态效果」。macOS 和 Windows 应用图标改为黑底白色 Claw，主界面采用单行导航，Claw 随界面主题切换黑白。

实时任务依赖本机的会话日志或任务事件。Codex、Claude Code、DeepSeek Harness 可以读取本地记录。ZXA Code 需要提供任务事件才能显示运行状态。选择客户端控制其可见性，可用信息取决于客户端写入的事件。任务快照和最近记录只保存在本机，包含会话标识、项目名和用量等元数据，不保存提示词、命令正文或代码。

## Personal.13 更新内容

- 在「用量」中展开「Codex 渠道」，按日期、渠道和模型查看本机用量、请求数、输入、输出、推理、缓存命中率和费用。路由显示 Zrouter 与 CC Switch。未匹配的本地事件按 Codex 记录的提供方归类，缺少证据的旧数据标为渠道未确认。
- 在「设置 → 路由与余额」查看数据源状态、补计量和模型校正量。「重新扫描并修复」会重新读取历史记录。首次扫描后按文件偏移增量读取，监听写入，定时补扫。休眠唤醒后重新同步。
- 在「小组件」为 macOS 菜单栏或 Windows 托盘选择最近模型、最近渠道、近一分钟用量、今日路由费用或余额。macOS 增加启动与唤醒时的图标可见性检查。

### 本地数据与费用

个人版读取 `~/.zrouter/cc-switch.db` 和 `~/.cc-switch/cc-switch.db` 的 Codex 成功代理请求，排除会话导入副本。按请求、会话、时间和用量匹配 Codex 日志。原会话已移除且只剩半小时汇总时，按同模型的较大值补差，部分匹配的请求会显示在统计状态里。修正应用于本机用量汇总、图表和导出。路由独有记录缺少项目与会话内容，无法还原会话明细。

本机 `~/.tokentracker/tracker/route-usage.sqlite` 保存用量、模型、时间、哈希标识和读取进度。路由记录费用来自本机路由的美元费用字段，可能由路由按单价计算。价格缺失时显示「—」。预计节省按可比较记录的公开价估算减去路由费用，缓存节省以缓存读取和普通输入的单价差估算。

余额优先读取已配置的供应商接口，也支持 Zrouter 的本地余额记录。自定义接口每 5 分钟查询一次，支持 HTTPS 或本机 HTTP GET、可选 Bearer 令牌及 JSON 数值字段路径，例如 `data.balance`。供应商设置和令牌保存在本机 `route-providers.json`，达到阈值时用量页显示提醒。Windows 上的 `~` 表示当前用户目录。

## 历史更新

### Personal.12

- 原生接入 **ZXA code**（`zxacode`）：自动读取 `~/.zcode/token-usage.jsonl`、`~/.zcode/token-usage-YYYY-MM.jsonl` 与 `~/.zcode/sessions/*.json`，在菜单栏、桌面小组件、用量图表和会话列表中完整展示 ZXA code 数据与专属图标，并支持写入后自动触发刷新。
- 前端构建默认固定为 **Token usage** 个人版，不再回退为原版 Token Tracker 界面。

## 致谢与许可

感谢 [xiufengsun](https://github.com/xiufengsun) 开源原项目。本项目沿用 [MIT 许可证](LICENSE)。
