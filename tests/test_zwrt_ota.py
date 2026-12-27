"""Regression tests for luci-app-zwrt-ota (CLI engine, multi-device config, ucode RPC, UI, and migration)."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

REPO = Path(__file__).resolve().parents[1]
OTA_BIN = REPO / "root/usr/sbin/zwrt-ota"
SOURCE = OTA_BIN.read_text(encoding="utf-8").rsplit('\nmain "$@"', 1)[0]
BASH = shutil.which("bash")
JQ = shutil.which("jq")
NODE = shutil.which("node")
UCODE = os.environ.get("UCODE_TEST_BIN") or shutil.which("ucode")


def write_lf(path: Path, text: str) -> Path:
    path.write_bytes(text.replace("\r\n", "\n").encode("utf-8"))
    return path


def run_shell(root: Path, body: str, env=None, shell=None, timeout=30):
    script = write_lf(root / "test.sh", body)
    merged = os.environ.copy()
    merged["TASK_TMP"] = root.as_posix()
    if JQ:
        merged["OTA_TEST_JQ"] = JQ
    if env:
        merged.update(env)
    cmd = (shell or [BASH]) + [script.as_posix()]
    return subprocess.run(cmd, text=True, capture_output=True, env=merged, timeout=timeout)


class PackageContractTests(unittest.TestCase):
    def test_shell_scripts_pass_sh_n(self):
        scripts = [
            OTA_BIN,
            REPO / "root/etc/init.d/zwrt-ota-boot",
            REPO / "root/etc/uci-defaults/99-zwrt-ota",
            REPO / "root/lib/upgrade/zwrt-openclash-backup.sh",
        ]
        for path in scripts:
            with self.subTest(script=path.name):
                res = subprocess.run(["sh", "-n", str(path)], text=True, capture_output=True)
                self.assertEqual(res.returncode, 0, res.stderr)

    def test_json_manifests_and_makefile_contracts(self):
        menu = json.loads((REPO / "root/usr/share/luci/menu.d/luci-app-zwrt-ota.json").read_text(encoding="utf-8"))
        self.assertIn("admin/system/zwrt-ota", menu)
        self.assertEqual(menu["admin/system/zwrt-ota"]["action"]["path"], "zwrt-ota/overview")

        acl = json.loads((REPO / "root/usr/share/rpcd/acl.d/luci-app-zwrt-ota.json").read_text(encoding="utf-8"))
        entry = acl["luci-app-zwrt-ota"]
        self.assertIn("status", entry["read"]["ubus"]["luci.zwrt_ota"])
        self.assertIn("pkg_audit", entry["read"]["ubus"]["luci.zwrt_ota"])
        self.assertNotIn("hot_list", entry["read"]["ubus"]["luci.zwrt_ota"])
        self.assertNotIn("hot_check", entry["read"]["ubus"]["luci.zwrt_ota"])
        self.assertIn("snapshots_list", entry["read"]["ubus"]["luci.zwrt_ota"])
        self.assertIn("set_source", entry["write"]["ubus"]["luci.zwrt_ota"])
        self.assertNotIn("hot_apply", entry["write"]["ubus"]["luci.zwrt_ota"])
        self.assertNotIn("hot_apply_all", entry["write"]["ubus"]["luci.zwrt_ota"])
        self.assertNotIn("hot_rollback", entry["write"]["ubus"]["luci.zwrt_ota"])
        self.assertIn("snapshot_create", entry["write"]["ubus"]["luci.zwrt_ota"])
        self.assertIn("snapshot_restore", entry["write"]["ubus"]["luci.zwrt_ota"])
        self.assertIn("snapshot_delete", entry["write"]["ubus"]["luci.zwrt_ota"])
        self.assertIn("zwrt_ota", entry["write"]["uci"])

        makefile = (REPO / "Makefile").read_text(encoding="utf-8")
        for needle in (
            "PKG_NAME:=luci-app-zwrt-ota",
            "PKG_VERSION:=2.1.0",
            "PKGARCH:=all",
            "/usr/sbin/zwrt-ota",
            "$(LN) zwrt-ota $(1)/usr/sbin/ap3000m-ota",
            "runtime-abi",
            "overview.js",
            "overview.css",
            "zwrt-ota.uc",
            "99-zwrt-ota",
            "zwrt-openclash-backup.sh",
        ):
            self.assertIn(needle, makefile)

        abi = (REPO / "root/usr/share/zwrt-ota/runtime-abi").read_text(encoding="utf-8").strip()
        self.assertTrue(abi.isdigit() and int(abi) >= 1)

        keep = (REPO / "root/lib/upgrade/keep.d/luci-app-zwrt-ota").read_text(encoding="utf-8")
        self.assertIn("/etc/zwrt-ota/github_token", keep)

    def test_overview_uses_darkmode_safe_tokens_static_css_and_luci_modal(self):
        js_path = REPO / "htdocs/luci-static/resources/view/zwrt-ota/overview.js"
        css_path = REPO / "htdocs/luci-static/resources/view/zwrt-ota/overview.css"
        js_text = js_path.read_text(encoding="utf-8")
        css_text = css_path.read_text(encoding="utf-8")

        self.assertIn("'require ui';", js_text)
        self.assertIn("ui.showModal(", js_text)
        self.assertIn("luci.zwrt_ota", js_text)
        self.assertIn("view/zwrt-ota/overview.css", js_text)
        self.assertIn("zwrt_v=", js_text)
        self.assertIn("zwrt.ota.snapshot.v1", js_text)
        self.assertIn("typeof sessionStorage", js_text)
        self.assertNotIn("confirm(", js_text)
        for text in (js_text, css_text):
            self.assertNotIn("#333", text)
            self.assertNotIn("#e6e6e6", text)
        self.assertIn(".ota-page", css_text)
        self.assertIn("--ota-bg", css_text)
        self.assertIn(".ota-store-banner", css_text)
        self.assertNotIn("callHotApply", js_text)
        self.assertNotIn("buildHotUpdateSection", js_text)
        self.assertIn("admin/zwrt-store#hot", js_text)
        self.assertIn("has_store", js_text)

        if NODE:
            res = subprocess.run([NODE, "--check", str(js_path)], text=True, capture_output=True)
            self.assertEqual(res.returncode, 0, res.stderr)

    def test_ucode_no_nul_regex_literals(self):
        uc_src = (REPO / "root/usr/share/rpcd/ucode/zwrt-ota.uc").read_text(encoding="utf-8")
        self.assertNotRegex(uc_src, r"/[^/\n]*\\x00[^/\n]*/")
        self.assertNotIn("(?:", uc_src)
        self.assertNotRegex(uc_src, r"/[^/\n]*(\+\?|\*\?|\?\?)[^/\n]*/")
        self.assertNotRegex(uc_src, r"/[^/\n]*(?<!\\)\[[^\]\n]*\\[sdwSDW][^\]\n]*\][^/\n]*/")
        self.assertNotRegex(uc_src, r"\.(toUpperCase|toLowerCase|startsWith|endsWith|includes)\(")


@unittest.skipUnless(BASH and JQ, "bash and jq are required")
class OtaEngineTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def shell(self, body: str, **environment):
        env_file = self.root / "empty.env"
        if not env_file.exists():
            env_file.write_text("", encoding="utf-8")
        full = SOURCE + '''
jq() { "$OTA_TEST_JQ" "$@"; }
cfg() { return 1; }
tag_prefix() { printf 'ZWRT-AP3000M-'; }
asset_match() { printf ''; }
repo() { printf 'AA9skillz-BN/OpenWRT-CI'; }
ota_model() { printf 'ap3000m'; }
work_dir() { printf '%s' "$TASK_TMP"; }
need_tools() { :; }
ensure_dir() { :; }
DL_TAG_FILE="$TASK_TMP/dl.tag"
DL_RESULT_FILE="$TASK_TMP/dl.result"
BACKUP_DIR="$TASK_TMP/backups"
PENDING_FILE="$TASK_TMP/pending"
LEGACY_PENDING_FILE="$TASK_TMP/legacy-pending"
RESULT_FILE="$TASK_TMP/result"
CACHE_FILE="$TASK_TMP/check.json"
OP_FILE="$TASK_TMP/operation.json"
OP_LOG="$TASK_TMP/operation.log"
LOCK="$TASK_TMP/ota.lock"
current_tag() { printf 'ZWRT-AP3000M-current'; }
fetch_api() { printf '%s' "$API_JSON"; }
free_kb() { printf '999999'; }
mirror_list() { :; }
curl() {
    printf 'downloaded' > "$TASK_TMP/network-used"
    while [ "$#" -gt 0 ]; do
        if [ "$1" = '-o' ]; then shift; printf 'good' > "$1"; return 0; fi
        shift
    done
    return 1
}
''' + body
        env = {"ZWRT_OTA_ENV_FILE": env_file.as_posix()}
        env.update(environment)
        return run_shell(self.root, full, env=env)

    def release(self, tag="ZWRT-AP3000M-test", assets=None, **overrides):
        if assets is None:
            assets = [
                {
                    "name": "zwrt-airpi_ap3000m-sysupgrade.bin",
                    "size": 4,
                    "digest": "sha256:" + hashlib.sha256(b"good").hexdigest(),
                }
            ]
        release = {
            "id": 1,
            "tag_name": tag,
            "draft": False,
            "prerelease": False,
            "published_at": "2026-12-06T00:00:00Z",
            "assets": assets,
        }
        release.update(overrides)
        return release

    def test_multidevice_env_and_auto_prefix_precedence(self):
        env_file = write_lf(
            self.root / "zwrt-ota.env",
            'ZWRT_OTA_REPO="myorg/zwrt-builds"\n'
            'ZWRT_OTA_TAG_PREFIX="TR3000-immortalwrt-master-"\n'
            'ZWRT_OTA_ASSET_MATCH="cudy_tr3000-v1"\n'
            f'ZWRT_OTA_BUILD_TAG_FILE="{self.root / "build.tag"}"\n'
            'ZWRT_OTA_MODEL="tr3000"\n',
        )
        write_lf(self.root / "build.tag", "TR3000-immortalwrt-master-26.12.06-12.00.00\n")
        body = SOURCE + '''
cfg() { return 1; }
printf '%s|%s|%s|%s|%s\n' "$(repo)" "$(tag_prefix)" "$(asset_match)" "$(current_tag)" "$(ota_model)"
'''
        res = run_shell(self.root, body, env={"ZWRT_OTA_ENV_FILE": env_file.as_posix()})
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(
            res.stdout.strip(),
            "myorg/zwrt-builds|TR3000-immortalwrt-master-|cudy_tr3000-v1|TR3000-immortalwrt-master-26.12.06-12.00.00|tr3000",
        )

    def test_auto_prefix_derivation_and_legacy_ap3000m_migration(self):
        env_file = write_lf(self.root / "empty.env", "")
        write_lf(self.root / "build.tag", "ZWRT-x86-26.12.06-08.30.00\n")
        body = SOURCE + '''
cfg() { return 1; }
ZWRT_OTA_BUILD_TAG_FILE="$TASK_TMP/build.tag"
printf 'derived=%s\n' "$(tag_prefix)"
cfg() { [ "$1" = "tag_prefix" ] && printf 'AP3000M-' || return 1; }
printf 'migrated=%s\n' "$(tag_prefix)"
'''
        res = run_shell(self.root, body, env={"ZWRT_OTA_ENV_FILE": env_file.as_posix()})
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("derived=ZWRT-x86-", res.stdout)
        self.assertIn("migrated=AP3000M-immortalwrt-master-", res.stdout)

    def test_asset_match_selects_device_from_multidevice_release_and_rejects_ambiguity(self):
        sha = "sha256:" + hashlib.sha256(b"good").hexdigest()
        multi = self.release(
            "ZWRT-AP3000M-multi",
            assets=[
                {"name": "zwrt-airpi_ap3000m-sysupgrade.bin", "size": 4, "digest": sha},
                {"name": "zwrt-cudy_tr3000-sysupgrade.bin", "size": 4, "digest": sha},
            ],
        )
        # Without asset_match, 2 sysupgrade bins in one release must be rejected (empty line)
        res_amb = self.shell('fetch_api | parse_tag ""\n', API_JSON=json.dumps([multi]))
        self.assertEqual(res_amb.returncode, 0, res_amb.stderr)
        self.assertEqual(res_amb.stdout.strip(), "")

        # With asset_match, selects the exact device image
        res_ok = self.shell(
            'asset_match() { printf "cudy_tr3000"; }\nfetch_api | parse_tag ""\n',
            API_JSON=json.dumps([multi]),
        )
        self.assertEqual(res_ok.returncode, 0, res_ok.stderr)
        self.assertIn("zwrt-cudy_tr3000-sysupgrade.bin", res_ok.stdout)

    def self_update_fixture(self, metadata=None, script=b'#!/bin/sh\nprintf updated\\n\n'):
        (self.root / "candidate").write_bytes(script)
        info = {
            "schema": 1,
            "model": "zwrt",
            "runtime_abi": "2",
            "tag": "ZWRT-AP3000M-update",
            "asset": "zwrt-ota",
            "size": len(script),
            "sha256": hashlib.sha256(script).hexdigest(),
            "requires": ["sh"],
        }
        info.update(metadata or {})
        raw = json.dumps(info).encode()
        (self.root / "metadata").write_bytes(raw)
        (self.root / "runtime-abi").write_text("2\n", encoding="utf-8")
        (self.root / "installed").write_bytes(b"old script\n")
        return self.release(
            "ZWRT-AP3000M-update",
            assets=[
                {"name": "zwrt-ota-update.json", "size": len(raw), "digest": "sha256:" + hashlib.sha256(raw).hexdigest()},
                {"name": "zwrt-ota", "size": len(script), "digest": "sha256:" + hashlib.sha256(script).hexdigest()},
            ],
        )

    def self_update(self, release, body="cmd_self_update\n"):
        return self.shell(
            '''
OTA_SCRIPT="$TASK_TMP/installed"
RUNTIME_ABI_FILE="$TASK_TMP/runtime-abi"
acquire_lock() { :; }
curl() {
    local dest='' url=''
    while [ "$#" -gt 0 ]; do
        if [ "$1" = '-o' ]; then shift; dest="$1"; else url="$1"; fi
        shift
    done
    printf '%s\\n' "$url" >> "$TASK_TMP/update-urls"
    case "$url" in
        */zwrt-ota-update.json) cp "$TASK_TMP/metadata" "$dest";;
        */zwrt-ota) cp "$TASK_TMP/candidate" "$dest";;
        *) return 1;;
    esac
}
''' + body,
            API_JSON=json.dumps([release]),
        )

    def assert_installed_untouched(self):
        self.assertEqual((self.root / "installed").read_bytes(), b"old script\n")
        self.assertFalse((self.root / "installed.bak").exists())
        self.assertEqual(list(self.root.glob(".zwrt-ota.*")), [])

    def test_self_update_accepts_universal_and_device_model_and_keeps_backup(self):
        for model in ("zwrt", "universal", "ap3000m"):
            with self.subTest(model=model):
                (self.root / "installed.bak").unlink(missing_ok=True)
                (self.root / "update-urls").unlink(missing_ok=True)
                release = self.self_update_fixture({"model": model})
                res = self.self_update(release)
                self.assertEqual(res.returncode, 0, res.stderr)
                self.assertEqual((self.root / "installed").read_bytes(), (self.root / "candidate").read_bytes())
                self.assertEqual((self.root / "installed.bak").read_bytes(), b"old script\n")

    def test_self_update_rejects_wrong_abi_model_dependency_corruption_and_syntax(self):
        for info in (
            {"runtime_abi": "3"},
            {"model": "different-device"},
            {"requires": ["nonexistent_zwrt_dep_9001"]},
            {"tag": "ZWRT-AP3000M-other"},
        ):
            with self.subTest(info=info):
                (self.root / "update-urls").unlink(missing_ok=True)
                release = self.self_update_fixture(info)
                res = self.self_update(release)
                self.assertNotEqual(res.returncode, 0)
                self.assert_installed_untouched()
                self.assertNotIn("/zwrt-ota\n", (self.root / "update-urls").read_text())

        for fault in ("script", "digest", "syntax"):
            with self.subTest(fault=fault):
                script = b"#!/bin/sh\nif then\n" if fault == "syntax" else b"#!/bin/sh\nexit 0\n"
                release = self.self_update_fixture(script=script)
                if fault == "script":
                    (self.root / "candidate").write_bytes(b"#!/bin/sh\nexit 1\n")
                elif fault == "digest":
                    release["assets"][1].pop("digest")
                res = self.self_update(release)
                self.assertNotEqual(res.returncode, 0)
                self.assert_installed_untouched()

    def test_download_verify_and_offline_rollback(self):
        res = self.shell("cmd_download\n", API_JSON=json.dumps([self.release()]))
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertTrue((self.root / "ZWRT-AP3000M-test.bin.json").is_file())
        (self.root / "network-used").unlink()

        # Verified local cache skips network
        res2 = self.shell("cmd_download\n", API_JSON=json.dumps([self.release()]))
        self.assertEqual(res2.returncode, 0, res2.stderr)
        self.assertFalse((self.root / "network-used").exists())

        # Offline rollback works without network
        res3 = self.shell(
            '''
fetch_api() { touch "$TASK_TMP/api-used"; return 1; }
sysupgrade() {
    case "$1" in -T|-b) return 0;; *) printf '%s' "$*" > "$TASK_TMP/flashed";; esac
}
cmd_upgrade --keep --yes --tag ZWRT-AP3000M-test
''',
            API_JSON="[]",
        )
        self.assertEqual(res3.returncode, 0, res3.stderr)
        self.assertFalse((self.root / "api-used").exists())
        self.assertTrue((self.root / "flashed").exists())

        # Tampered local image is refused
        (self.root / "ZWRT-AP3000M-test.bin").write_bytes(b"evil")
        (self.root / "flashed").unlink()
        res4 = self.shell(
            '''
fetch_api() { touch "$TASK_TMP/api-used"; return 1; }
sysupgrade() { touch "$TASK_TMP/flashed"; }
cmd_upgrade --keep --yes --tag ZWRT-AP3000M-test
''',
            API_JSON="[]",
        )
        self.assertNotEqual(res4.returncode, 0)
        self.assertFalse((self.root / "flashed").exists())

    def test_preflight_dryrun_boot_hook_and_legacy_pending_transition(self):
        res = self.shell(
            '''
POST_SCRIPT_FILE="$TASK_TMP/post.sh"
POST_PENDING_FILE="$TASK_TMP/post.pending"
POST_LOG_FILE="$TASK_TMP/post.log"
post_script_enabled() { printf '1'; }
mem_avail_kb() { printf '500000'; }
estimate_backup_kb() { printf '4096'; }
cmd_scan_plugins() { printf '[{"id":"network_wifi","installed":true,"selected":true},{"id":"zwrt_theme","installed":true,"selected":true}]'; }
sysupgrade() { return 0; }

# 1) Syntax error blocks preflight
printf '#!/bin/sh\\nif [ 1 = 1 ]; then\\n  echo broken\\n' > "$POST_SCRIPT_FILE"
pf=$(cmd_preflight --mode custom)
[ "$(printf '%s' "$pf" | jq -r '.can_proceed')" = "false" ] || exit 90

# 2) Dry-run intercepts mutating commands and sets ZWRT_OTA_DRYRUN=1
printf '#!/bin/sh\\necho "dry=$ZWRT_OTA_DRYRUN"\\nuci set foo.bar=1\\n/etc/init.d/dnsmasq restart\\nzwrt-ota upgrade --yes\\nreboot\\n' > "$POST_SCRIPT_FILE"
dry=$(cmd_script_dryrun "$POST_SCRIPT_FILE")
[ "$(printf '%s' "$dry" | jq -r '.ok')" = "true" ] || exit 91
[ "$(printf '%s' "$dry" | jq '.intercepted | length')" -ge 4 ] || exit 92
printf '%s' "$dry" | jq -r '.stdout' | grep -q 'dry=1' || exit 93

# 3) boot-hook accepts legacy /etc/ap3000m-pending seamlessly and executes post script once
printf '#!/bin/sh\\necho ran_once >> "%s"\\n' "$TASK_TMP/ran.flag" > "$POST_SCRIPT_FILE"
printf 'ZWRT-AP3000M-current\\n' > "$LEGACY_PENDING_FILE"
printf 'ZWRT-AP3000M-current\\n' > "$POST_PENDING_FILE"
cmd_boot_hook
[ ! -e "$LEGACY_PENDING_FILE" ] || exit 94
[ ! -e "$PENDING_FILE" ] || exit 95
[ ! -e "$POST_PENDING_FILE" ] || exit 96
grep -q '^success ZWRT-AP3000M-current ' "$RESULT_FILE" || exit 97
[ "$(wc -l < "$TASK_TMP/ran.flag" | tr -d ' ')" = "1" ] || exit 98
grep -q '退出码: 0' "$POST_LOG_FILE" || exit 99
''',
            API_JSON="[]",
        )
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)

    def test_ui_status_exposes_multidevice_and_channel_fields(self):
        res = self.shell(
            '''
SYSINFO_MODEL_FILE="$TASK_TMP/model"
SYSINFO_BOARD_FILE="$TASK_TMP/board"
printf 'AirPi AP3000M\\n' > "$SYSINFO_MODEL_FILE"
printf 'airpi,ap3000m\\n' > "$SYSINFO_BOARD_FILE"
cmd_ui_status
''',
            API_JSON="[]",
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        data = json.loads(res.stdout)
        self.assertEqual(data["device_model"], "AirPi AP3000M")
        self.assertEqual(data["board_name"], "airpi,ap3000m")
        self.assertEqual(data["repo"], "AA9skillz-BN/OpenWRT-CI")
        self.assertEqual(data["tag_prefix"], "ZWRT-AP3000M-")
        self.assertIn("auto_check", data)
        self.assertIn("asset_match", data)

    def test_v200_hot_cli_passthrough_and_ui_migration_notice(self):
        # 1) ui-status reports has_store=true when store menu exists, false otherwise
        menu_mock = self.root / "luci-app-zwrt-store.json"
        menu_mock.write_text("{}", encoding="utf-8")
        res_has = self.shell(
            f'ZWRT_OTA_STORE_MENU="{menu_mock.as_posix()}"\ncmd_ui_status\n',
            API_JSON="[]",
        )
        self.assertEqual(res_has.returncode, 0, res_has.stderr)
        self.assertIs(json.loads(res_has.stdout).get("has_store"), True)

        res_no = self.shell(
            f'ZWRT_OTA_STORE_MENU="{(self.root / "missing.json").as_posix()}"\ncmd_ui_status\n',
            API_JSON="[]",
        )
        self.assertEqual(res_no.returncode, 0, res_no.stderr)
        self.assertIs(json.loads(res_no.stdout).get("has_store"), False)

        # 2) CLI hot-* forwards to ZWRT_OTA_STORE_BIN when executable
        fake_store = write_lf(
            self.root / "fake-zwrt-store",
            '#!/bin/sh\nprintf \'{"ok":true,"forwarded":true,"args":"%s"}\\n\' "$*"\n',
        )
        fake_store.chmod(0o755)
        env_fwd = os.environ.copy()
        env_fwd["ZWRT_OTA_STORE_BIN"] = fake_store.as_posix()
        fwd = subprocess.run(["sh", str(OTA_BIN), "hot-check", "--channel", "release"], env=env_fwd, capture_output=True, text=True)
        self.assertEqual(fwd.returncode, 0, fwd.stderr + fwd.stdout)
        fwd_json = json.loads(fwd.stdout)
        self.assertTrue(fwd_json["forwarded"])
        self.assertEqual(fwd_json["args"], "hot-check --channel release")

        # 3) CLI hot-* returns structured migration JSON when store binary is absent
        env_abs = os.environ.copy()
        env_abs["ZWRT_OTA_STORE_BIN"] = (self.root / "no-such-store").as_posix()
        ab = subprocess.run(["sh", str(OTA_BIN), "hot-list"], env=env_abs, capture_output=True, text=True)
        self.assertNotEqual(ab.returncode, 0)
        ab_json = json.loads(ab.stdout)
        self.assertFalse(ab_json["ok"])
        self.assertTrue(ab_json.get("migrated"))
        self.assertEqual(ab_json.get("target"), "luci-app-zwrt-store")

        # 4) Engine no longer bundles ZWRT_HOT_PLUGINS or hot_apply in ucode RPCD
        cli_txt = OTA_BIN.read_text(encoding="utf-8")
        self.assertNotIn("ZWRT_HOT_PLUGINS=", cli_txt)
        uc_txt = (REPO / "root/usr/share/rpcd/ucode/zwrt-ota.uc").read_text(encoding="utf-8")
        self.assertNotIn("hot_apply", uc_txt)
        self.assertNotIn("hot_list", uc_txt)

    def test_uci_defaults_migration_is_idempotent_and_cleans_legacy_cron(self):
        script_src = (REPO / "root/etc/uci-defaults/99-zwrt-ota").read_text(encoding="utf-8")
        # Redirect filesystem paths into temp root
        patched = (
            script_src.replace("/etc/config/ap3000m_ota", "$TASK_TMP/ap3000m_ota")
            .replace("/etc/ap3000m-ota-post.sh", "$TASK_TMP/old-post.sh")
            .replace("/etc/zwrt-ota-post.sh", "$TASK_TMP/new-post.sh")
            .replace("/etc/ap3000m-pending", "$TASK_TMP/old-pending")
            .replace("/etc/zwrt-ota-pending", "$TASK_TMP/new-pending")
            .replace("/etc/ap3000m-result", "$TASK_TMP/old-result")
            .replace("/etc/zwrt-ota-result", "$TASK_TMP/new-result")
            .replace("/etc/ap3000m-ota-post.pending", "$TASK_TMP/old-post.pending")
            .replace("/etc/zwrt-ota-post.pending", "$TASK_TMP/new-post.pending")
            .replace("/etc/crontabs/root", "$TASK_TMP/crontabs/root")
            .replace("/etc/crontabs", "$TASK_TMP/crontabs")
            .replace("/etc/init.d/zwrt-ota-boot", "$TASK_TMP/fake-boot")
            .replace("/etc/init.d/cron", "$TASK_TMP/fake-cron")
        )
        (self.root / "ap3000m_ota").write_text("config main 'main'\n", encoding="utf-8")
        (self.root / "old-post.sh").write_text("#!/bin/sh\necho migrated\n", encoding="utf-8")
        (self.root / "old-pending").write_text("AP3000M-immortalwrt-master-1\n", encoding="utf-8")
        (self.root / "crontabs").mkdir()
        (self.root / "crontabs/root").write_text(
            "15 4 * * * /usr/sbin/ap3000m-ota check --cache >/dev/null 2>&1\n",
            encoding="utf-8",
        )
        for name in ("fake-boot", "fake-cron"):
            p = write_lf(self.root / name, "#!/bin/sh\nexit 0\n")
            p.chmod(0o755)
        harness = '''
uci() {
    printf '%s\\n' "$*" >> "$TASK_TMP/uci.log"
    if [ "$1" = "-q" ]; then shift; fi
    case "$1:$2" in
        get:zwrt_ota.main.migrated) [ -f "$TASK_TMP/migrated" ] && echo 1 || return 1 ;;
        get:ap3000m_ota.main.tag_prefix) echo "AP3000M-" ;;
        get:ap3000m_ota.main.keep_mode) echo "full" ;;
        get:ap3000m_ota.main.keep_item) echo "network_wifi fm350" ;;
        set:zwrt_ota.main.migrated=1) touch "$TASK_TMP/migrated" ;;
        *) return 0 ;;
    esac
}
logger() { :; }
''' + patched.replace("#!/bin/sh\n", "", 1)
        res = run_shell(self.root, harness)
        self.assertEqual(res.returncode, 0, res.stderr)
        uci_log = (self.root / "uci.log").read_text(encoding="utf-8")
        self.assertIn("set zwrt_ota.main.tag_prefix=AP3000M-immortalwrt-master-", uci_log)
        self.assertIn("set zwrt_ota.main.keep_mode=full", uci_log)
        self.assertIn("add_list zwrt_ota.main.keep_item=fm350", uci_log)
        self.assertTrue((self.root / "new-post.sh").is_file())
        self.assertTrue((self.root / "new-pending").is_file())
        cron_lines = (self.root / "crontabs/root").read_text(encoding="utf-8").splitlines()
        self.assertEqual(cron_lines, ["15 4 * * * /usr/sbin/zwrt-ota check --cache >/dev/null 2>&1"])

    def test_delete_image_and_storage_status(self):
        img_dir = self.root
        (img_dir / "ZWRT-AP3000M-20260101.bin").write_bytes(b"fake-bin-data")
        (img_dir / "ZWRT-AP3000M-20260101.bin.json").write_text('{"tag":"ZWRT-AP3000M-20260101"}', encoding="utf-8")

        res_bad = self.shell('cmd_delete_image "../evil"\n')
        self.assertNotEqual(res_bad.returncode, 0)
        self.assertFalse(json.loads(res_bad.stdout)["ok"])

        res_ok = self.shell('cmd_delete_image "ZWRT-AP3000M-20260101"\n')
        self.assertEqual(res_ok.returncode, 0, res_ok.stdout + res_ok.stderr)
        data = json.loads(res_ok.stdout)
        self.assertTrue(data["ok"])
        self.assertEqual(data["deleted"], "ZWRT-AP3000M-20260101")
        self.assertFalse((img_dir / "ZWRT-AP3000M-20260101.bin").exists())
        self.assertFalse((img_dir / "ZWRT-AP3000M-20260101.bin.json").exists())

        res_st = self.shell('cmd_ui_status\n')
        self.assertEqual(res_st.returncode, 0, res_st.stderr)
        st = json.loads(res_st.stdout)
        self.assertIn("storage", st)
        self.assertIn("tmp_free_kb", st["storage"])
        self.assertIn("overlay_free_kb", st["storage"])
        self.assertIn("ota_used_kb", st["storage"])

    def test_v170_preflight_bloat_snapshots_and_sync_cron(self):
        snap_root = self.root / "restore_root"
        src_dir = self.root / "fake_etc"
        (src_dir / "config").mkdir(parents=True, exist_ok=True)
        (src_dir / "config/network").write_text("config interface 'lan'\n", encoding="utf-8")
        big_cache = self.root / "logs" / "huge.log"
        big_cache.parent.mkdir(parents=True, exist_ok=True)
        big_cache.write_bytes(b"x" * 65536)

        # Build a malicious path-traversal snapshot tarball to verify rejection
        import io
        import tarfile
        (self.root / "backups").mkdir(parents=True, exist_ok=True)
        evil_tar = self.root / "backups" / "evil-traversal.tar.gz"
        with tarfile.open(evil_tar, "w:gz") as tf:
            info = tarfile.TarInfo(name="../pwned.txt")
            info.size = 3
            tf.addfile(info, io.BytesIO(b"bad"))

        res = self.shell(
            f'''
backup_core_config() {{
    tar -cf - -C "{src_dir.as_posix()}" config 2>/dev/null | gzip -1 > "$1"
}}
sysupgrade() {{
    if [ "$1" = "-l" ]; then
        printf '%s\\n' "{big_cache.as_posix()}" "{(src_dir / 'config/network').as_posix()}"
        return 0
    fi
    return 0
}}
mem_avail_kb() {{ printf '500000'; }}
estimate_backup_kb() {{ printf '24576'; }}
PF=$(cmd_preflight --mode full)
printf '%s\\n' "$PF" > "$TASK_TMP/pf.json"

CR=$(cmd_snapshot_create)
printf '%s\\n' "$CR" > "$TASK_TMP/cr.json"
SN=$(printf '%s' "$CR" | jq -r '.name')
LS=$(cmd_snapshots_list)
printf '%s\\n' "$LS" > "$TASK_TMP/ls.json"

SNAPSHOT_RESTORE_ROOT="{snap_root.as_posix()}" cmd_snapshot_restore "$SN" > "$TASK_TMP/rs_ok.json"
SNAPSHOT_RESTORE_ROOT="{snap_root.as_posix()}" cmd_snapshot_restore "evil-traversal.tar.gz" > "$TASK_TMP/rs_bad.json" || true
cmd_snapshot_delete "$SN" > "$TASK_TMP/del.json"

CRON_FILE="$TASK_TMP/crontab.root"
cfg() {{ [ "$1" = "auto_check" ] && printf '1' || return 1; }}
cmd_sync_cron > "$TASK_TMP/cron_on.json"
cp "$CRON_FILE" "$TASK_TMP/cron_after_on"
cfg() {{ [ "$1" = "auto_check" ] && printf '0' || return 1; }}
cmd_sync_cron > "$TASK_TMP/cron_off.json"
cp "$CRON_FILE" "$TASK_TMP/cron_after_off"
''',
            API_JSON="[]",
        )
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)

        pf = json.loads((self.root / "pf.json").read_text(encoding="utf-8"))
        self.assertTrue(len(pf["backup_top"]) >= 1)
        self.assertTrue(len(pf["backup_bombs"]) >= 1)
        bloat_row = [c for c in pf["checks"] if c["id"] == "backup_bloat"][0]
        self.assertEqual(bloat_row["status"], "warn")

        cr = json.loads((self.root / "cr.json").read_text(encoding="utf-8"))
        self.assertTrue(cr["ok"])
        ls_data = json.loads((self.root / "ls.json").read_text(encoding="utf-8"))
        self.assertTrue(ls_data["ok"])
        self.assertTrue(any(s["name"] == cr["name"] for s in ls_data["snapshots"]))

        rs_ok = json.loads((self.root / "rs_ok.json").read_text(encoding="utf-8"))
        self.assertTrue(rs_ok["ok"])
        self.assertTrue((snap_root / "config/network").is_file())
        rs_bad = json.loads((self.root / "rs_bad.json").read_text(encoding="utf-8"))
        self.assertFalse(rs_bad["ok"])
        self.assertIn("路径穿越", rs_bad["error"])

        del_res = json.loads((self.root / "del.json").read_text(encoding="utf-8"))
        self.assertTrue(del_res["ok"])
        self.assertIn("zwrt-ota check --cache", (self.root / "cron_after_on").read_text(encoding="utf-8"))
        self.assertNotIn("zwrt-ota check --cache", (self.root / "cron_after_off").read_text(encoding="utf-8"))

    def test_v210_multiformat_efi_disambiguation_pkg_audit_and_etag_pat(self):
        # 1) RF-4: Multi-format (.itb / .img.gz / combined-efi vs combined) & 3-col DL_TAG_FILE progress
        itb_payload = b"FIT-ITB-IMAGE-PAYLOAD-2026"
        itb_sha = hashlib.sha256(itb_payload).hexdigest()
        (self.root / "itb.fixture").write_bytes(itb_payload)

        api_itb = json.dumps([
            {
                "id": 201,
                "tag_name": "ZWRT-AP3000M-26.12.27",
                "draft": False,
                "prerelease": False,
                "published_at": "2026-12-27T00:00:00Z",
                "assets": [
                    {
                        "name": "immortalwrt-mediatek-filogic-airpi_ap3000m-squashfs-sysupgrade.itb",
                        "size": len(itb_payload),
                        "digest": f"sha256:{itb_sha}",
                    }
                ],
            }
        ])
        res_itb = self.shell(
            '''
curl() {
  local out=""
  while [ $# -gt 0 ]; do [ "$1" = "-o" ] && { shift; out="$1"; }; shift; done
  cp "$TASK_TMP/itb.fixture" "$out"
}
img=$(cmd_download --tag ZWRT-AP3000M-26.12.27)
printf 'IMG=%s\n' "$img"
verified_local ZWRT-AP3000M-26.12.27 >/dev/null
printf 'ZWRT-AP3000M-26.12.27 %s ZWRT-AP3000M-26.12.27.itb\n' "$(wc -c < "$img" | tr -d ' ')" > "$DL_TAG_FILE"
printf '12345' > "$TASK_TMP/ZWRT-AP3000M-26.12.27.itb.part"
ui_json=$(cmd_ui_status | jq -c .)
printf 'UI=%s\n' "$ui_json"
del_json=$(cmd_delete_image ZWRT-AP3000M-26.12.27 | jq -c .)
printf 'DEL=%s\n' "$del_json"
''',
            API_JSON=api_itb,
        )
        self.assertEqual(res_itb.returncode, 0, res_itb.stderr + res_itb.stdout)
        self.assertIn("ZWRT-AP3000M-26.12.27.itb", res_itb.stdout)
        ui_line = [ln[3:] for ln in res_itb.stdout.splitlines() if ln.startswith("UI=")][0]
        ui_obj = json.loads(ui_line)
        self.assertIn("ZWRT-AP3000M-26.12.27", ui_obj["images"])
        self.assertEqual(ui_obj["download_bytes"], 5)
        del_line = [ln[4:] for ln in res_itb.stdout.splitlines() if ln.startswith("DEL=")][0]
        self.assertTrue(json.loads(del_line)["ok"])

        # x86_64 combined-efi.img.gz vs combined.img.gz auto-disambiguation + real board ambiguity still rejected
        api_x86 = json.dumps([
            {
                "id": 202,
                "tag_name": "ZWRT-AP3000M-x86-1",
                "draft": False,
                "prerelease": False,
                "published_at": "2026-12-27T01:00:00Z",
                "assets": [
                    {"name": "immortalwrt-x86-64-generic-squashfs-combined-efi.img.gz", "size": 100, "digest": "sha256:" + "a" * 64},
                    {"name": "immortalwrt-x86-64-generic-squashfs-combined.img.gz", "size": 100, "digest": "sha256:" + "b" * 64},
                ],
            }
        ])
        api_ambig = json.dumps([
            {
                "id": 203,
                "tag_name": "ZWRT-AP3000M-ambig-1",
                "draft": False,
                "prerelease": False,
                "published_at": "2026-12-27T01:00:00Z",
                "assets": [
                    {"name": "immortalwrt-boardA-squashfs-sysupgrade.img.gz", "size": 100, "digest": "sha256:" + "a" * 64},
                    {"name": "immortalwrt-boardB-squashfs-sysupgrade.img.gz", "size": 100, "digest": "sha256:" + "b" * 64},
                ],
            }
        ])
        efi_dir = self.root / "efi"
        efi_dir.mkdir()
        r_efi = self.shell('printf "%s" "$API_JSON" | parse_tag ""', API_JSON=api_x86, ZWRT_OTA_EFI_DIR=efi_dir.as_posix())
        self.assertIn("combined-efi.img.gz", r_efi.stdout)
        r_bios = self.shell('printf "%s" "$API_JSON" | parse_tag ""', API_JSON=api_x86, ZWRT_OTA_EFI_DIR=(self.root / "no-efi").as_posix())
        self.assertIn("squashfs-combined.img.gz", r_bios.stdout)
        r_amb = self.shell('printf "%s" "$API_JSON" | parse_tag ""', API_JSON=api_ambig, ZWRT_OTA_EFI_DIR=efi_dir.as_posix())
        self.assertEqual(r_amb.stdout.strip(), "", "genuine multi-board ambiguity must still be rejected")

        # 2) pkg-audit (apk + opkg) & preflight check #9 user_pkgs
        sr_apk = self.root / "sr-apk"
        (sr_apk / "etc/apk").mkdir(parents=True)
        (sr_apk / "rom/etc/apk").mkdir(parents=True)
        (sr_apk / "lib/apk/db").mkdir(parents=True)
        write_lf(sr_apk / "etc/apk/world", "# world\n!excluded\n@edge\nbase-files\nbusybox\nsing-box>=1.11\nttyd@comm\nkmod-usb-net\n")
        write_lf(sr_apk / "rom/etc/apk/world", "base-files\nbusybox\n")
        write_lf(sr_apk / "lib/apk/db/installed", "P:base-files\nV:1-r1\n\nP:sing-box\nV:1.11.4-r1\n\nP:ttyd\nV:1.7.7-r1\n\nP:kmod-usb-net\nV:6.12.74-r1\n\n")
        r_pa = self.shell('cmd_pkg_audit', ZWRT_OTA_SYSROOT=sr_apk.as_posix())
        self.assertEqual(r_pa.returncode, 0, r_pa.stderr + r_pa.stdout)
        pa = json.loads(r_pa.stdout)
        self.assertTrue(pa["ok"])
        self.assertEqual(pa["schema"], 1)
        self.assertEqual(pa["backend"], "apk")
        self.assertTrue(pa["rom_baseline_available"])
        self.assertEqual(pa["packages"], ["sing-box", "ttyd"])
        self.assertEqual(pa["kmod_excluded"], ["kmod-usb-net"])
        self.assertIn("sing-box", pa["reinstall_cmd"])
        self.assertNotIn("kmod-usb-net", pa["reinstall_cmd"])
        self.assertNotIn("busybox", pa["reinstall_cmd"])

        # preflight includes check #9 user_pkgs warning
        r_pf = self.shell(
            '''
sysupgrade() { return 0; }
cmd_scan_plugins() { printf '[{"id":"network_wifi","installed":true,"selected":true,"size_kb":100,"paths":["/etc/config"]}]'; }
audit_backup_bloat() { printf '{"top":[],"bombs":[]}'; }
cmd_preflight --mode custom
''',
            ZWRT_OTA_SYSROOT=sr_apk.as_posix(),
        )
        self.assertEqual(r_pf.returncode, 0, r_pf.stderr + r_pf.stdout)
        pf = json.loads(r_pf.stdout)
        up_rows = [c for c in pf["checks"] if c["id"] == "user_pkgs"]
        self.assertEqual(len(up_rows), 1)
        self.assertEqual(up_rows[0]["status"], "warn")
        self.assertEqual(pf["user_installed_count"], 2)

        # opkg mode pkg-audit (unsorted + duplicate entries -> portable sort without trailing -o)
        sr_opkg = self.root / "sr-opkg"
        (sr_opkg / "usr/lib/opkg").mkdir(parents=True)
        (sr_opkg / "rom/usr/lib/opkg").mkdir(parents=True)
        write_lf(
            sr_opkg / "usr/lib/opkg/status",
            "Package: busybox\nVersion: 1.36\nStatus: install user installed\n\n"
            "Package: zpkg\nVersion: 1.0\nStatus: install user installed\n\n"
            "Package: htop\nVersion: 3.3.0\nStatus: install user installed\n\n"
            "Package: htop\nVersion: 3.3.0\nStatus: install user installed\n\n"
            "Package: kmod-tun\nVersion: 6.6\nStatus: install user installed\n\n",
        )
        write_lf(sr_opkg / "rom/usr/lib/opkg/status", "Package: busybox\nVersion: 1.36\nStatus: install user installed\n\n")
        r_po = self.shell('cmd_pkg_audit', ZWRT_OTA_SYSROOT=sr_opkg.as_posix())
        po = json.loads(r_po.stdout)
        self.assertEqual(po["backend"], "opkg")
        self.assertEqual(po["packages"], ["htop", "zpkg"])
        self.assertEqual(po["kmod_excluded"], ["kmod-tun"])

        ota_src = (REPO / "root/usr/sbin/zwrt-ota").read_text(encoding="utf-8")
        self.assertNotIn('sort -u "$tmp_exp" -o "$tmp_exp"', ota_src)
        self.assertNotIn('sort -u "$expanded" -o "$expanded"', ota_src)
        self.assertIn("trap 'rm -f \"${cfg_f:-}\"' EXIT INT TERM", ota_src)

        # 3) RF-3: ETag 304 caching + standalone 0600 PAT via curl -K + 403 rate-limit diagnostic
        tok_secret = "github_pat_OtaWave2Secret888"
        r_etag = run_shell(
            self.root,
            SOURCE + f'''
jq() {{ "$OTA_TEST_JQ" "$@"; }}
cfg() {{ return 1; }}
repo() {{ printf '%s' "${{MOCK_REPO:-AA9skillz-BN/OpenWRT-CI}}"; }}
tag_prefix() {{ printf 'ZWRT-AP3000M-'; }}
asset_match() {{ printf ''; }}
work_dir() {{ printf '%s' "$TASK_TMP"; }}
OTA_TOKEN_FILE="$TASK_TMP/etc/zwrt-ota/github_token"
API_LIST_CACHE="$TASK_TMP/api-list.json"
API_LIST_ETAG="$TASK_TMP/api-list.etag"
API_LIST_REPO="$TASK_TMP/api-list.repo"
DL_TAG_FILE="$TASK_TMP/dl.tag"
DL_RESULT_FILE="$TASK_TMP/dl.result"
CACHE_FILE="$TASK_TMP/check.json"
OP_FILE="$TASK_TMP/op.json"
OP_LOG="$TASK_TMP/op.log"
LOCK="$TASK_TMP/ota.lock"
PENDING_FILE="$TASK_TMP/pending"
RESULT_FILE="$TASK_TMP/result"
POST_SCRIPT_FILE="$TASK_TMP/post.sh"
HOT_FAST_MIRROR_FILE="$TASK_TMP/fast"

printf '%s\\n' "{tok_secret}" | cmd_set_token >/dev/null
stat_mode=$(stat -c %a "$OTA_TOKEN_FILE" 2>/dev/null || stat -f %Lp "$OTA_TOKEN_FILE")
printf 'MODE=%s\\n' "$stat_mode"
ui_out=$(cmd_ui_status | jq -c .)
printf 'UI_TOK=%s\\n' "$ui_out"

curl() {{
  printf 'ARGV: %s\\n' "$*" >> "$TASK_TMP/curl.log"
  local hdr="" out="" cfgf="" wf=""
  while [ $# -gt 0 ]; do
    case "$1" in
      -D) shift; hdr="$1" ;;
      -o) shift; out="$1" ;;
      -K) shift; cfgf="$1" ;;
      -w) shift; wf="$1" ;;
    esac
    shift
  done
  [ -n "$cfgf" ] && [ -r "$cfgf" ] && sed 's/^/CFG: /' "$cfgf" >> "$TASK_TMP/curl.log"
  local m
  m=$(cat "$TASK_TMP/curl.mode")
  if [ "$m" = "200" ]; then
    printf 'HTTP/2 200\\r\\netag: W/"ota-etag-1"\\r\\nx-ratelimit-remaining: 4998\\r\\n\\r\\n' > "$hdr"
    printf '[{{"id":1,"tag_name":"ZWRT-AP3000M-v1","draft":false,"prerelease":false,"assets":[]}}]' > "$out"
    printf '200'
    return 0
  elif [ "$m" = "304" ]; then
    printf 'HTTP/2 304\\r\\netag: W/"ota-etag-1"\\r\\n\\r\\n' > "$hdr"
    : > "$out"
    printf '304'
    return 0
  elif [ "$m" = "403" ]; then
    printf 'HTTP/2 403\\r\\nx-ratelimit-remaining: 0\\r\\n\\r\\n' > "$hdr"
    printf '{{"message":"API rate limit exceeded"}}' > "$out"
    printf '403'
    return 0
  fi
  return 22
}}

printf '200' > "$TASK_TMP/curl.mode"
out1=$(fetch_api)
printf 'OUT1=%s\\n' "$out1"
printf '304' > "$TASK_TMP/curl.mode"
out2=$(fetch_api)
printf 'OUT2=%s\\n' "$out2"
printf '403' > "$TASK_TMP/curl.mode"
if fetch_api >/dev/null 2>"$TASK_TMP/rl.err"; then
  printf 'RL_RC=0\\n'
else
  printf 'RL_RC=1\\n'
fi
printf 'RL_ERR=%s\\n' "$(cat "$TASK_TMP/rl.err")"
''',
        )
        self.assertEqual(r_etag.returncode, 0, r_etag.stderr + r_etag.stdout)
        self.assertIn("MODE=600", r_etag.stdout)
        ui_tok_line = [ln[7:] for ln in r_etag.stdout.splitlines() if ln.startswith("UI_TOK=")][0]
        self.assertTrue(json.loads(ui_tok_line)["has_github_token"])
        self.assertNotIn(tok_secret, ui_tok_line)
        self.assertIn("ZWRT-AP3000M-v1", [ln for ln in r_etag.stdout.splitlines() if ln.startswith("OUT2=")][0])
        self.assertIn("RL_RC=1", r_etag.stdout)
        self.assertIn("PAT", r_etag.stdout)
        clog = (self.root / "curl.log").read_text(encoding="utf-8")
        self.assertFalse(any(ln.startswith("ARGV:") and tok_secret in ln for ln in clog.splitlines()))
        self.assertTrue(any(ln.startswith("CFG:") and tok_secret in ln for ln in clog.splitlines()))
        self.assertIn('If-None-Match: W/\\"ota-etag-1\\"', clog)


@unittest.skipUnless(UCODE, "ucode runtime required (installed by CI)")
class OtaRpcTests(unittest.TestCase):
    def test_zwrt_ota_rpc_contract(self):
        source = (REPO / "root/usr/share/rpcd/ucode/zwrt-ota.uc").read_text(encoding="utf-8")
        source = re.sub(r"^import .*?;$", "", source, flags=re.M)
        harness = '''
let code = 0, output = 'started', calls = [], is_enabled = '1', files = {}, store = {};
function popen(command, mode) {
    push(calls, command);
    return { write: function() {}, read: function() { return output; }, close: function() { return code; } };
}
function readfile(p) {
    if (p == '/etc/zwrt-build.tag') return 'ZWRT-AP3000M-fixture';
    return files[p] ?? null;
}
function writefile(p, v) { files[p] = '' + v; return length('' + v); }
function unlink(p) { delete files[p]; return true; }
function chmod(p, m) { return true; }
function mkdir(p, m) { return true; }
function stat(p) { return { mtime: 100 }; }
function cursor() {
    return {
        get: function(c, s, k) {
            assert(c == 'zwrt_ota');
            if (k == 'enabled') return is_enabled;
            return store[k] ?? null;
        },
        set: function(c, s, k, v) { assert(c == 'zwrt_ota'); store[k] = v; return true; },
        delete: function(c, s, k) { assert(c == 'zwrt_ota'); delete store[k]; return true; },
        commit: function(c) { assert(c == 'zwrt_ota'); return true; }
    };
}
function load_backend() {
''' + source + '''
}
let api = load_backend()['luci.zwrt_ota'];
let req = { args: { keep: true, tag: 'ZWRT-test' } };
let r = api.upgrade.call(req);
assert(r.started == true);
assert(index(calls[0], '/usr/sbin/zwrt-ota upgrade --background --keep --yes --tag ZWRT-test') >= 0);

let rm = api.upgrade.call({ args: { keep: true, tag: 'ZWRT-test', mode: 'custom' } });
assert(rm.started == true);
assert(api.upgrade.call({ args: { keep: true, tag: 'ZWRT-test', mode: 'bad;cmd' } }).error != null);

assert(api.save_keep.call({ args: { mode: 'custom', items: ['zwrt_theme', 'fm350'] } }).ok == true);
assert(store.keep_mode == 'custom' && length(store.keep_item) == 2);
assert(api.save_keep.call({ args: { mode: 'custom', items: ['../bad'] } }).error != null);

assert(api.set_settings.call({ args: { keep_config: true, use_mirror: false, auto_check: false } }).ok == true);
assert(store.use_mirror == '0' && store.auto_check == '0');

files['/tmp/zwrt-ota-check.json'] = '{"stale":true}';
let sr = api.set_source.call({ args: { repo: 'AA9skillz-BN/OpenWRT-CI', tag_prefix: 'AP3000M-immortalwrt-master-', asset_match: 'airpi_ap3000m' } });
assert(sr.ok == true);
assert(store.repo == 'AA9skillz-BN/OpenWRT-CI' && store.asset_match == 'airpi_ap3000m');
assert(files['/tmp/zwrt-ota-check.json'] == null);
assert(api.set_source.call({ args: { repo: 'bad repo;id', tag_prefix: '', asset_match: '' } }).error != null);
assert(api.set_source.call({ args: { repo: '', tag_prefix: '', asset_match: '' } }).ok == true);
assert(api.set_source.call({ args: { repo: 'AA9skillz-BN/OpenWRT-CI', tag_prefix: '', asset_match: '', github_token: 'ghp_ValidOta123', clear_token: false } }).ok == true);
assert(store.github_token == null, 'github_token must never be stored in UCI');
assert(api.set_source.call({ args: { repo: '', tag_prefix: '', asset_match: '', github_token: 'bad token space', clear_token: false } }).error != null);
output = '{"ok":true,"schema":1,"backend":"apk","packages":["ttyd"],"user_packages":[{"name":"ttyd","version":"1.7"}],"kmod_excluded":[],"user_installed_count":1,"reinstall_cmd":"apk update && apk add ttyd"}';
assert(api.pkg_audit.call().user_installed_count == 1);

output = '{"ok":true,"syntax_ok":true,"syntax_error":"","lines":2,"bytes":20,"has_crlf":false,"warnings":[]}';
assert(api.script_check.call({ args: { content: '#!/bin/sh\\necho hi\\n' } }).syntax_ok == true);
assert(api.script_save.call({ args: { enabled: true, content: '#!/bin/sh\\necho hi\\n' } }).ok == true);
assert(api.script_get.call().enabled == true);

output = '{"ok":true,"can_proceed":true,"blocked_count":0,"warn_count":0,"checks":[]}';
assert(api.preflight.call({ args: { tag: 'ZWRT-test', mode: 'custom' } }).can_proceed == true);
assert(api.preflight.call({ args: { tag: 'bad;tag', mode: 'custom' } }).error != null);

/* plugins scan caches and invalidates on save_keep */
output = '[{"id":"fm350","installed":true,"selected":true}]';
let before_pl = length(calls);
assert(length(api.plugins.call().plugins) == 1);
assert(length(calls) == before_pl + 1);
assert(length(api.plugins.call().plugins) == 1);
assert(length(calls) == before_pl + 1);
assert(api.save_keep.call({ args: { mode: 'custom', items: ['fm350'] } }).ok == true);
assert(length(api.plugins.call().plugins) == 1);
assert(length(calls) == before_pl + 2);
assert(api.hot_list == null && api.hot_apply == null && api.hot_rollback == null);
output = '{"ok":true,"dir":"/etc/zwrt-ota-backups","total_kb":12,"snapshots":[]}';
assert(api.snapshots_list.call().ok == true);
output = '{"ok":true,"name":"config-manual-20261218.tar.gz","size_bytes":4096}';
assert(api.snapshot_create.call().ok == true);
output = '{"ok":true,"restored":"config-manual-20261218.tar.gz","files":10}';
assert(api.snapshot_restore.call({ args: { name: 'config-manual-20261218.tar.gz' } }).ok == true);
assert(api.snapshot_restore.call({ args: { name: '../evil.tar.gz' } }).ok == false);
output = '{"ok":true,"deleted":"config-manual-20261218.tar.gz"}';
assert(api.snapshot_delete.call({ args: { name: 'config-manual-20261218.tar.gz' } }).ok == true);
assert(api.snapshot_delete.call({ args: { name: 'bad;rm.tar.gz' } }).ok == false);

is_enabled = '0';
let count = length(calls);
assert(api.upgrade.call(req).error != null);
assert(api.download.call(req).error != null);
assert(api.check.call().error != null);
assert(api.set_source.call({ args: { repo: 'a/b', tag_prefix: '', asset_match: '' } }).error != null);
assert(api.save_keep.call({ args: { mode: 'custom', items: ['fm350'] } }).error != null);
assert(length(calls) == count);

is_enabled = '1';
assert(api.upgrade.call({ args: { keep: true, tag: 'ZWRT-test; id' } }).error != null);
assert(api.upgrade_tag.call({ args: { keep: true, tag: 'ZWRT-test; id' } }).error != null);
assert(api.download.call({ args: { tag: 'ZWRT-test; id' } }).error != null);
assert(length(calls) == count);

code = 0; output = '{"latest":"ZWRT-ok"}';
assert(api.check.call().latest == 'ZWRT-ok');
print('zwrt-ota rpc verified\\n');
'''
        with tempfile.TemporaryDirectory() as directory:
            script = Path(directory) / "rpc.uc"
            write_lf(script, harness)
            result = subprocess.run([UCODE, str(script)], text=True, capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("zwrt-ota rpc verified", result.stdout)

    def test_release_notes_and_compact_density_contracts(self):
        js = (REPO / "htdocs/luci-static/resources/view/zwrt-ota/overview.js").read_text(encoding="utf-8")
        self.assertIn("openFirmwareNotesModal", js)
        self.assertIn("renderMarkdownNodes", js)
        css = (REPO / "htdocs/luci-static/resources/view/zwrt-ota/overview.css").read_text(encoding="utf-8")
        self.assertIn('html[data-density="compact"]', css)
        self.assertIn(".ota-notes-body", css)
        self.assertIn(".ota-nav-bar", css)
        self.assertIn(".ota-summary-strip", css)
        self.assertIn("switchMainTab", js)
        self.assertIn("createRebootGuardian", js)
        self.assertIn("downloadLocalBackup", js)
        self.assertIn("callDeleteImage", js)
        self.assertIn("callMirrorTest", js)
        self.assertIn(".ota-reboot-ring", css)
        self.assertIn(".ota-flash-scene", css)
        self.assertIn(".ota-flash-steps", css)
        self.assertIn("ota-pkt-drop", css)
        self.assertIn("ota-flash-stage", js)
        self.assertIn(".ota-mirror-res", css)


if __name__ == "__main__":
    unittest.main()
