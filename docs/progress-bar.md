# 进度条图层

进度条不是编辑器里的“章节色条”，而是**叠加在视频画面上的真实图层**：

- 播放器中实时叠加预览，跟随播放头推进；
- 导出时由 FFmpeg 合成进最终 MP4，不修改原始素材；
- 进度条分段是独立表格：开始/结束时间与文本均可直接编辑，也可以一键从项目章节导入。

入口：顶部「进度条」按钮或 `Ctrl+Shift+B`。

默认样式：**药丸形全圆角、白色 2px 边框、深棕黑底、橙棕渐变填充、白色细分隔线、白色粗体文字**。
填充颜色是渐变末端，左端会自动加深生成渐变；圆角半径与边框颜色/粗细都可以在面板中调整。

## 配置项

| 分组 | 配置 | 说明 |
| --- | --- | --- |
| 基本 | 宽度 | **始终与画面等宽（100%，自适应）**，不提供手工宽度 |
| 基本 | 位置 / 高度 / 边距 / 字号 | 以 1080p 为基准，导出时按画面缩放；默认边距为 **10** |
| 基本 | 圆角 | 1080p 基准像素；0 = 直角，最大为条高的一半，默认 32（64px 高时为正圆角） |
| 基本 | 边框粗细 | 1080p 基准像素；0 = 无边框，默认 2px |
| 基本 | 反向进度 | 从右向左填充 |
| 基本 | 显示分段文字 | 关闭后只保留进度条与分隔线 |
| 颜色 | 进度条 / 背景 / 边框 / 分隔线 / 文字 | 十六进制颜色；进度条颜色为渐变末端，边框默认白色 |
| 文字 | 字体文件 | 留空自动使用系统粗体（Windows 优先微软雅黑 Bold） |
| 图标 | PNG / JPG / GIF / WebP / AVIF / BMP / MP4 | 跟随进度末端移动，可设置尺寸与末端偏移 |
| 分段 | 开始 / 结束 / 文字 | 表格内直接编辑；添加行 / 删除最后一行 / 清空表格；可一键从章节导入 |

预览面板提供 0–100% 的进度滑块和「使用播放头」，默认 50%。

### 分段表格

- 每一行包含序号、开始时间（秒）、结束时间（秒）、文本内容。
- 点击行可选中（蓝色高亮），每行右侧可单独删除。
- 「添加行」从当前所有分段的最大结束时间补到片尾；如果已经覆盖到片尾则提示无法添加。新增后可继续在表格中修改。
- 「删除最后一行」「清空表格」作用于整个表格。
- 「从章节导入」会用项目章节生成初始分段（第一段为“片头”），之后可自由修改，不再与章节联动。
- 分段按开始时间排序后渲染；超出片长的部分会被裁剪；最多 50 行。
- 旧版本项目（进度条由章节自动推导、没有 `segments` 字段）加载时会自动生成一次可编辑表格。

## 数据模型

配置保存在项目 JSON 的 `progressBar` 字段（`src/shared/types.ts`）：

```ts
interface ProgressBarSettings {
  enabled: boolean
  position: 'top' | 'bottom'
  heightPx: number
  marginPx: number
  fillColor: string
  backgroundColor: string
  borderColor: string
  borderWidthPx: number
  cornerRadiusPx: number
  separatorColor: string
  textColor: string
  fontPath: string
  fontSizePx: number
  reverse: boolean
  showLabels: boolean
  segments: {
    id: string
    start: number
    end: number
    text: string
  }[]
  showIcon: boolean
  iconPath: string
  iconWidthPx: number
  iconHeightPx: number
  iconOffsetXPx: number
  iconOffsetYPx: number
}
```

高度/边距/字号/图标/偏移均以 **1080p** 为基准。渲染时缩放系数：

```text
scale    = min(outputHeight / 1080, outputWidth / 1920)
barWidth = outputWidth   // 宽度始终 100% 自适应
barX     = 0
```

因此 720p、4K 或竖屏输出都会铺满画面宽度，同时保持高度/字号的视觉比例。

## 实现

### 预览
- `src/shared/progressBar.ts` 负责分段表格归一化 / 章节导入 / 裁剪排序，并计算 `progressBarGeometry`（像素几何、填充、分隔线、图标位置）；
- `ProgressBarOverlay.tsx` 用 DOM 按几何渲染，播放器与配置面板共用；
- 预览按项目输出比例居中显示在视频舞台上，导出时视频会被 letterbox 到同一比例。

### 导出
`buildExportPlan` 在 concat 之后追加进度条 filter 链：

1. 生成一个 `barWidth × barHeight` 的 `nullsrc` 叠加源，用 `geq` 同时生成：
   - **圆角 alpha 遮罩**（半径可配置）；
   - **白色边框环**（内缩 `borderWidth` 的第二个圆角矩形判定）；
   - **随时间 T 动态推进**的填充区域；
   - 填充区内从深色到自定义颜色的逐像素渐变；
2. `overlay` 到主视频上，透明区域露出原画面；
3. 在合成画面上绘制分隔线与 `drawtext` 文字；
4. 如果有图标，追加图标输入，缩放后以 `overlay x=进度末端` + `eval=frame` 跟随；
5. 最终标签仍为 `[outv]`，不影响既有编码器选择/章节元数据索引。

图标输入会递增 `plan.inputCount`，章节元数据的 `-map_metadata` 索引同步正确。

### 字体
- 优先使用面板中选择的字体文件；
- 留空时按平台寻找系统中文字体（Windows：msyh.ttc / simhei.ttf / arial.ttf）；
- 找不到字体时导出会给出明确错误，而不是静默丢失文字。

## 限制

- 渐变为“深色 → 自定义颜色”的单向渐变，暂不支持多色段/多角度渐变；边框只有单色描边；
- 图标支持静态图片、GIF、WebP 和带透明通道的视频（MP4/WebM）；无 alpha 的视频图标会遮挡下方画面；
- 分段最多 50 行；极窄的分段会自动截断文字，避免文字溢出；
- 进度条是项目级设置，导出面板可临时开启/关闭，但不能为单次导出保存不同样式。

## 测试

- `tests/progressBar.test.ts`：分段表格归一化 / 章节导入 / 裁剪排序、1080p/720p/反向/图标几何、FFmpeg filter 生成与转义；
- `tests/project.test.ts`：旧项目章节分段迁移、显式空表格保留；
- `tests/exportIntegration.test.ts`：真实 FFmpeg 烧录进度条、图标、章节元数据，并采样导出帧验证填充色与背景色；
- `e2e/run.mjs`：打开配置面板 → 启用 → 从章节导入 3 个分段 → 添加/删除行 → 预览渲染 → 导出 → 采样画面中的进度条。
