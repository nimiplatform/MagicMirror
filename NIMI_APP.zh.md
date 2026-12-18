# MagicMirror² 魔镜

MagicMirror² 将您的桌面或网页屏幕转化为一块极简黑镜信息面板，实时呈现时钟、近期日程、本地实况天气与五日预报、时段问候语，并提供按需触发的 AI 镜面伴侣模块（`MMM-Nimi-Companion`）。

## 立即开始使用

- **无需登录即可使用**：打开 MagicMirror² 即可直接查看经典高对比度纯黑玻璃风格的时钟、日程、实况天气、五日预报与问候语模块。
- **本地自定义魔镜布局**：悬停或点击右下角低调的 **Mirror Companion** 按钮并切换到 **Mirror Setup**，即可开关模块、切换 12/24 小时制或模拟表盘、调整公制/英制单位、选择天气城市或自定义经纬度、添加本地日程，或导出标准 `config.js` 配置文件。
- **按需生成 AI 镜面简报**：打开 **Mirror Companion** 抽屉并点击 **Refresh AI Briefing**，根据当前时间、天气、可见模块与日程流式生成平静的早晚间简报、个性化镜面寄语或模块布局建议。
- **可选语音播报**：生成简报后，点击 **Speak Briefing** 即可调用可选的语音合成模型轻声朗读简报内容。

## 配置与登录说明

- 基础魔镜模块（时钟、日程、天气、预报、问候语与本地设置）在未登录 Nimi 的情况下即可完整运行。
- AI 能力（文本槽位 `companion` 用于镜面伴侣简报，可选语音槽位 `voice` 用于朗读播报）仅在您主动点击触发时请求 Nimi Runtime 连接。如果尚未连接或尚未配置模型，Nimi Center 会自动滑出引导您完成设置。

## 数据与存储

- 魔镜偏好设置、天气坐标、模块启用状态及本地自定义日程仅保存在当前设备的浏览器本地存储中，您可随时导出为标准 `config.js` 文件。
- 实况天气直接请求免密钥的 Open-Meteo 公开天气接口与 BigDataCloud 逆地理编码接口；当网络不可用或处于离线环境时，会自动切换为带明确标识的本地预览数据，不会阻塞启动。
- 仅在您主动点击生成 AI 简报或语音播报时，才会将当前时间、语言、天气摘要、日程标题、可见模块及您输入的可选提示发送给您配置的 Nimi Runtime 模型。

## 使用限制

- 本版本面向桌面端（`managed-web`）与托管网页端（`web`）运行 MagicMirror² 浏览器模块引擎及核心默认模块（`clock`、`calendar`、`weather`、`compliments`、`alert`、`helloworld` 及 `MMM-Nimi-Companion`）。依赖本地 Node.js `node_helper.js`、系统底层套接字或硬件 GPIO 的第三方模块无法在浏览器沙盒中运行。
- 在浏览器中直接订阅外部 `.ics` 日历链接需要目标服务器允许跨域访问（CORS）；本地添加的日程支持完全离线显示。

## 帮助与开源信息

- 上游项目与文档：https://magicmirror.builders
- Nimi 适配仓库与问题反馈：https://github.com/nimiplatform/MagicMirror/issues
