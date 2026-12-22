'use strict';

import { popen, readfile, writefile, unlink, chmod, stat } from 'fs';
import { cursor } from 'uci';

const CLI = '/usr/sbin/zwrt-ota';
const CONF_PKG = 'zwrt_ota';
const POST_SCRIPT = '/etc/zwrt-ota-post.sh';
const POST_LOG = '/etc/zwrt-ota-post.log';
const CACHE_FILE = '/tmp/zwrt-ota-check.json';
const PLUGINS_CACHE_FILE = '/tmp/zwrt-ota-plugins-cache.json';
const HOTLIST_CACHE_FILE = '/tmp/zwrt-ota-hotlist-cache.json';
const PLUGINS_CACHE_TTL = 120;
const HOTLIST_CACHE_TTL = 30;
const MAX_SCRIPT_BYTES = 32768;

function run(args) {
	let p = popen(CLI + ' ' + args + ' 2>&1', 'r');
	if (!p)
		return { code: -1, output: '无法启动 OTA 命令' };
	let out = p.read('all') ?? '';
	let code = p.close();
	return { code: code, output: out };
}

function enabled() {
	let c = cursor();
	return c.get(CONF_PKG, 'main', 'enabled') != '0';
}

function start(args) {
	if (!enabled())
		return { error: 'OTA 页面操作已关闭；仍可在命令行手动执行' };
	let r = run(args);
	if (r.code != 0 || trim(r.output) != 'started')
		return { error: trim(r.output) || '后台任务启动失败', started: false };
	return { started: true };
}

function valid_tag(tag) {
	return type(tag) == 'string' && length(tag) > 0 && length(tag) <= 128 && match(tag, /^[A-Za-z0-9._-]+$/);
}

function valid_mode(m) {
	return m == 'full' || m == 'custom' || m == 'wipe';
}

function valid_item(id) {
	return type(id) == 'string' && length(id) > 0 && length(id) <= 64 && match(id, /^[A-Za-z0-9._-]+$/);
}

function valid_repo(r) {
	return type(r) == 'string' && (r == '' || (length(r) <= 128 && match(r, /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/)));
}

function valid_channel_token(v) {
	return type(v) == 'string' && (v == '' || (length(v) <= 96 && match(v, /^[A-Za-z0-9._-]+$/)));
}

function valid_hot_id(id) {
	return id == 'zwrt-dash' || id == 'zwrt' || id == 'zwrt-ota' || id == 'zwrt-fancontrol' || id == 'zwrt-turboacc'
		|| id == 'zwrt-wizard' || id == 'zwrt-behav' || id == 'zwrt-files' || id == 'zwrt-pbr' || id == 'zwrt-ai';
}

function valid_hot_channel(ch) {
	return ch == '' || ch == 'release' || ch == 'main';
}

function valid_snapshot_name(n) {
	return type(n) == 'string' && length(n) > 7 && length(n) <= 128 &&
		match(n, /^[A-Za-z0-9._-]+\.tar\.gz$/) && index(n, '..') < 0;
}

function parse_json(s, fallback) {
	if (!s || length(trim(s)) == 0)
		return fallback;

	try {
		return json(s);
	}
	catch (e) {
		return fallback;
	}
}

function path_mtime(p) {
	try {
		let st = stat(p);
		return st ? (st.mtime ?? 0) : 0;
	}
	catch (e) {
		return 0;
	}
}

function plugins_cache_sig() {
	return '' + path_mtime('/etc/config')
		+ ':' + path_mtime('/etc/config/zwrt_ota')
		+ ':' + path_mtime('/usr/lib/opkg/status')
		+ ':' + path_mtime('/etc/apk/world');
}

function hotlist_cache_sig() {
	return '' + path_mtime('/tmp/zwrt-ota-hot-op.json')
		+ ':' + path_mtime('/tmp/zwrt-ota-hot-check.json')
		+ ':' + path_mtime('/etc/zwrt-ota-hotplug')
		+ ':' + path_mtime('/usr/lib/opkg/status');
}

function read_json_cache(file, ttl, sig) {
	let raw = readfile(file);
	if (!raw)
		return null;
	let obj = parse_json(raw, null);
	if (!obj || type(obj) != 'object' || obj.sig != sig || obj.ts == null)
		return null;
	let age = time() - int(obj.ts);
	if (age < 0 || age > ttl)
		return null;
	return obj.data ?? null;
}

