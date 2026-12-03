# Windows 现场验收

本工具面向 Cplayer 1.5.0 的真实音频、休眠、账号和多显示器检查。GitHub 云端 Windows 没有实体音频端点，不能替代这些检查。程序来源固定为 1.5.0 发行提交 `47c1b670d0037c054a97464eed4fb6f69952a7d3`。

## 使用

1. 优先下载 [现场验收 ZIP](https://github.com/DGHH-Skywalker/CPlayer/releases/download/v1.5.0/Cplayer-1.5.0-field-kit.zip)，用独立的 [FIELD-KIT-SHA256.txt](https://github.com/DGHH-Skywalker/CPlayer/releases/download/v1.5.0/FIELD-KIT-SHA256.txt) 核验；也可以从 [现场工具工作流](https://github.com/DGHH-Skywalker/CPlayer/actions/workflows/carbonv-field-acceptance.yml) 的成功运行下载 `Cplayer-1.5.0-Windows-field-kit` artifact，完整解压到可写目录
2. 关闭其他发声软件、降低系统音量，双击 `Start.cmd`，无需另装 Node 或 Rust
3. 按控制台引导执行；`y` 开始或确认，`s` 跳过。跳过不算通过
4. 工具结束后读取同级 `field-result-时间戳.json`；`summary.outstanding` 列出仍未完成的项目

工具核对程序、app.asar 和原生采集模块摘要，复制程序到唯一临时目录，排除原 UserData，并在写入测试设置前检查 IPC 返回的数据路径。正常安装、个人课表、歌单及浏览器登录不作为测试数据。不要用这个测试目录代替自己的便携程序目录。

## 六项证据

- **数字音频截止**：将本地低幅度测试音实际入队，跨过上海绝对分钟边界，确认原生 stopped、队列和随机备份落盘为空、上课锁定及迟到 play 被拒绝；使用打包的 WASAPI 模块做系统回采，仅保存样本数量与 RMS；控制器另外播放纯零 PCM 基准流维持回采时钟，应用状态与队列仍独立检查。无样本、测试前静音或设备不可用保持未验证，不能将回采成功解释为声学延迟测量
- **扬声器听觉**：由本人确认测试前确实听到、上课后已停止。工具不改变系统音量，不把 UI 图标代替耳朵和音箱
- **真实休眠**：按引导通过开始菜单睡眠，在提示的上课时间后唤醒；核对 Windows System 日志中的睡眠/恢复配对，支持传统休眠与 Modern Standby，查询调度器前读取原生停止状态。缺电源日志、提前唤醒或仅锁屏均不算通过
- **真实账号**：仅在测试窗口由本人登录，重启测试副本后检查保留，再本人退出。此项关闭 Core 和免登录增强，导航接口仅返回登录布尔值；不索取、读取或导出密码、Cookie、Token、用户名或截图
- **多显示器**：由本人移动窗口并检查 B 站、底栏和设置弹层；记录实际像素比、屏幕尺寸，以及 Win32 窗口 DPI 和显示器句柄。没有实际跨不同 DPI 显示器则不算通过，不用设备模拟参数冒充物理显示器
- **安装升级卸载**：需另在干净 Windows 测试机使用同版本安装包，导入自建测试课表、升级、卸载并确认未主动选择删除个人数据时的保留行为。工具不会操作现有安装；报告明确区分用户人工验收声明和自动验证

只要有跳过或未验证，`summary.complete` 就是 false；存在失败项时进程退出码非零。CI 的 `--check` 只验证工具可启动、原生模块可加载和数据隔离，六项现场结果必须全部保留未验证。

## 隐私与清理

默认只采集系统数字回采，不开启麦克风；原始 PCM 不写入磁盘、不提交音乐识别。报告只在本机保存，不自动上传，不包含账号凭据或原始系统事件消息。

结束时先退出本次进程，再删除临时测试目录及测试登录状态；只按本工具持有的 PID 清理进程树，不按 `Cplayer.exe` 名称杀掉正在使用的程序。若控制台异常关闭或系统断电，请在 `%TEMP%` 清理 `Cplayer-field-*` 测试目录；报告清理失败时也需手动删除，以移除临时登录状态。

本工具不修改已发布的 1.5.0 程序、标签或原始发行附件。现场尚未执行的项目仍须对应 Windows 电脑和本人会话，不能以本工具的预检通过代替。

维护者可手动运行同一工作流并勾选 `publish-kit`：预检通过后才上传独立现场 ZIP 与独立校验文件，拒绝覆盖已存在但摘要不同的附件。普通分支和 PR 检查只有读取权限，不自动公开补充附件。

## 已发布补充包

[大陆代理下载](https://gh-proxy.org/https://github.com/DGHH-Skywalker/CPlayer/releases/download/v1.5.0/Cplayer-1.5.0-field-kit.zip) 已完整下载核验，大小 159949936 字节，SHA-256 为 `7e6baf669c46efe9bb10e66e7a42554487998586641df8d08a8d0f6880c1258c`。网络可达性随地区与运营商变化。

[Windows 构建与补充发布](https://github.com/DGHH-Skywalker/CPlayer/actions/runs/47114811191) 的证据测试、打包程序预检、模块加载、数据隔离和目录清理已通过；CI 报告 mode=preflight，六项现场检查仍全部未验证。实际程序提交为 `47c1b670d0037c054a97464eed4fb6f69952a7d3`，工具源码提交为 `2aaa50de2f64d0d8fb0df98759e5d59ed589a842`。
