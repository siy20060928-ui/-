# 上传 GitHub 并运行

## 上传代码

1. 将源码包完整解压。
2. 在 GitHub 创建仓库，建议先选 Private。
3. 选择 Add file → Upload files，上传解压后的文件内容。
4. 仓库根目录必须直接包含 `package.json`、`server`、`web` 和 `.devcontainer`，不要在外面再套一层 tingzheni 文件夹。

注意包含隐藏文件夹 `.devcontainer`，它负责 Codespaces 自动启动。也可在项目目录使用 Git 提交上传。不要上传你自己创建的 `.env`、录音或 backups 文件夹。

## 在 GitHub 中运行

1. 在仓库点击 Code → Codespaces → Create codespace on main。
2. 等待环境准备好，网站会自动启动，端口 3210 会被转发。
3. 在 Ports 面板找到 3210，点击浏览器图标打开页面。如果没有自动启动，在终端输入 `npm start`。
4. 将端口保持 Private；不要为了访问而改为公开。
5. 使用浏览器打开转发的 HTTPS 网站并允许麦克风；不要在仓库中直接预览 HTML 文件。

Codespaces 是运行环境，可能涉及 GitHub 账户的免费额度或费用。停止使用后请停止 Codespace。

## 接入真实服务

在 Codespaces 终端运行 `cp .env.example .env`，填写获授权的 `NEWAPI_URL`、`NEWAPI_KEY`，然后重启服务。服务会自动识别 Codespaces 的转发地址，支持网页提交转写和整理请求。无需把密钥写入前端或提交 GitHub。

未配置密钥时仍可录音回放、导入文本、使用本地摘录和导图；不会返回模拟 AI 结果。

## GitHub Pages 的限制

本项目包含 Node 后端，GitHub Pages 不能运行真实语音转写和 AI 服务。请先用 Codespaces 测试；本包没有宣称已经部署到 GitHub。Codespaces 中的完整测试需要上传仓库后实际执行。

录音数据默认保存在访问网站的浏览器；Codespaces 删除或重建可能丢失服务器中的主动备份文件，请及时下载备份。
