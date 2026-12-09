# DSH Content Studio

本地优先的 AI 内容生产与运营工作台，运行于 DeepSeek Harness。

**公开 Beta · 0.1.0-beta.12**　[安装与恢复](release/README.md) · [使用指南](docs/user/guide.md) · [反馈问题](https://github.com/idea96773/dsh-content-studio-community/issues)

适合先用样稿试用。请以 GitHub Releases 与 npm 上可核验的版本为准。包上线后，在 Harness 的「插件 → 添加插件」选择 npm 官方源，输入 `@idea96773/dsh-content-studio@0.1.0-beta.12`。

![在装订与阅读演示账号中从已有标题起稿](docs/user/workspace.png)

## 从一篇稿件开始

选择已授权的文本模型，建立工作账号。导入文章、粘贴参考资料，或写下一个具体问题。工作台会生成 15 个标题，选定后直接起草正文。也可以导入已有母稿，从编辑和排版开始。

- 在「全部稿件」继续上次会话，选中文字精修并审阅差异。
- 上传正文图、调整插入位置、裁切封面。按需配置图片供应商，使用生成图片前请确认费用并复核文字。
- 使用「随笔」或「手册」预览排版，复制富文本、下载 HTML 和配图包。草稿箱推送需要单独授权，真实后台和手机效果待验。
- 通过账号区分素材、排期、平台改稿和已登记的运营数据。外部热点检索和模型请求按需启用。
- 内置通用写作方法，默认关闭作者人设。使用获准的本地 JSON 方法包可增加行业写作方式。方法文本会随相应任务发送给所选模型。

[用户指南](docs/user/guide.md) · [安装与升级](release/README.md) · [常见问题](docs/user/faq.md) · [版本记录](CHANGELOG.md)

## 从源码验证

维护者使用 Node 24、Python 3 和 Pillow。在此独立 Git 源树执行 `npm ci --legacy-peer-deps`，依次执行 `npm run typecheck`、`npm run lint`、`npm run check:p0`、`npm test` 和 `npm run release:candidate`。进入 dist-release 执行 `node ../scripts/verify-promotion.mjs --candidate`，核对当前提交、SHA-256 和文件清单。

[上游 MIT](LICENSE) · [组件声明](release/NOTICES.md) · [安全问题](SECURITY.md) · [参与贡献](CONTRIBUTING.md)
