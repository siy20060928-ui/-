# 听着呢 · 中英双语转写版

电脑上完整解压，双击同一文件夹里的 `tingzheni-trial.html`。勾选录音同意与「本地实时转写（中文 / English）」，点「开始录音」，等到显示「中英双语识别中」再说话。可以用普通话、英语，也可以在一句话里换语言。短暂停顿后，临时字幕会写入「录音原文」。点击片段时间可回听并校对。

## 课堂术语和人名

录音或重转写前，可以展开「中文术语提示」，每行填写一个容易识别错的中文术语或人名。每词 2 到 16 个汉字，最多 30 个，留空也可以正常说中英文。识别时模型会优先考虑这些读音对应的写法。不同课程可换一份词表，写入的词保存在当前浏览器。

## 重新识别已有录音

打开有原音频的记录。若已有文字，点「重转写为新记录」，可以在两条记录间对照，新记录会占用额外的本地存储。原文为空时点「从已存录音补转写」。换浏览器、网址或本地文件夹前，在旧页下载备份，并在新页面通过「本地数据与备份」恢复。也可直接导入原音频。

## 发布到 GitHub Pages

把压缩包里的文件解压并全部上传到 Pages 的发布目录，保持文件名和相对位置，包括所有 `bi-model-*.js`、`bi-wasm-*.js` 和 `bilingual-engine.js`。同名网页使用新版。Pages 选择对应分支和目录，打开站点首页或原有的 `tingzheni-trial.html` 地址。模型文件已按 GitHub 网页上传大小拆分。首次在线打开后，在开始转写时需要下载模型；本地解压版直接从本机文件读取。音频和识别都留在浏览器，无需 API 密钥或自建服务器。

## 模型与组件

- 新版使用 k2-fsa 的 sherpa-onnx v1.12.20 与流式双语模型 `sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20`。编码器与 joiner 使用原版 int8 权重。中文和英文共用一个模型。识别结果可能缺少标点、大小写，听不清的专业术语、数字、人名仍需回听。课堂要点和会议整理沿用本地摘录。
- 本版在浏览器工作线程内运行官方 WebAssembly 组件，将权重重新封装为可由本地 HTML 加载的分片，并调整解码为 modified beam search，最多保留 8 条候选路径。模型权重未重新训练。
- [模型作者说明](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20) · [引擎版本与原包](https://github.com/k2-fsa/sherpa-onnx/releases/tag/v1.12.20)。原包 `sherpa-onnx-wasm-simd-v1.12.20-zh-en-asr-zipformer.tar.bz2` 的 SHA-256 为 `e889207cd6a84973cbc028c05115cdd778ae8e277867b83169644be5b3a63c53`。
- sherpa-onnx 与模型采用 Apache License 2.0。详见随包 `Apache-2.0.txt`。ONNX Runtime 来自 Microsoft，许可见 `ONNX-Runtime-LICENSE.txt`。
