# Linetest（线拍）

Linetest 是一款用对话剪视频的桌面应用。导入素材，说出想法，AI 导演会把剪辑、字幕和配乐做成可以试看的修改卡。你可以逐项接受，也可以圈出画面或选中时间段，让导演接着改。

> 把这几段海边散步、日落和烟花剪成 30 秒的旅行短片。开头保留海浪声，最后一个烟花镜头放完整。

## 开始使用

1. [下载 macOS 或 Windows 安装包](https://github.com/codexiaoke/linetest-releases/releases/latest)。
2. 在「设置 → AI 导演」选择已配置的本机智能体，或给内置导演填写自己的模型 API 密钥。模型服务商可能按用量收费。
3. 新建作品，导入素材，在右侧对话框描述想要的效果。试看并接受修改后即可导出。

## 参与开发

欢迎反馈剪辑问题、改进导演技能或贡献代码。[贡献指南](CONTRIBUTING.md)介绍了本地运行和提交改动的方法。了解项目设计可阅读[产品文档](docs/PRODUCT-SPEC.md)和[技术架构](docs/ARCHITECTURE.md)。

## 许可

Linetest 的自研代码、导演技能、模板及配套文档采用 [MIT 许可证](LICENSE)。允许修改、商用和闭源分发。分发软件副本或其中的实质性部分时，请保留版权声明和许可声明。

第三方依赖、模型和素材遵循各自的许可，详见[依赖说明](docs/ARCHITECTURE.md#七技术选型自研核心与开源协议边界)和[构图组件声明](apps/desktop/resources/composition/THIRD_PARTY_NOTICES.txt)。发布成片前，请核对所用素材、音乐和配音的授权范围。

MIT 许可不授予 Linetest 名称或标志的商标权。衍生版本可注明来源，请勿冒充官方发行版。