function write_json_cache(file, sig, data) {
	try {
		writefile(file, sprintf('%J', { ts: time(), sig: sig, data: data }));
	}
	catch (e) {}
}

function invalidate_read_caches() {
	unlink(PLUGINS_CACHE_FILE);
	unlink(HOTLIST_CACHE_FILE);
}

function current_version() {
	let t = readfile('/etc/zwrt-build.tag');
	if (!t)
		t = readfile('/etc/ap3000m-build.tag');

	return t ? trim(t) : null;
}

function normalize_script(raw) {
	if (type(raw) != 'string')
		return '';
	return replace(raw, /\r\n?/g, '\n');
}

function run_with_temp_script(subcmd, raw) {
	let content = normalize_script(raw);
	if (length(content) == 0)
		return { ok: false, error: '脚本内容为空' };
	if (length(content) > MAX_SCRIPT_BYTES)
		return { ok: false, error: '脚本体积超过 32KB 上限' };
	let tmp = '/tmp/zwrt-ota-uc-' + subcmd + '.sh';
	if (!writefile(tmp, content))
		return { ok: false, error: '无法写入临时脚本文件' };
	let r = run(subcmd + ' ' + tmp);
	unlink(tmp);
	let parsed = parse_json(r.output, null);
	if (!parsed)
		return { ok: false, error: trim(r.output) || '脚本检查执行失败' };
	return parsed;
}

function resolve_upgrade_flag(req) {
	let mode = req.args.mode ?? '';
	if (mode != '') {
		if (!valid_mode(mode))
			return { error: '非法保留模式' };
		return { flag: '--mode ' + mode };
	}
	return { flag: (req.args.keep == true) ? '--keep' : '--wipe' };
}

