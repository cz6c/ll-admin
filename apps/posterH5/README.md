# @apps/posterH5

运营向移动端海报轻改 H5：选图后可用**画笔擦除**（MI-GAN）去字，再叠字/贴纸导出。  
「智能提取」为附加能力：服务端 VLM 抽字 + 自动 mask 擦除，成功后全量替换为可编辑文字。

不引入 [inpaint-web](https://github.com/lxfater/inpaint-web) 源码（GPL）；仅使用公开的 `migan_pipeline_v2.onnx` + 自写推理封装。

## 开发

```bash
# 仓库根目录
pnpm install
pnpm --filter @apps/posterH5 fetch:migan   # 首次：下载 ~30MB 模型到 public/models/
pnpm dev:posterH5
```

默认 http://localhost:5175 。开发代理：`/api` → `http://localhost:6060`（见 `.env.development`）。

可选环境变量：`VITE_MIGAN_MODEL_URL`（覆盖默认 `/models/migan-pipeline-v2.onnx`）。

## 构建

```bash
pnpm --filter @apps/posterH5 fetch:migan
pnpm build:posterH5
```

`*.onnx` 已 gitignore，发布前需在构建机执行 `fetch:migan` 或挂载同名文件。

## 服务端

需 `@apps/server` 免登：`POST /posterEdit/extractText`（只返回文字框，不擦除）。  
白名单见 `apps/server/src/config/dev.yml`。

项目规范：[docs/posterH5.md](docs/posterH5.md)。
