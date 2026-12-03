# openGym for Xiaomi Smart Band 10

小米手环 10 的 openGym Vela 快应用。手机开始训练后，可以在手环查看下一组、记录完成组数、延长或跳过组间休息。断开连接时，待同步记录保存在手环上，手机确认后清除。

## 构建与测试

在本仓库根目录使用 Node.js 22.7 或更新版本。也可以在 AIoT-IDE 中打开该目录，并选择小米手环 10 模拟器。

```sh
npm ci
npm test
npm run build
```

构建产物位于 `dist/`。快应用的包名为 `com.click.opengym`。连接手机时，将与 Android APK 匹配的 `private.pem` 和 `certificate.pem` 放入 `sign/debug/` 后再构建。密钥和构建产物都保存在本地。 [小米设备通信和签名说明](https://iot.mi.com/vela/quickapp/zh/features/network/interconnect.html)

## 手机端

Android 配套代码在 [OpenGym fork 的小米手环适配分支](https://github.com/Cclicking/opengym-xiaomi/tree/codex/xiaomi-band-10)，通过 `-Pvela` 生成同包名 APK。真机安装、授权和断线补传的验收步骤见 [手机端联调说明](https://github.com/Cclicking/opengym-xiaomi/blob/codex/xiaomi-band-10/docs/XIAOMI_VELA.md)。

## 许可

使用 [GNU AGPL v3.0](LICENSE)。应用图标来自 [openGym](https://github.com/DuarteSantos8/openGym)（Copyright © 2026 Duarte Santos）。