return {
	'luci.zwrt_ota': {
		status: {
			call: function() {
				let st = parse_json(run('ui-status').output, null) ?? {};
				st['build_tag'] = current_version();
				return st;
			}
		},

		plugins: {
			call: function() {
				let sig = plugins_cache_sig();
				let cached = read_json_cache(PLUGINS_CACHE_FILE, PLUGINS_CACHE_TTL, sig);
				if (type(cached) == 'array')
					return { plugins: cached };
				let list = parse_json(run('scan-plugins').output, null);
				if (!list)
					return { error: '无法扫描已安装插件列表', plugins: [] };
				write_json_cache(PLUGINS_CACHE_FILE, sig, list);
				return { plugins: list };
			}
		},

		preflight: {
			args: { tag: '', mode: '' },
			call: function(req) {
				let tag = req.args.tag ?? '';
				let mode = req.args.mode ?? '';
				if (tag != '' && !valid_tag(tag))
					return { error: '非法版本号' };
				if (mode != '' && !valid_mode(mode))
					return { error: '非法保留模式' };
				let args = 'preflight' + (tag ? ' --tag ' + tag : '') + (mode ? ' --mode ' + mode : '');
				let r = run(args);
				let parsed = parse_json(r.output, null);
				if (!parsed)
					return { error: trim(r.output) || '刷前检查无输出' };
				return parsed;
			}
		},

		check: {
			call: function() {
				if (!enabled())
					return { error: 'OTA 页面操作已关闭' };
				let result = run('check --json');
				let raw = result.output;
				let r = result.code == 0 ? parse_json(raw, null) : null;

				if (!r)
					return { error: raw ? trim(raw) : '检查失败：无输出（检查 DNS / 网络）' };

				return r;
			}
		},

		download: {
			args: { tag: '' },
			call: function(req) {
				let tag = req.args.tag ?? '';
				if (tag != '' && !valid_tag(tag))
					return { error: '非法版本号' };
				return start('download --background' + (tag ? ' --tag ' + tag : ''));
			}
		},

		upgrade: {
			args: { keep: true, tag: '', mode: '' },
			call: function(req) {
				let resolved = resolve_upgrade_flag(req);
				if (resolved.error)
					return { error: resolved.error };
				let tag = req.args.tag ?? '';
				if (tag != '' && !valid_tag(tag))
					return { error: '非法版本号' };
				return start('upgrade --background ' + resolved.flag + ' --yes' + (tag ? ' --tag ' + tag : ''));
			}
		},

		/* 指定版本（回滚）：只允许 tag 形状，防止把参数拼进 shell */
		upgrade_tag: {
			args: { tag: '', keep: true, mode: '' },
			call: function(req) {
				let tag = req.args.tag ?? '';
				if (!valid_tag(tag))
					return { error: '非法版本号' };
				let resolved = resolve_upgrade_flag(req);
				if (resolved.error)
					return { error: resolved.error };
				return start('upgrade --background --tag ' + tag + ' ' + resolved.flag + ' --yes');
			}
		},

		set_settings: {
			args: { keep_config: true, use_mirror: true, auto_check: true },
			call: function(req) {
				let c = cursor();
				c.set(CONF_PKG, 'main', 'keep_config', req.args.keep_config ? '1' : '0');
				c.set(CONF_PKG, 'main', 'use_mirror', req.args.use_mirror ? '1' : '0');
				if ('auto_check' in req.args)
					c.set(CONF_PKG, 'main', 'auto_check', req.args.auto_check ? '1' : '0');
				if (!req.args.keep_config) {
					c.set(CONF_PKG, 'main', 'keep_mode', 'wipe');
				}
				else if (c.get(CONF_PKG, 'main', 'keep_mode') == 'wipe') {
					c.set(CONF_PKG, 'main', 'keep_mode', 'custom');
				}
				c.commit(CONF_PKG);
				if ('auto_check' in req.args)
					run('sync-cron');
				invalidate_read_caches();
				return { ok: true };
			}
		},

		set_source: {
			args: { repo: '', tag_prefix: '', asset_match: '' },
			call: function(req) {
				if (!enabled())
					return { error: 'OTA 页面操作已关闭' };
				let repo = trim(req.args.repo ?? '');
				let prefix = trim(req.args.tag_prefix ?? '');
				let am = trim(req.args.asset_match ?? '');
				if (!valid_repo(repo))
					return { error: '仓库格式无效，应为 owner/repo（留空恢复机型默认）' };
				if (!valid_channel_token(prefix))
					return { error: '版本标签前缀包含非法字符' };
				if (!valid_channel_token(am))
					return { error: '固件文件名匹配串包含非法字符' };
				let c = cursor();
				c.set(CONF_PKG, 'main', 'repo', repo);
				c.set(CONF_PKG, 'main', 'tag_prefix', prefix);
				c.set(CONF_PKG, 'main', 'asset_match', am);
				c.commit(CONF_PKG);
				unlink(CACHE_FILE);
				return { ok: true, repo: repo, tag_prefix: prefix, asset_match: am };
			}
		},

		save_keep: {
			args: { mode: '', items: [] },
			call: function(req) {
				if (!enabled())
					return { error: 'OTA 页面操作已关闭' };
				let mode = req.args.mode ?? 'custom';
				if (!valid_mode(mode))
					return { error: '非法保留模式' };
				let raw_items = req.args.items;
				let clean = [];
				if (type(raw_items) == 'array') {
					for (let i = 0; i < length(raw_items); i++) {
						if (!valid_item(raw_items[i]))
							return { error: '包含非法配置项名称' };
						push(clean, raw_items[i]);
					}
				}
				let c = cursor();
				c.set(CONF_PKG, 'main', 'keep_mode', mode);
				c.set(CONF_PKG, 'main', 'keep_config', mode == 'wipe' ? '0' : '1');
				c.set(CONF_PKG, 'main', 'keep_items_set', '1');
				c.delete(CONF_PKG, 'main', 'keep_item');
				if (length(clean) > 0)
					c.set(CONF_PKG, 'main', 'keep_item', clean);
				c.commit(CONF_PKG);
				invalidate_read_caches();
				return { ok: true, mode: mode, count: length(clean) };
			}
		},

		script_get: {
			call: function() {
				let c = cursor();
				let en = c.get(CONF_PKG, 'main', 'post_script_enable') == '1';
				let content = readfile(POST_SCRIPT) ?? '';
				let last_log = readfile(POST_LOG) ?? '';
				return { enabled: en, content: content, last_log: last_log };
			}
		},

		script_save: {
			args: { enabled: false, content: '' },
			call: function(req) {
				if (!enabled())
					return { error: 'OTA 页面操作已关闭' };
				let content = normalize_script(req.args.content ?? '');
				if (length(content) > MAX_SCRIPT_BYTES)
					return { ok: false, error: '脚本体积超过 32KB 上限' };
				let c = cursor();
				let en = req.args.enabled == true;
				if (length(trim(content)) == 0) {
					unlink(POST_SCRIPT);
					c.set(CONF_PKG, 'main', 'post_script_enable', '0');
					c.commit(CONF_PKG);
					return { ok: true, enabled: false, check: null };
				}
				if (!writefile(POST_SCRIPT, content))
					return { ok: false, error: '无法保存更新后脚本' };
				chmod(POST_SCRIPT, 448); /* 0700 */
				let chk = parse_json(run('script-check ' + POST_SCRIPT).output, null);
				if (en && chk && chk.syntax_ok != true) {
					c.set(CONF_PKG, 'main', 'post_script_enable', '0');
					c.commit(CONF_PKG);
					return { ok: false, error: '脚本存在语法错误，已保存草稿但未启用自动执行', enabled: false, check: chk };
				}
				c.set(CONF_PKG, 'main', 'post_script_enable', en ? '1' : '0');
				c.commit(CONF_PKG);
				return { ok: true, enabled: en, check: chk };
			}
		},

		script_check: {
			args: { content: '' },
			call: function(req) {
				if (!enabled())
					return { error: 'OTA 页面操作已关闭' };
				return run_with_temp_script('script-check', req.args.content ?? '');
			}
		},

		script_dryrun: {
			args: { content: '' },
			call: function(req) {
				if (!enabled())
					return { error: 'OTA 页面操作已关闭' };
				return run_with_temp_script('script-dryrun', req.args.content ?? '');
			}
		},

		hot_list: {
			call: function() {
				let sig = hotlist_cache_sig();
				let cached = read_json_cache(HOTLIST_CACHE_FILE, HOTLIST_CACHE_TTL, sig);
				if (cached && type(cached) == 'object')
					return cached;
				let r = run('hot-list');
				let parsed = parse_json(r.output, null);
				if (!parsed)
					return { ok: false, error: trim(r.output) || '无法读取 ZWRT 插件状态', plugins: [] };
				if (!(parsed.operation && parsed.operation.state == 'running'))
					write_json_cache(HOTLIST_CACHE_FILE, sig, parsed);
				return parsed;
			}
		},

		hot_check: {
			args: { id: '', channel: '' },
			call: function(req) {
				if (!enabled())
					return { ok: false, error: 'OTA 页面操作已关闭' };
				let id = req.args.id ?? '';
				let ch = req.args.channel ?? 'release';
				if (id != '' && !valid_hot_id(id))
					return { ok: false, error: '未知插件标识' };
				if (!valid_hot_channel(ch))
					return { ok: false, error: '非法渠道参数' };
				unlink(HOTLIST_CACHE_FILE);
				let args = 'hot-check' + (id ? ' --id ' + id : '') + (ch ? ' --channel ' + ch : '');
				let r = run(args);
				let parsed = parse_json(r.output, null);
				if (!parsed)
					return { ok: false, error: trim(r.output) || '插件检查无有效返回', plugins: [] };
				return parsed;
			}
		},

		hot_apply: {
			args: { id: '', ref: '', channel: '' },
			call: function(req) {
				if (!enabled())
					return { ok: false, error: 'OTA 页面操作已关闭' };
				let id = req.args.id ?? '';
				let ref = trim(req.args.ref ?? '');
				let ch = req.args.channel ?? 'release';
				if (!valid_hot_id(id))
					return { ok: false, error: '非法或不支持的插件标识' };
				if (ref != '' && !valid_tag(ref))
					return { ok: false, error: '目标版本标签格式无效' };
				if (!valid_hot_channel(ch))
					return { ok: false, error: '非法渠道参数' };
				invalidate_read_caches();
				let args = 'hot-apply --background ' + id + (ref ? ' --ref ' + ref : '') + (ch ? ' --channel ' + ch : '');
				let r = run(args);
				let parsed = parse_json(r.output, null);
				if (!parsed)
					return { ok: false, error: trim(r.output) || '插件热更新启动失败' };
				return parsed;
			}
		},

		hot_apply_all: {
			args: { ids: '', channel: '' },
			call: function(req) {
				if (!enabled())
					return { ok: false, error: 'OTA 页面操作已关闭' };
				let ids_raw = trim(req.args.ids ?? '');
				let ch = req.args.channel ?? 'release';
				if (!valid_hot_channel(ch))
					return { ok: false, error: '非法渠道参数' };
				let clean = [];
				if (ids_raw != '') {
					let parts = split(ids_raw, ',');
					for (let i = 0; i < length(parts); i++) {
						let tok = trim(parts[i]);
						if (tok == '') continue;
						if (!valid_hot_id(tok))
							return { ok: false, error: '包含非法插件标识' };
						push(clean, tok);
					}
				}
				invalidate_read_caches();
				let ids_arg = length(clean) > 0 ? (' --ids ' + join(',', clean)) : '';
				let args = 'hot-apply-all --background' + (ch ? ' --channel ' + ch : '') + ids_arg;
				let r = run(args);
				let parsed = parse_json(r.output, null);
				if (!parsed)
					return { ok: false, error: trim(r.output) || '批量热更新启动失败' };
				return parsed;
			}
		},

		hot_rollback: {
			args: { id: '' },
			call: function(req) {
				if (!enabled())
					return { ok: false, error: 'OTA 页面操作已关闭' };
				let id = req.args.id ?? '';
				if (!valid_hot_id(id))
					return { ok: false, error: '非法或不支持的插件标识' };
				invalidate_read_caches();
				let r = run('hot-rollback --background ' + id);
				let parsed = parse_json(r.output, null);
				if (!parsed)
					return { ok: false, error: trim(r.output) || '插件回滚启动失败' };
				return parsed;
			}
		},

		delete_image: {
			args: { tag: '' },
			call: function(req) {
				if (!enabled())
					return { ok: false, error: 'OTA 页面操作已关闭' };
				let tag = trim(req.args.tag ?? '');
				if (!valid_tag(tag))
					return { ok: false, error: '镜像标签格式无效' };
				let r = run('delete-image ' + tag);
				let parsed = parse_json(r.output, null);
				if (!parsed)
					return { ok: false, error: trim(r.output) || '删除本地镜像失败' };
				return parsed;
			}
		},

		mirror_test: {
			call: function() {
				if (!enabled())
					return { ok: false, error: 'OTA 页面操作已关闭', results: [] };
				let r = run('mirror-test');
				let parsed = parse_json(r.output, null);
				if (!parsed)
					return { ok: false, error: trim(r.output) || '镜像测速失败', results: [] };
				return parsed;
			}
		},

		snapshots_list: {
			call: function() {
				let r = run('snapshots-list');
				let parsed = parse_json(r.output, null);
				if (!parsed)
					return { ok: false, error: trim(r.output) || '无法读取配置快照列表', snapshots: [] };
				return parsed;
			}
		},

		snapshot_create: {
			call: function() {
				if (!enabled())
					return { ok: false, error: 'OTA 页面操作已关闭' };
				let r = run('snapshot-create');
				let parsed = parse_json(r.output, null);
				if (!parsed)
					return { ok: false, error: trim(r.output) || '创建核心配置快照失败' };
				return parsed;
			}
		},

		snapshot_restore: {
			args: { name: '' },
			call: function(req) {
				if (!enabled())
					return { ok: false, error: 'OTA 页面操作已关闭' };
				let name = trim(req.args.name ?? '');
				if (!valid_snapshot_name(name))
					return { ok: false, error: '快照文件名格式无效' };
				let r = run('snapshot-restore ' + name);
				let parsed = parse_json(r.output, null);
				if (!parsed)
					return { ok: false, error: trim(r.output) || '恢复配置快照失败' };
				invalidate_read_caches();
				return parsed;
			}
		},

		snapshot_delete: {
			args: { name: '' },
			call: function(req) {
				if (!enabled())
					return { ok: false, error: 'OTA 页面操作已关闭' };
				let name = trim(req.args.name ?? '');
				if (!valid_snapshot_name(name))
					return { ok: false, error: '快照文件名格式无效' };
				let r = run('snapshot-delete ' + name);
				let parsed = parse_json(r.output, null);
				if (!parsed)
					return { ok: false, error: trim(r.output) || '删除配置快照失败' };
				return parsed;
			}
		}
	}
};
