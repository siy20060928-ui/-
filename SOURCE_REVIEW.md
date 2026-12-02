# 熊猫耳源码审查与来源记录

审查日期：2026-12-01。

## 实际目录与身份

请求中的 `C:\成神之路\github` 在本机不存在。找到并读取的实际位置是：

`C:\Users\王思羽\Desktop\成神之路\github`

其两个直接子目录为 `根镜`、`熊猫耳`，第二个项目就是熊猫耳。仓库远程地址：`https://github.com/panda-club/panda-ear.git`；读取时 HEAD 为 `427b24f8d3a9a361c443e692c4fe765fd8b80d02`，`package.json` 名称 `panda-ear`、版本 `0.3.2`，README 标题为 panda 耳朵。审查前工作树干净，开发操作均在新的 `tingzheni` 目录进行。

另发现 `C:\panda-ear-local` 的既有安装副本；仅参考其应用源码确认身份，没有修改该安装，也没有读取或迁移其录音、数据库或凭据。

## 读到的实际实现

读取了 README、package.json、配置、AI 网关、录音、音频解码和处理队列等源码：

| 部分 | 熊猫耳实际实现 | 听着呢首版的对应处理 |
| --- | --- | --- |
| 前端 | 原生 JS、MediaRecorder、IndexedDB、Web Locks | 独立编写原生 JS，同样先保存音频，并限制同站点重复录音 |
| 录音 | 约 10 秒一片，上传确认后清理本地片段；暂停、标记、故障恢复 | 约 2 秒保存本机原音频；暂停、标记、断开提示；不宣称具备原仓库完整可靠性 |
| 后端 | Node >=24，`pg` 连接 PostgreSQL，ffmpeg 解码 | Node 原生 HTTP，本机单人数据存在浏览器；使用 AudioWorklet 提供 WAV，不依赖 ffmpeg 或 PostgreSQL |
| ASR | 16 kHz 单声道；约 29.5 秒切片；New API `/audio/transcriptions`，模型 `fdl-asr`，读取 `text` | 相同兼容协议与可配置模型；约 12 秒一片；文字响应只标片段时间，支持服务提供的有效 segments |
| 时间 | 解码片段的 start/end 与 offset，合并中断后段落，录音标记 | 连续有效录音时钟、PCM 累积偏移、用户标记；明确区分服务与片段时间戳 |
| AI 整理 | `/chat/completions`，默认 `qwen3.8-27b`；会议 / 活动 Markdown，大纲、结论、待办，不补负责人和日期 | 独立编写课堂 / 会议结构化提示、JSON 校验、来源引用、老师原话核验、独立推测与待办 |
| 权限 | Casdoor、Outline OAuth、用户权限；写入 Outline；共享文件夹录音副本 | 首版本机单人；未复用社团登录、文档写入或共享空间，也没有代表用户写入外部文档 |

## 许可证与复用边界

仓库根目录未发现主项目的 LICENSE / LICENSE.md，README 和 package.json 未声明代码复用许可。字体 OFL 属于单独字体资源，不能作为整个项目代码的许可。

因此本版仅参考已经读取的技术原理、接口协议和产品规则，**没有复制老师的源文件、提示词、图像、字体或角色资产**。所有交付实现均在独立目录编写。若之后需要直接移植老师的具体模块，应先由项目权利人明确相应许可范围。

当前进程未设置 `NEWAPI_URL`、`NEWAPI_KEY`、`ASR_MODEL` 或 `LLM_MODEL`。未从老师的本机安装提取密钥；交付只提供 `.env.example`。真实调用需要用户自行提供获授权的配置。

## 未获得的参考资料

`/mnt/data/听着呢.docx` 不在本次 Windows 环境可见位置；目标用户目录中也未找到同名产品文档或听着呢原型。当前工具未提供可读取该原聊天附件的入口。本版不声称已经阅读该文档或延续了未取得的朋友原型。

## 浏览器 API 参考

实现时核对了 [MDN AudioWorklet](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorklet)、[MediaRecorder.pause](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder/pause) 和 [getUserMedia](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)。麦克风与 AudioWorklet 需在安全上下文使用；本机使用 localhost，外网部署需要 HTTPS。
