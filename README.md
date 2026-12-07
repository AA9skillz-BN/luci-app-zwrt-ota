# luci-app-zwrt-ota

**ZWRT 通用多机型一键在线固件升级系统（OTA）**，适用于 OpenWrt / ImmortalWrt 24.10+ / master（LuCI + ucode rpcd）。

本插件完全自包含、**不挑架构（`PKGARCH:=all`）、不挑机型**，单包提供 `zwrt-ota` 升级引擎、开机状态核验钩子、每日静默检查定时任务、OpenClash 内核免冗余备份脚本、`luci.zwrt_ota` ucode 后端与深浅色自适应 LuCI 视图。

## 核心特性

- **多机型统一接入**：支持通过固件内置 `/etc/zwrt-ota.env` 或 UCI `zwrt_ota.main` 配置 `repo`、`tag_prefix`、`asset_match`，既支持单机型独立 Release，也支持多机型共享同一个 Release 按文件名精准匹配。
- **权威元数据 + 强校验**：版本号、文件名、字节大小与 SHA-256 摘要**始终仅从 `api.github.com` 获取**；国内加速镜像（`gh-proxy.com` / `ghfast.top`）仅用于下载大文件，下载后强制执行字节大小 + SHA-256 + `sysupgrade -T` 三重校验，失败自动回退 GitHub 直连。
- **七项刷前安全预检 (`preflight`)**：校验升级工具链、并发互斥锁、本地镜像完整性、磁盘剩余空间、配置打包内存余量（防 OOM）、保留配置策略与更新后脚本语法，存在阻止项时自动拦截刷写。
- **按插件精准保留配置**：自动扫描已安装模块（含基础网络、ZWRT 主题与壁纸、5G 模组、代理插件及 `/etc/config/*` 自动发现插件），支持 `custom`（按勾选精确打包）、`full`（原生全量 `sysupgrade`）和 `wipe`（清空配置）三种模式，并自动跳过未改动的内置 OpenClash 内核。
- **更新后一次性开机脚本**：支持编辑 `/etc/zwrt-ota-post.sh`（上限 32KB），内置 `sh -n` 语法与高危命令静态审计 + **隔离沙箱模拟运行 (`script-dryrun`)**，升级成功重启后由 `S99zwrt-ota-boot` 自动执行一次并落盘日志。
- **本地镜像一键回滚与安全自更新**：历史下载镜像保留校验元数据，支持离线二次校验回滚；`zwrt-ota self-update` 仅接受正式版 Release 附件并核验 `runtime-abi`、模型契约与 SHA-256。
- **ZWRT 纯脚本插件在线热更新（免刷机 · 免重启）**：支持对 5 大 ZWRT 独立纯脚本插件（`luci-app-zwrt-dash`、`luci-theme-zwrt`、`luci-app-zwrt-ota`、`luci-app-zwrt-fancontrol`、`luci-app-zwrt-turboacc`）检查最新正式版 Release 或 `main` 分支提交，走配置镜像加速下载，强制校验归档防路径穿越、Makefile 包名一致、JSON 与 Shell 语法后原子替换，自动跳过现有 `/etc/config/*` 用户配置、自动创建旧版回滚备份并清理 LuCI 缓存重载 `rpcd`，支持一键批量热更新与一键回滚。
- **平滑兼容迁移**：提供 `/usr/sbin/ap3000m-ota -> zwrt-ota` 软链，并在首次启动时由 `99-zwrt-ota` 自动迁移旧版 `ap3000m_ota` UCI 配置、挂起状态与更新后脚本。

## 多机型接入方式（只需 4 行配置）

在你的固件构建仓库中，为每个机型放入 `/etc/zwrt-ota.env`（示例：AirPi AP3000M）：

```sh
ZWRT_OTA_REPO="AA9skillz-BN/OpenWRT-CI"
ZWRT_OTA_TAG_PREFIX="AP3000M-immortalwrt-master-"
ZWRT_OTA_ASSET_MATCH="airpi_ap3000m"
ZWRT_OTA_BUILD_TAG_FILE="/etc/ap3000m-build.tag"
ZWRT_OTA_MODEL="ap3000m"
```

配置优先级：`UCI zwrt_ota.main.*` > `/etc/zwrt-ota.env` > 自动探测（`/etc/zwrt-build.tag` / `/tmp/sysinfo/board_name`）。

若不放 `/etc/zwrt-ota.env`，也可在安装后直接到 **系统 → ZWRT 在线升级 → 升级偏好 → 固件源与多机型渠道配置** 中在线修改。

## 在 OpenWrt / ImmortalWrt 中编译

```bash
git clone https://github.com/AA9skillz-BN/luci-app-zwrt-ota.git package/luci-app-zwrt-ota
make menuconfig
# LuCI -> 3. Applications -> <*> luci-app-zwrt-ota
make package/luci-app-zwrt-ota/compile V=s
```

运行时依赖：`luci-base`、`rpcd-mod-ucode`、`jq`、`flock`、`curl`。

## 命令行参考

```sh
zwrt-ota check [--json|--cache|--quiet]     # 检查最新版本
zwrt-ota list                               # 列出当前渠道全部正式版
zwrt-ota preflight [--tag TAG] [--mode ...] # 执行七项刷前安全检查
zwrt-ota scan-plugins                       # 扫描已安装插件配置与体积 (JSON)
zwrt-ota download [--tag TAG]               # 仅下载并校验固件
zwrt-ota upgrade [--mode custom|full|wipe] [--tag TAG] [--yes]
zwrt-ota script-check [FILE]                # 检查更新后脚本语法与风险
zwrt-ota script-dryrun [FILE]               # 隔离沙箱模拟运行更新后脚本
zwrt-ota status                             # 查看当前机型、渠道、版本与本地镜像
zwrt-ota hot-list                           # 查看 5 大 ZWRT 插件版本、热更与备份状态 (JSON)
zwrt-ota hot-check [--channel release|main] # 联网检查 ZWRT 插件最新更新 (JSON)
zwrt-ota hot-apply <ID> [--ref TAG|main]    # 免刷机热更新指定 ZWRT 插件（自动备份与校验）
zwrt-ota hot-rollback <ID>                  # 一键回滚指定 ZWRT 插件至热更新前版本
zwrt-ota self-update [--tag TAG]            # 从兼容的正式版附件安全更新脚本
```

## 开源协议

[MIT License](./LICENSE)
