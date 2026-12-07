# SPDX-License-Identifier: MIT
# luci-app-zwrt-ota —— ZWRT 通用一键在线固件升级系统（多机型自包含包）
#
# 不依赖 luci.mk 与特定机型，单包包含 /usr/sbin/zwrt-ota 引擎、开机回写钩子、
# 自动检查定时、OpenClash 内核免冗余备份脚本、rpcd ucode 后端与 LuCI 视图。

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-zwrt-ota
PKG_VERSION:=1.1.0
PKG_RELEASE:=1

PKG_LICENSE:=MIT
PKG_MAINTAINER:=AA9skillz-BN

include $(INCLUDE_DIR)/package.mk

define Package/$(PKG_NAME)
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=ZWRT 在线固件升级 (OTA)
  DEPENDS:=+luci-base +rpcd-mod-ucode +jq +flock +curl
  PKGARCH:=all
endef

define Package/$(PKG_NAME)/description
  ZWRT 通用一键在线固件升级系统：支持多机型自动识别、api.github.com 权威元数据与
  SHA-256 强制校验、国内镜像加速回退、刷前七项安全预检、按插件精准保留配置、
  更新后一次性开机脚本（含语法校验与隔离沙箱模拟运行）以及本地镜像一键回滚。
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
endef

define Build/Compile
endef

define Package/$(PKG_NAME)/conffiles
/etc/config/zwrt_ota
endef

define Package/$(PKG_NAME)/install
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) ./root/usr/sbin/zwrt-ota $(1)/usr/sbin/zwrt-ota
	$(LN) zwrt-ota $(1)/usr/sbin/ap3000m-ota

	$(INSTALL_DIR) $(1)/usr/share/zwrt-ota
	$(INSTALL_DATA) ./root/usr/share/zwrt-ota/runtime-abi \
		$(1)/usr/share/zwrt-ota/runtime-abi

	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./root/etc/config/zwrt_ota \
		$(1)/etc/config/zwrt_ota

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./root/etc/init.d/zwrt-ota-boot \
		$(1)/etc/init.d/zwrt-ota-boot

	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) ./root/etc/uci-defaults/99-zwrt-ota \
		$(1)/etc/uci-defaults/99-zwrt-ota

	$(INSTALL_DIR) $(1)/lib/upgrade/keep.d
	$(INSTALL_DATA) ./root/lib/upgrade/keep.d/luci-app-zwrt-ota \
		$(1)/lib/upgrade/keep.d/luci-app-zwrt-ota
	$(INSTALL_DATA) ./root/lib/upgrade/zwrt-openclash-backup.sh \
		$(1)/lib/upgrade/zwrt-openclash-backup.sh

	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/zwrt-ota
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/zwrt-ota/overview.js \
		$(1)/www/luci-static/resources/view/zwrt-ota/overview.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/zwrt-ota/overview.css \
		$(1)/www/luci-static/resources/view/zwrt-ota/overview.css

	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/luci-app-zwrt-ota.json \
		$(1)/usr/share/luci/menu.d/luci-app-zwrt-ota.json

	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-app-zwrt-ota.json \
		$(1)/usr/share/rpcd/acl.d/luci-app-zwrt-ota.json

	$(INSTALL_DIR) $(1)/usr/share/rpcd/ucode
	$(INSTALL_DATA) ./root/usr/share/rpcd/ucode/zwrt-ota.uc \
		$(1)/usr/share/rpcd/ucode/zwrt-ota.uc
endef

define Package/$(PKG_NAME)/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
if [ -x /etc/uci-defaults/99-zwrt-ota ]; then
	/etc/uci-defaults/99-zwrt-ota >/dev/null 2>&1 || true
fi
/etc/init.d/zwrt-ota-boot enable >/dev/null 2>&1 || true
rm -f /tmp/luci-indexcache* 2>/dev/null
rm -rf /tmp/luci-modulecache/* 2>/dev/null
/etc/init.d/rpcd reload >/dev/null 2>&1 || true
exit 0
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
