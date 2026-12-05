# Token usage

<img src="dashboard/public/token-usage-icon.png" alt="Token usage 红色像素恐龙图标" width="112" />

Token usage 是基于 [TokenTracker v1.5.41](https://github.com/xiufengsun/TokenTracker/releases/tag/v1.5.41) 修改的个人版，用来在本机查看 AI 工具的 Token 用量、会话和限额。支持 48 款 AI 编码工具，详见[支持的工具](README.zh-CN.md)。

相比原版，这个版本简化了界面，改用横向导航和红色像素恐龙图标，默认关闭云同步与使用统计上报。

**当前版本 v1.5.41-personal.11** 放大了白底应用图标中的红色恐龙。应用左上角使用更大的透明图标，融入浅色和深色界面。

[macOS 通用版与 Windows x64 下载](https://github.com/zxa1one/token-usage/releases/tag/v1.5.41-personal.11) · [查看更新记录](https://github.com/zxa1one/token-usage/releases)

### macOS 安装

可以从 Releases 下载 DMG，或在终端运行安装脚本。脚本会先校验 GitHub 发布包的 SHA-256 和应用签名，再安装并打开 Token usage。

```sh
curl -fsSL https://github.com/zxa1one/token-usage/releases/latest/download/install-token-usage-macos.sh -o /tmp/install-token-usage-macos.sh
bash /tmp/install-token-usage-macos.sh
```

DMG 使用临时签名。通过 Finder 安装时，如果系统提示无法验证开发者，先尝试打开一次，再到「系统设置 → 隐私与安全性」选择「仍要打开」。[Apple 的打开说明](https://support.apple.com/zh-cn/102445)

感谢 [xiufengsun](https://github.com/xiufengsun) 开源原项目。本项目沿用 [MIT 许可证](LICENSE)。
