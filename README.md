# Token usage

Token usage 是基于 [TokenTracker v1.5.41](https://github.com/xiufengsun/TokenTracker/releases/tag/v1.5.41) 修改的个人版，用来在本机查看 AI 工具的 Token 用量、会话和限额。

相比原版，这个版本简化了界面，改用横向导航和像素恐龙图标，默认关闭云同步与使用统计上报。

[下载 macOS 或 Windows 版](https://github.com/zxa1one/token-usage/releases/latest)

### macOS 安装

可以从 Releases 下载 DMG，或在终端运行安装脚本。脚本会先校验 GitHub 发布包的 SHA-256 和应用签名，再安装并打开 Token usage。

```sh
curl -fsSL https://github.com/zxa1one/token-usage/releases/latest/download/install-token-usage-macos.sh -o /tmp/install-token-usage-macos.sh
bash /tmp/install-token-usage-macos.sh
```

DMG 使用临时签名。通过 Finder 安装时，如果系统提示无法验证开发者，先尝试打开一次，再到「系统设置 → 隐私与安全性」选择「仍要打开」。[Apple 的打开说明](https://support.apple.com/zh-cn/102445)

感谢 [xiufengsun](https://github.com/xiufengsun) 开源原项目。本项目沿用 [MIT 许可证](LICENSE)。
