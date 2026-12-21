# DSH Touch Bar 独立助手

保留原版 DeepSeek Harness Desktop，不修改它的程序、签名或 Electron preload。另开一个 macOS 菜单栏助手，通过桌面端安装的 `dsh-touchbar-companion-bridge` 插件通信。不要和依赖定制桌面端的旧版 `dsh-touchbar@0.1.0` 混用。

## 安装与使用

1. 在 DeepSeek Harness 桌面端的 **插件** 页面选择 **安装插件 → 本地包**，选取新包 `build/dsh-touchbar-companion-bridge-0.2.1.tgz`，并确认插件显示为 `0.2.1` 且已启用。此次适配的 DSH 版本为 `0.3.0-rc.3`，仍保留旧 Intel 版 `0.2.3-alpha.4` 的声明兼容性。
2. 已有 `0.2.1` 助手可继续使用，无需重建或更换。首次使用请解压 `DSH-Touch-Bar-0.2.1-mac-universal.zip` 并启动里面的 **DSH Touch Bar.app**。它不替换 DSH，不自动开机启动，不申请辅助功能权限。交付版是本地 ad-hoc 签名；如果 macOS 拒绝启动，可从源码本机重建，不必关闭 Gatekeeper。
3. 切回 DSH 客户端。左侧任务卡可横滑，轻点切换；卡片显示本轮运行时长、会话累计轮数和累计 Token（输入含缓存读写，加输出；用量在模型返回用量后才更新）。暂时不可用的指标显示 `—`。中央是 **发送／停止**，右侧 **模型、权限** 点开 Touch Bar 列表并横滑选择。可以直接执行经验证不扩大权限的标准切换；扩大权限或自定义权限须在原有屏幕菜单完成，完全访问、自动审查仍进入 DSH 的原有确认。
4. 从菜单栏 **DSH TB** 暂停、恢复或退出。退出只关闭助手；如不再使用，可在 DSH 插件页禁用桥接插件。

## 验证边界

- 原生助手同时构建了 `x86_64` 和 `arm64`。在 Intel MacBookPro16,1、macOS 26.7.3 上，旧版布局已通过截图确认；0.2.1 的模型、权限和返回按钮已通过 AppKit 回调测试，实体切页仍待验收。
- [Apple 的 AppKit 文档](https://developer.apple.com/documentation/appkit/nstouchbar)将公开接口限定于前台应用。这里的助手只为显示和撤下触控栏动态调用系统私有接口，macOS 更新可能让它失效。没有注入 DSH、修改系统设置或降级系统防护。
- DSH 页面仅中转短标题、会话 ID、数值统计和选项；草稿、消息和凭据不经过此桥。桥接状态有短有效期，操作还要在 DSH 页面重新核对焦点与当前会话。运行中的桥接使用仅当前 macOS 用户可访问的 Unix socket，不开放新 HTTP 监听端口。仅在信任当前 macOS 用户权限下运行的软件时启用。

## 从源码构建和自检

在本目录运行，需安装 macOS Command Line Tools，并有可用的 Node.js 和 npm：

```sh
bash build-app.sh ./build/0.2.1
npm pack ./plugin --pack-destination ./build
node --test plugin/tests/*.test.js
DSH_TOUCHBAR_TEST_EXECUTABLE="$PWD/build/0.2.1/DSH Touch Bar.app/Contents/MacOS/DSHTouchBar" node --test tests/native-bridge.test.mjs
```

在已设置 `DSH_INSTALL_DIR` 和 `DSH_NODE_EXECUTABLE` 的 DSH 桌面会话中，可用已安装的 Cordis 额外验证客户端注入与启动：

```sh
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test plugin/tests/client.test.js
```

本地只读连接检查：

```sh
'./build/0.2.1/DSH Touch Bar.app/Contents/MacOS/DSHTouchBar' --check-bridge
```

`Bridge connected; no focused DSH view` 表示 Host 桥接已启动，但当前没有合格的前台 DSH 会话视图。`Bridge unavailable` 表示助手无法连到插件；先确认桌面端而非浏览器打开、版本符合、插件已启用，再看 [插件说明](plugin/README.md) 的诊断信息。

实体 Touch Bar 无副作用验证：退出正在运行的普通助手，执行 `node tests/display-fixture.mjs`，切到 DSH 窗口并轻点 **模拟任务 B** 或模型列表中的第二个选项。正常会输出 `Native tap received on demo task 1` 或 `Native tap received on demo model 1`；演示不连接真实 DSH 会话，60 秒后退出。

## 许可证

本版本独立助手和桥接插件的原创内容采用 [MIT + NO CLAUDE（MITNC-1.0）](LICENSE)。不涵盖 DeepSeek Harness、macOS 或其他第三方软件，不改变历史发布的既有授权。
