# Cplayer 发布维护

所有正式构建与发布在 GitHub Actions 执行。维护者先更新 package.json 的版本以及 docs/releases/v版本.md，再提交源码并创建对应 `v版本` 标签。

## 工作流

- **Cplayer Windows**：类型、Lint、单元测试、文档、真实 Electron / DPI、Rust 原生构建、NSIS / portable EXE / portable ZIP、实际便携版启动检查。它同时作为可复用工作流供正式发布调用
- **Cplayer Release**：验证标签与版本一致，调用完整 Windows 流程，核对构建提交及验收结果，生成源码、归属许可、来源与 SHA-256 附件，上传完整草稿后转为正式 Release
- **Cplayer Windows browser acceptance**：按需在全新匿名会话验证真实站点，保留截图与 JSON；站点接口与网络可用性单独记录
- **Cplayer Documentation**：构建文档并保留 artifact，不自动部署到未配置的 Pages 站点

## 发布命令

```bash
git tag -a v1.3.0 -m "Cplayer v1.3.0"
git push origin v1.3.0
```

也可以在 GitHub Actions 手动运行 **Cplayer Release**，输入已存在的标签；命令行等价操作：

```bash
gh workflow run release.yml --ref dev -f tag=v1.3.0
```

标签必须与 package.json 完全匹配，并有对应发布说明。发布的源码归档使用同一个 Git 提交；不会复用其他提交的安装包。若发布失败，只能重试尚未公开的草稿；已经发布的同名版本会拒绝被自动覆盖。

首次发布提交使用 `[skip ci]` 避免重复的分支检查，随后显式手动触发完整 Release 工作流；这不会跳过发布流程中的检查。

## 附件与镜像

提供 setup、portable EXE、portable ZIP、NoiseLimiter 插件 ZIP、源码 ZIP、归属许可 ZIP、acceptance-result.json、release-provenance.json 与 SHA256SUMS.txt。原始许可及版权声明见仓库根目录 LICENSE、NOTICE.md 和 vendor/bilikit。

大陆镜像采用第三方公开 GitHub 下载代理，链接写入对应发布说明。发布后应从镜像实际下载程序，并与原始 Release 的 SHA-256 核对。运行环境中的连通性不能保证所有大陆网络运营商均可访问，可在说明中提供备用线路。

实体设备、账号与网络限制必须保留在验收结果里；不能为发布而把未执行的检查改为通过。

## 固定 DSP 资源

使用 Rust 1.100.0，Linux / WSL 中先执行 `rustup target add wasm32-unknown-unknown --toolchain 1.100.0`，再用该工具链运行 `pnpm build:dynamics`。提交固定 WASM 与包含源码/产物 SHA-256 的清单。Release prepare 在 Linux 重建并比对；Windows 仅验证源码与资源摘要，不因编译宿主路径差异生成另一份资源。打包仍严格检查资源摘要与标签源码一致，不能为通过发布而移除该校验。

## 现场验收补充附件

`carbonv-field-acceptance.yml` 默认只做固定 1.5.0 的隔离预检。维护者显式手动勾选 `publish-kit` 后，只有预检成功才在具有写权限的独立 job 中发布 `Cplayer-1.5.0-field-kit.zip` 和 `FIELD-KIT-SHA256.txt`。普通分支与 PR 检查只有读取权限。程序身份、原始标签及九个原始附件不变；不修改原始 SHA256SUMS，补充文件使用独立摘要。

同名补充附件存在且摘要不符时拒绝覆盖。工具更新需要另定补充文件名并记录来源，不能静默替换已有工具。现场报告只在本人测试机生成，不自动上传；CI 的预检报告必须保留全部六项现场未验证。
