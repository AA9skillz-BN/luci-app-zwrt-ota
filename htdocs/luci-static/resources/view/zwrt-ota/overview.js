'use strict';
'require view';
'require poll';
'require rpc';
'require ui';

var callStatus = rpc.declare({ object: 'luci.zwrt_ota', method: 'status', expect: {} });
var callPlugins = rpc.declare({ object: 'luci.zwrt_ota', method: 'plugins', expect: {} });
var callPreflight = rpc.declare({ object: 'luci.zwrt_ota', method: 'preflight', params: [ 'tag', 'mode' ], expect: {} });
var callCheck = rpc.declare({ object: 'luci.zwrt_ota', method: 'check', expect: {} });
var callDownload = rpc.declare({ object: 'luci.zwrt_ota', method: 'download', params: [ 'tag' ], expect: {} });
var callUpgrade = rpc.declare({ object: 'luci.zwrt_ota', method: 'upgrade', params: [ 'keep', 'tag', 'mode' ], expect: {} });
var callUpgradeTag = rpc.declare({ object: 'luci.zwrt_ota', method: 'upgrade_tag', params: [ 'tag', 'keep', 'mode' ], expect: {} });
var callSettings = rpc.declare({ object: 'luci.zwrt_ota', method: 'set_settings', params: [ 'keep_config', 'use_mirror', 'auto_check' ], expect: {} });
var callSetSource = rpc.declare({ object: 'luci.zwrt_ota', method: 'set_source', params: [ 'repo', 'tag_prefix', 'asset_match' ], expect: {} });
var callSaveKeep = rpc.declare({ object: 'luci.zwrt_ota', method: 'save_keep', params: [ 'mode', 'items' ], expect: {} });
var callScriptGet = rpc.declare({ object: 'luci.zwrt_ota', method: 'script_get', expect: {} });
var callScriptSave = rpc.declare({ object: 'luci.zwrt_ota', method: 'script_save', params: [ 'enabled', 'content' ], expect: {} });
var callScriptCheck = rpc.declare({ object: 'luci.zwrt_ota', method: 'script_check', params: [ 'content' ], expect: {} });
var callScriptDryrun = rpc.declare({ object: 'luci.zwrt_ota', method: 'script_dryrun', params: [ 'content' ], expect: {} });
var callHotList = rpc.declare({ object: 'luci.zwrt_ota', method: 'hot_list', expect: {} });
var callHotCheck = rpc.declare({ object: 'luci.zwrt_ota', method: 'hot_check', params: [ 'id', 'channel' ], expect: {} });
var callHotApply = rpc.declare({ object: 'luci.zwrt_ota', method: 'hot_apply', params: [ 'id', 'ref', 'channel' ], expect: {} });
var callHotApplyAll = rpc.declare({ object: 'luci.zwrt_ota', method: 'hot_apply_all', params: [ 'ids', 'channel' ], expect: {} });
var callHotRollback = rpc.declare({ object: 'luci.zwrt_ota', method: 'hot_rollback', params: [ 'id' ], expect: {} });
var callDeleteImage = rpc.declare({ object: 'luci.zwrt_ota', method: 'delete_image', params: [ 'tag' ], expect: {} });
var callMirrorTest = rpc.declare({ object: 'luci.zwrt_ota', method: 'mirror_test', expect: {} });
var callSnapshotsList = rpc.declare({ object: 'luci.zwrt_ota', method: 'snapshots_list', expect: {} });
var callSnapshotCreate = rpc.declare({ object: 'luci.zwrt_ota', method: 'snapshot_create', expect: {} });
var callSnapshotRestore = rpc.declare({ object: 'luci.zwrt_ota', method: 'snapshot_restore', params: [ 'name' ], expect: {} });
var callSnapshotDelete = rpc.declare({ object: 'luci.zwrt_ota', method: 'snapshot_delete', params: [ 'name' ], expect: {} });

var SCRIPT_TEMPLATES = {
	openbox_tune: [
		'#!/bin/sh',
		'# 固件升级后首次开机自动应用代理与网络配套优化',
		'if [ -x /usr/sbin/ap3000m ]; then',
		'    /usr/sbin/ap3000m apply',
		'elif [ -x /etc/init.d/openbox ]; then',
		'    /etc/init.d/openbox restart',
		'fi'
	].join('\n'),
	net_check: [
		'#!/bin/sh',
		'# 固件升级后首次开机记录设备与网络巡检日志',
		'echo "=== ZWRT 升级后首次开机巡检 $(date) ==="',
		'[ -r /tmp/sysinfo/model ] && echo "机型: $(cat /tmp/sysinfo/model)"',
		'uname -a',
		'[ -x /usr/sbin/ap3000m-net-tune ] && /usr/sbin/ap3000m-net-tune apply',
		'[ -x /usr/sbin/ap3000m ] && /usr/sbin/ap3000m status',
		'exit 0'
	].join('\n')
};

function mb(bytes) {
	return (Number(bytes || 0) / 1048576).toFixed(2) + ' MB';
}

function kbHuman(kb) {
	var n = Number(kb || 0);
	if (n >= 1024)
		return (n / 1024).toFixed(1) + ' MB';
	return n + ' KB';
}

function shortTag(tag, prefix) {
	if (!tag)
		return '—';
	return (prefix && tag.indexOf(prefix) === 0) ? tag.substring(prefix.length) : tag;
}

function fmtTime(epoch) {
	if (!epoch)
		return '';
	var d = new Date(Number(epoch) * 1000);
	return isNaN(d.getTime()) ? '' : d.toLocaleString();
}

function fmtLastResult(raw, prefix) {
	if (!raw)
		return null;
	var parts = String(raw).trim().split(/\s+/);
	if (parts[0] === 'success' && parts.length >= 3) {
		var t = fmtTime(parts[parts.length - 1]);
		return {
			ok: true,
			text: '上次升级成功：' + shortTag(parts[1], prefix) + (t ? '（' + t + '）' : '')
		};
	}
	if (parts[0] === 'failed' && parts.length >= 2) {
		var ts = fmtTime(parts[parts.length - 1]);
		var detail = parts.slice(1, ts ? -1 : parts.length).join(' ');
		return {
			ok: false,
			text: '上次升级异常：' + detail + (ts ? '（' + ts + '）' : '')
		};
	}
	return { ok: true, text: '上次升级结果：' + raw };
}

function modeLabel(mode) {
	if (mode === 'full') return '保存整份系统配置';
	if (mode === 'wipe') return '清空全部配置';
	return '手动选择插件配置';
}

function copyText(text, triggerEl, doneLabel) {
	if (!text)
		return;
	var orig = triggerEl ? triggerEl.textContent : '';
	function flash() {
		if (!triggerEl)
			return;
		triggerEl.textContent = doneLabel || '已复制';
		setTimeout(function() { triggerEl.textContent = orig; }, 1600);
	}
	if (navigator.clipboard && navigator.clipboard.writeText) {
		navigator.clipboard.writeText(text).then(flash).catch(function() {});
		return;
	}
	try {
		var ta = document.createElement('textarea');
		ta.value = text;
		ta.style.position = 'fixed';
		ta.style.opacity = '0';
		document.body.appendChild(ta);
		ta.select();
		document.execCommand('copy');
		document.body.removeChild(ta);
		flash();
	} catch (e) {}
}

var OTA_ASSET_VER = '1.8.0';

function downloadLocalBackup() {
	var sid = (typeof rpc !== 'undefined' && typeof rpc.getSessionID === 'function') ? rpc.getSessionID() : '';
	var form = document.createElement('form');
	form.method = 'POST';
	form.action = '/cgi-bin/cgi-backup';
	form.style.display = 'none';
	if (sid) {
		var inp = document.createElement('input');
		inp.type = 'hidden';
		inp.name = 'sessionid';
		inp.value = sid;
		form.appendChild(inp);
	}
	document.body.appendChild(form);
	form.submit();
	setTimeout(function() {
		try { document.body.removeChild(form); } catch (e) {}
	}, 1500);
}

function renderMarkdownNodes(md) {
	function inlineNodes(str) {
		var out = [];
		var re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
		var last = 0;
		var m;
		while ((m = re.exec(str)) !== null) {
			if (m.index > last) out.push(str.slice(last, m.index));
			var tok = m[0];
			if (tok.indexOf('**') === 0)
				out.push(E('strong', {}, tok.slice(2, -2)));
			else
				out.push(E('code', { 'class': 'ota-notes-code' }, tok.slice(1, -1)));
			last = re.lastIndex;
		}
		if (last < str.length) out.push(str.slice(last));
		return out.length ? out : [str];
	}
	var lines = String(md || '').replace(/\r/g, '').split('\n');
	var out = [];
	var listEl = null;
	function flushList() {
		if (listEl) { out.push(listEl); listEl = null; }
	}
	lines.forEach(function(line) {
		var trimmed = line.trim();
		if (!trimmed) { flushList(); return; }
		var hm = trimmed.match(/^#{1,4}\s+(.+)$/);
		if (hm) { flushList(); out.push(E('h5', { 'class': 'ota-notes-h' }, inlineNodes(hm[1]))); return; }
		var bm = trimmed.match(/^(?:[-*]|\d+\.)\s+(.+)$/);
		if (bm) {
			if (!listEl) listEl = E('ul', { 'class': 'ota-notes-ul' }, []);
			listEl.appendChild(E('li', {}, inlineNodes(bm[1])));
			return;
		}
		flushList();
		out.push(E('p', { 'class': 'ota-notes-p' }, inlineNodes(trimmed)));
	});
	flushList();
	return out.length ? out : [E('p', { 'class': 'ota-notes-p' }, '暂无详细更新日志。')];
}

function openFirmwareNotesModal(info, repo, prefix) {
	if (!info || !info.latest) return;
	var metaNodes = [
		E('span', { 'class': 'ota-chip is-hot-new' }, shortTag(info.latest, prefix))
	];
	if (info.size) metaNodes.push(E('span', { 'class': 'ota-chip' }, mb(info.size)));
	if (info.published_at)
		metaNodes.push(E('span', { 'class': 'ota-notes-date' }, '发布于 ' + String(info.published_at).replace('T', ' ').replace('Z', ' UTC')));
	var footBtns = [];
	if (repo) {
		footBtns.push(E('a', {
			'class': 'ota-btn ota-btn-sm',
			'href': 'https://github.com/' + repo + '/releases/tag/' + encodeURIComponent(info.latest),
			'target': '_blank',
			'rel': 'noreferrer'
		}, '在 GitHub 查看'));
	}
	footBtns.push(E('button', {
		'type': 'button',
		'class': 'ota-btn ota-btn-sm ota-btn-primary',
		'click': function() { ui.hideModal(); }
	}, '关闭'));
	ui.showModal('固件更新日志 · ' + shortTag(info.latest, prefix), [
		E('div', { 'class': 'ota-notes-modal' }, [
			E('div', { 'class': 'ota-notes-meta' }, metaNodes),
			E('div', { 'class': 'ota-notes-body' }, renderMarkdownNodes(info.release_notes || '')),
			E('div', { 'class': 'right', 'style': 'display:flex;justify-content:flex-end;gap:8px;margin-top:14px' }, footBtns)
		])
	]);
}

function createRebootGuardian() {
	var active = false;
	var timer = null;
	var tickTimer = null;
	var startedAt = 0;
	var sawOffline = false;
	var targetTag = '';
	var prefix = 'ZWRT-';

	function stop() {
		active = false;
		if (timer) { clearInterval(timer); timer = null; }
		if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
	}

	function start(target, tagPrefix) {
		if (active) return;
		active = true;
		sawOffline = false;
		startedAt = Date.now();
		targetTag = target || '';
		prefix = tagPrefix || 'ZWRT-';

		var scene = E('div', { 'class': 'ota-flash-scene' });
		scene.innerHTML =
			'<svg class="ota-flash-svg" viewBox="0 0 220 124" aria-hidden="true">' +
			'<defs>' +
			'<linearGradient id="ota-chassis" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="currentColor" stop-opacity="0.22"/><stop offset="100%" stop-color="currentColor" stop-opacity="0.06"/></linearGradient>' +
			'<linearGradient id="ota-beam" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(--ota-accent, #2563eb)" stop-opacity="0"/><stop offset="55%" stop-color="var(--ota-accent, #2563eb)" stop-opacity="0.85"/><stop offset="100%" stop-color="var(--ota-accent, #2563eb)" stop-opacity="0.15"/></linearGradient>' +
			'</defs>' +
			'<rect class="ota-pkt ota-pkt-1" x="106" y="8" width="8" height="14" rx="4" fill="url(#ota-beam)"/>' +
			'<rect class="ota-pkt ota-pkt-2" x="96" y="4" width="6" height="11" rx="3" fill="url(#ota-beam)"/>' +
			'<rect class="ota-pkt ota-pkt-3" x="118" y="6" width="6" height="11" rx="3" fill="url(#ota-beam)"/>' +
			'<ellipse cx="110" cy="112" rx="74" ry="6" fill="currentColor" opacity="0.10"/>' +
			'<g stroke="currentColor" stroke-width="2.6" stroke-linecap="round" opacity="0.72">' +
			'<path d="M66 72 L52 34"/><path d="M154 72 L168 34"/>' +
			'</g>' +
			'<circle class="ota-ant-tip" cx="52" cy="32" r="3.5" fill="var(--ota-accent, #2563eb)"/>' +
			'<circle class="ota-ant-tip" cx="168" cy="32" r="3.5" fill="var(--ota-accent, #2563eb)"/>' +
			'<rect x="40" y="70" width="140" height="36" rx="10" fill="url(#ota-chassis)" stroke="currentColor" stroke-opacity="0.34" stroke-width="1.6"/>' +
			'<line x1="56" y1="88" x2="112" y2="88" stroke="currentColor" stroke-opacity="0.24" stroke-width="3" stroke-linecap="round"/>' +
			'<circle class="ota-led ota-led-1" cx="136" cy="88" r="3.2"/>' +
			'<circle class="ota-led ota-led-2" cx="149" cy="88" r="3.2"/>' +
			'<circle class="ota-led ota-led-3" cx="162" cy="88" r="3.2"/>' +
			'</svg>';

		var ring = E('div', { 'class': 'ota-reboot-ring' }, '⟳');
		var stepNames = ['写入闪存', '系统重启', '探测回连', '版本核验'];
		var stepEls = stepNames.map(function(lbl, idx) {
			return E('div', { 'class': 'ota-flash-step' + (idx === 0 ? ' is-active' : '') }, [
				E('span', { 'class': 'ota-flash-sdot' }, String(idx + 1)),
				E('span', { 'class': 'ota-flash-slbl' }, lbl)
			]);
		});
		var barFill = E('span', { 'class': 'ota-flash-fill', 'style': 'width:12%' });
		var phaseEl = E('div', { 'class': 'ota-reboot-phase' }, '1 / 4 · 正在写入固件闪存，请勿断电…');
		var subEl = E('div', { 'class': 'ota-reboot-sub' }, '预计耗时 60–120 秒，路由器重启后本页将自动探测上线并核验版本');
		var timerEl = E('div', { 'class': 'ota-reboot-timer' }, '已等待 0 秒 · 预计剩余约 90 秒');
		var btnReload = E('button', {
			'type': 'button',
			'class': 'ota-btn ota-btn-primary',
			'style': 'display:none',
			'click': function() { stop(); window.location.reload(); }
		}, '立即刷新进入新系统');
		var btnClose = E('button', {
			'type': 'button',
			'class': 'ota-btn',
			'click': function() { stop(); ui.hideModal(); }
		}, '后台等待');

		function setStep(activeIdx, pct) {
			for (var i = 0; i < stepEls.length; i++) {
				stepEls[i].classList.toggle('is-done', i < activeIdx);
				stepEls[i].classList.toggle('is-active', i === activeIdx);
			}
			if (pct != null)
				barFill.style.width = Math.max(8, Math.min(100, pct)) + '%';
		}

		ui.showModal('正在刷写固件并等待设备重启', [
			E('div', { 'class': 'ota-reboot-box ota-flash-stage' }, [
				scene,
				ring,
				E('div', { 'class': 'ota-flash-steps' }, stepEls),
				E('div', { 'class': 'ota-flash-bar' }, [ barFill ]),
				phaseEl,
				subEl,
				timerEl,
				E('div', { 'class': 'ota-reboot-actions' }, [ btnClose, btnReload ])
			])
		]);

		tickTimer = setInterval(function() {
			var sec = Math.floor((Date.now() - startedAt) / 1000);
			var estLeft = Math.max(0, 90 - sec);
			var estPct = sawOffline ? Math.min(92, 42 + Math.round((sec / 90) * 50)) : Math.min(38, 12 + Math.round((sec / 35) * 26));
			if (sawOffline && sec >= 35) {
				setStep(2, estPct);
				phaseEl.textContent = '3 / 4 · 网络与服务启动中，持续探测后台回连…';
			} else if (sawOffline) {
				setStep(1, estPct);
			} else {
				barFill.style.width = estPct + '%';
			}
			timerEl.textContent = '已等待 ' + sec + ' 秒' + (estLeft > 0 ? (' · 预计剩余约 ' + estLeft + ' 秒') : ' · 正在等待服务就绪');
		}, 1000);

		timer = setInterval(function() {
			callStatus().then(function(s) {
				if (!s) return;
				var opState = s.operation && s.operation.state;
				if (opState === 'flashing') {
					setStep(0, null);
					phaseEl.textContent = '1 / 4 · 正在写入固件闪存并准备重启…';
					return;
				}
				if (sawOffline || (targetTag && s.current === targetTag)) {
					stop();
					var matched = !targetTag || s.current === targetTag;
					setStep(4, 100);
					scene.classList.add(matched ? 'is-ok' : 'is-warn');
					ring.className = 'ota-reboot-ring ' + (matched ? 'is-ok' : 'is-warn');
					ring.textContent = matched ? '✓' : '!';
					phaseEl.textContent = matched
						? ('4 / 4 · 升级完成 · 当前已运行 ' + shortTag(s.current, prefix))
						: ('4 / 4 · 设备已重新上线 · 当前版本 ' + shortTag(s.current, prefix));
					subEl.textContent = matched
						? '路由器已恢复连通并核验为目标版本，点击下方按钮刷新进入新系统。'
						: '路由器已恢复连通，请刷新页面查看详细升级结果。';
					btnReload.style.display = '';
					btnClose.textContent = '关闭';
				}
			}).catch(function() {
				sawOffline = true;
				setStep(1, 45);
				phaseEl.textContent = '2 / 4 · 设备正在重启，等待网络恢复…';
				subEl.textContent = '路由器已断开连接进行重启，每 3 秒自动探测上线状态。';
			});
		}, 3000);
	}

	return { start: start, stop: stop, isActive: function() { return active; } };
}
var OTA_CACHE_KEY = 'zwrt.ota.snapshot.v1';
var OTA_CACHE_TTL_MS = 180000;

function readOtaCache() {
	if (typeof sessionStorage === 'undefined')
		return null;
	try {
		var raw = sessionStorage.getItem(OTA_CACHE_KEY);
		if (!raw) return null;
		var obj = JSON.parse(raw);
		if (!obj || !obj.ts || (Date.now() - obj.ts) > OTA_CACHE_TTL_MS || !obj.st)
			return null;
		return obj;
	} catch (e) {
		return null;
	}
}

function writeOtaCache(patch) {
	if (typeof sessionStorage === 'undefined' || !patch)
		return;
	try {
		var prev = readOtaCache() || {};
		var next = {
			ts: Date.now(),
			st: patch.st !== undefined ? patch.st : (prev.st || null),
			plugins: patch.plugins !== undefined ? patch.plugins : (prev.plugins || null),
			script: patch.script !== undefined ? patch.script : (prev.script || null),
			hot: patch.hot !== undefined ? patch.hot : (prev.hot || null)
		};
		if (next.st)
			sessionStorage.setItem(OTA_CACHE_KEY, JSON.stringify(next));
	} catch (e) {}
}

var HOT_PLUGIN_ICONS = {
	'zwrt-dash': '◫',
	'zwrt': '✦',
	'zwrt-ota': '⚡',
	'zwrt-fancontrol': '❖',
	'zwrt-turboacc': '≫',
	'zwrt-wizard': '✧',
	'zwrt-behav': '⏱',
	'zwrt-files': '▤',
	'zwrt-pbr': '⇶',
	'zwrt-ai': '◈'
};

function loadStylesheet() {
	var base = (typeof L !== 'undefined' && typeof L.resource === 'function')
		? L.resource('view/zwrt-ota/overview.css')
		: '/luci-static/resources/view/zwrt-ota/overview.css';
	var href = base + (base.indexOf('?') >= 0 ? '&' : '?') + 'zwrt_v=' + OTA_ASSET_VER;
	var existing = document.getElementById('zwrt-ota-styles');
	if (existing) {
		if (existing.getAttribute('data-ver') === OTA_ASSET_VER)
			return;
		existing.href = href;
		existing.setAttribute('data-ver', OTA_ASSET_VER);
		return;
	}
	var link = document.createElement('link');
	link.id = 'zwrt-ota-styles';
	link.rel = 'stylesheet';
	link.href = href;
	link.setAttribute('data-ver', OTA_ASSET_VER);
	document.head.appendChild(link);
}

function makeToggle(inputEl) {
	return E('label', { 'class': 'ota-switch' }, [
		inputEl,
		E('span', { 'class': 'ota-slider' })
	]);
}

function renderPreflightRows(container, pf) {
	container.innerHTML = '';
	if (!pf || pf.error) {
		container.appendChild(E('div', { 'class': 'ota-banner is-err' },
			'刷前检查失败：' + ((pf && pf.error) || '未收到有效响应')));
		return;
	}
	var checks = pf.checks || [];
	if (pf.blocked_count > 0) {
		container.appendChild(E('div', { 'class': 'ota-banner is-err', 'style': 'margin-bottom:8px' },
			'检测到 ' + pf.blocked_count + ' 项阻止条件，已禁止继续刷写。请根据下方红标项目修复后重试。'));
	}
	else if (pf.warn_count > 0) {
		container.appendChild(E('div', { 'class': 'ota-banner is-warn', 'style': 'margin-bottom:8px' },
			'无阻止项，但存在 ' + pf.warn_count + ' 条风险提示，请确认无误后再提交升级。'));
	}
	checks.forEach(function(item) {
		var st = item.status || 'pass';
		var badgeText = st === 'block' ? '阻止' : (st === 'warn' ? '提示' : '通过');
		container.appendChild(E('div', { 'class': 'ota-pf-row is-' + st }, [
			E('span', { 'class': 'ota-pf-badge is-' + st }, badgeText),
			E('div', { 'style': 'min-width:0;flex:1' }, [
				E('div', { 'style': 'font-weight:600' }, item.title || item.id),
				E('div', { 'style': 'color:var(--text-muted,rgba(127,127,127,.85));margin-top:2px' }, item.detail || '')
			])
		]));
	});
	var topList = Array.isArray(pf.backup_top) ? pf.backup_top : [];
	var bombList = Array.isArray(pf.backup_bombs) ? pf.backup_bombs : [];
	if (topList.length > 0 && (bombList.length > 0 || Number(pf.est_backup_kb || 0) >= 2048)) {
		var openByDef = bombList.length > 0 || Number(pf.est_backup_kb || 0) >= 20480;
		var listEl = E('div', { 'class': 'ota-pf-bloat-list' }, topList.map(function(row) {
			var isBomb = bombList.some(function(b) { return b.indexOf(row.path) === 0; });
			return E('div', { 'class': 'ota-pf-bloat-row' + (isBomb ? ' is-bomb' : '') }, [
				E('span', { 'class': 'ota-pf-bloat-path', 'title': row.path }, (isBomb ? '⚠ ' : '') + row.path),
				E('span', { 'class': 'ota-pf-bloat-size' }, kbHuman(row.kb))
			]);
		}));
		container.appendChild(E('details', {
			'class': 'ota-pf-bloat',
			'open': openByDef ? 'open' : null
		}, [
			E('summary', {}, '备份体积 Top ' + topList.length + ' 占用明细（总预估 ' + kbHuman(pf.est_backup_kb || 0) + '）'),
			listEl
		]));
	}
}

function openSimpleConfirmModal(title, message, warningText, confirmLabel, isDanger) {
	return new Promise(function(resolve) {
		function finish(ok) {
			ui.hideModal();
			resolve(ok);
		}
		ui.showModal(title, [
			E('p', { 'style': 'margin:0 0 10px;font-size:14px;line-height:1.6' }, message),
			E('div', {
				'style': 'padding:10px 12px;border-radius:10px;font-size:12.5px;margin-bottom:14px;border:1px solid ' +
					(isDanger ? 'color-mix(in srgb,var(--danger,#dc2626) 42%,transparent);background:color-mix(in srgb,var(--danger,#dc2626) 10%,transparent);color:var(--danger,#dc2626)'
						: 'color-mix(in srgb,#f59e0b 45%,transparent);background:color-mix(in srgb,#f59e0b 10%,transparent)')
			}, warningText),
			E('div', { 'class': 'right', 'style': 'display:flex;justify-content:flex-end;gap:8px' }, [
				E('button', {
					'class': 'cbi-button',
					'type': 'button',
					'click': function() { finish(false); }
				}, '取消'),
				E('button', {
					'class': isDanger ? 'cbi-button cbi-button-remove' : 'cbi-button cbi-button-apply',
					'type': 'button',
					'click': function() { finish(true); }
				}, confirmLabel || '确认')
			])
		]);
	});
}

function openPreflightUpgradeModal(title, subtitle, tag, mode, isDanger) {
	return new Promise(function(resolve) {
		function finish(ok) {
			ui.hideModal();
			resolve(ok);
		}
		var pfBox = E('div', { 'class': 'ota-pf-list', 'style': 'margin:10px 0 14px' }, [
			E('div', { 'class': 'ota-banner' }, '正在执行刷前安全检查（镜像校验 / 内存与空间 / 保留策略 / 更新后脚本）…')
		]);
		var btnGo = E('button', {
			'class': isDanger ? 'cbi-button cbi-button-remove' : 'cbi-button cbi-button-apply',
			'type': 'button',
			'disabled': 'disabled',
			'click': function() { finish(true); }
		}, '检查中…');

		ui.showModal(title, [
			E('p', { 'style': 'margin:0 0 8px;font-size:14px;line-height:1.6' }, subtitle),
			pfBox,
			E('div', { 'style': 'font-size:12px;color:var(--text-muted,rgba(127,127,127,.85));margin-bottom:14px' },
				'刷写期间设备将自动重启，请勿断电或拔电源。'),
			E('div', { 'class': 'right', 'style': 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap' }, [
				E('button', {
					'class': 'cbi-button',
					'type': 'button',
					'title': '先下载一份配置压缩包到本机电脑兜底',
					'click': function() { downloadLocalBackup(); }
				}, '导出离线备份 (.tar.gz)'),
				E('div', { 'style': 'display:flex;gap:8px' }, [
					E('button', {
						'class': 'cbi-button',
						'type': 'button',
						'click': function() { finish(false); }
					}, '取消'),
					btnGo
				])
			])
		]);

		callPreflight(tag || '', mode || '').then(function(pf) {
			renderPreflightRows(pfBox, pf);
			if (pf && pf.can_proceed === true) {
				btnGo.disabled = false;
				btnGo.textContent = isDanger ? '确认清空并升级' : '通过检查，确认刷写';
			}
			else {
				btnGo.disabled = true;
				btnGo.textContent = '存在阻止项，无法刷写';
			}
		}).catch(function(err) {
			pfBox.innerHTML = '';
			pfBox.appendChild(E('div', { 'class': 'ota-banner is-err' }, '刷前检查请求异常：' + err));
			btnGo.disabled = true;
			btnGo.textContent = '检查失败';
		});
	});
}

function buildHeroSection() {
	var orb = E('div', { 'class': 'ota-orb' }, '⟳');
	var title = E('h2', { 'class': 'ota-title' }, 'ZWRT 在线固件升级');
	var devicePill = E('span', { 'class': 'ota-pill', 'style': 'display:none' }, '');
	var storagePill = E('span', { 'class': 'ota-pill ota-storage-pill', 'style': 'display:none' }, '');
	var pill = E('span', { 'class': 'ota-pill' }, '等待检查');
	var sub = E('div', { 'class': 'ota-sub' }, '点击右侧按钮检查 GitHub 正式版固件');

	var btnCheck = E('button', { 'class': 'ota-btn ota-btn-primary', 'type': 'button' }, '检查更新');
	var btnDownload = E('button', { 'class': 'ota-btn ota-btn-primary', 'type': 'button', 'style': 'display:none' }, '下载并校验');
	var btnKeep = E('button', { 'class': 'ota-btn ota-btn-primary', 'type': 'button', 'style': 'display:none' }, '立即升级');
	var btnWipe = E('button', { 'class': 'ota-btn ota-btn-danger', 'type': 'button', 'style': 'display:none' }, '清空配置升级');
	var btnRunPreflight = E('button', { 'class': 'ota-btn', 'type': 'button' }, '刷前检查');

	var card = E('div', { 'class': 'ota-hero' }, [
		E('div', { 'class': 'ota-hero-left' }, [
			orb,
			E('div', { 'class': 'ota-hero-text' }, [
				E('div', { 'class': 'ota-title-row' }, [ title, devicePill, storagePill, pill ]),
				sub
			])
		]),
		E('div', { 'class': 'ota-actions' }, [
			btnDownload, btnKeep, btnWipe, btnRunPreflight, btnCheck
		])
	]);

	return {
		card: card,
		orb: orb,
		title: title,
		devicePill: devicePill,
		storagePill: storagePill,
		pill: pill,
		sub: sub,
		btnCheck: btnCheck,
		btnDownload: btnDownload,
		btnKeep: btnKeep,
		btnWipe: btnWipe,
		btnRunPreflight: btnRunPreflight
	};
}

function buildVersionSection() {
	var curShort = E('div', { 'class': 'ota-ver-main' }, '—');
	var curFull = E('div', { 'class': 'ota-ver-full' }, '');
	var lastBadge = E('div', { 'style': 'margin-top:4px' }, '');

	var newBadge = E('span', { 'class': 'ota-pill' }, '待检查');
	var newShort = E('div', { 'class': 'ota-ver-main' }, '尚未检查');
	var newFull = E('div', { 'class': 'ota-ver-full' }, '—');
	var newMeta = E('div', { 'class': 'ota-meta-row' }, '');

	var card = E('div', { 'class': 'ota-compare-wrap' }, [
		E('div', { 'class': 'ota-compare' }, [
			E('div', { 'class': 'ota-ver-card' }, [
				E('div', { 'class': 'ota-ver-head' }, [
					E('span', {}, '当前运行版本'),
					E('span', { 'class': 'ota-ver-tag' }, '本机')
				]),
				curShort,
				curFull,
				lastBadge
			]),
			E('div', { 'class': 'ota-arrow' }, '→'),
			E('div', { 'class': 'ota-ver-card' }, [
				E('div', { 'class': 'ota-ver-head' }, [
					E('span', {}, '最新正式版'),
					newBadge
				]),
				newShort,
				newFull,
				newMeta
			])
		])
	]);

	return {
		card: card,
		curShort: curShort,
		curFull: curFull,
		lastBadge: lastBadge,
		newBadge: newBadge,
		newShort: newShort,
		newFull: newFull,
		newMeta: newMeta
	};
}

function buildPipelineSection() {
	function makeStep(num, label) {
		var dot = E('span', { 'class': 'ota-step-dot' }, String(num));
		var el = E('div', { 'class': 'ota-step' }, [ dot, E('span', {}, label) ]);
		return { el: el, dot: dot, num: String(num) };
	}
	var steps = [
		makeStep(1, '检查版本'),
		makeStep(2, '下载镜像'),
		makeStep(3, 'SHA-256 校验'),
		makeStep(4, '刷前检并重启')
	];
	var progLabel = E('span', {}, '当前空闲');
	var progPct = E('span', { 'style': 'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-weight:600' }, '0%');
	var barFill = E('div', { 'class': 'ota-prog-fill' }, '');
	var opTailEl = E('div', { 'class': 'ota-op-tail', 'style': 'display:none;margin-top:8px;font-size:11.5px;color:var(--ota-muted,#94a3b8);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis' }, '');
	var inlinePfWrap = E('div', { 'class': 'ota-pf-list', 'style': 'margin-top:12px;display:none' }, '');

	function setStepState(idx, mode) {
		var s = steps[idx];
		s.el.className = 'ota-step' + (mode ? ' is-' + mode : '');
		s.dot.textContent = mode === 'done' ? '✓' : (mode === 'err' ? '!' : s.num);
	}

	var card = E('div', { 'class': 'ota-card ota-pipeline-card', 'style': 'display:none' }, [
		E('div', { 'class': 'ota-steps' }, steps.map(function(s) { return s.el; })),
		E('div', { 'class': 'ota-prog-head' }, [ progLabel, progPct ]),
		E('div', { 'class': 'ota-prog-track' }, [ barFill ]),
		opTailEl,
		inlinePfWrap
	]);

	return {
		card: card,
		setStepState: setStepState,
		progLabel: progLabel,
		progPct: progPct,
		barFill: barFill,
		opTailEl: opTailEl,
		inlinePfWrap: inlinePfWrap
	};
}

function buildCustomBackupSection(state, callbacks) {
	var keepModePill = E('span', { 'class': 'ota-pill is-update' }, modeLabel(state.keepMode));
	var tabBtnManual = E('button', { 'type': 'button', 'class': 'ota-seg-btn is-active' }, '手动选择');
	var tabBtnAdvanced = E('button', { 'type': 'button', 'class': 'ota-seg-btn' }, '高阶处理');

	var manualSummary = E('span', {}, '正在统计已安装插件…');
	var manualSaveNote = E('span', { 'class': 'ota-pill' }, '自动保存');
	var btnSafeAll = E('button', {
		'type': 'button', 'class': 'ota-btn ota-btn-primary ota-btn-sm',
		'title': '保留基础网络/SSH、所有已安装 ZWRT 插件与代理配置，防止升级丢 SSH',
		'click': function() {
			state.plugins.forEach(function(p) {
				if (p.installed) p.selected = true;
			});
			state.keepMode = 'custom';
			persistKeepSelection();
		}
	}, '🛡️ 安全全保留');
	var btnSafeCore = E('button', {
		'type': 'button', 'class': 'ota-btn ota-btn-sm',
		'title': '仅保留基础网络/SSH 与 ZWRT 核心插件，跳过大体积代理与扩展包',
		'click': function() {
			var coreIds = { network_wifi: 1, zwrt_theme: 1, zwrt_dash: 1, fm350: 1, turboacc: 1, fancontrol: 1 };
			state.plugins.forEach(function(p) {
				if (p.installed) p.selected = !!coreIds[p.id];
			});
			state.keepMode = 'custom';
			persistKeepSelection();
		}
	}, '基础网络+核心');
	var btnToggleAllInstalled = E('button', {
		'type': 'button', 'class': 'ota-btn ota-btn-sm',
		'click': function() {
			var installed = state.plugins.filter(function(p) { return p.installed; });
			var allSelected = installed.length > 0 && installed.every(function(p) { return !!p.selected; });
			installed.forEach(function(p) { p.selected = !allSelected; });
			state.keepMode = 'custom';
			persistKeepSelection();
		}
	}, '全选已装');
	var btnInvertInstalled = E('button', {
		'type': 'button', 'class': 'ota-btn ota-btn-sm',
		'click': function() {
			state.plugins.forEach(function(p) { if (p.installed) p.selected = !p.selected; });
			state.keepMode = 'custom';
			persistKeepSelection();
		}
	}, '反选');
	var pluginGrid = E('div', { 'class': 'ota-plugin-grid' }, '');
	var uninstalledDetails = E('details', { 'style': 'margin-top:10px;display:none' }, [
		E('summary', { 'style': 'cursor:pointer;font-size:12px;color:var(--text-muted,rgba(127,127,127,.85))' }, '查看未安装的可选插件'),
		E('div', { 'class': 'ota-plugin-grid', 'style': 'margin-top:8px' }, '')
	]);
	var fullModeNotice = E('div', { 'class': 'ota-banner is-warn', 'style': 'margin-bottom:10px;display:none' },
		'当前处于「保存整份系统配置」模式。如需改为按下方勾选项精准保留，请点击任意勾选项或切回手动选择。');

	var manualPane = E('div', {}, [
		fullModeNotice,
		E('div', { 'class': 'ota-toolbar' }, [
			manualSummary,
			E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;align-items:center' }, [
				manualSaveNote,
				btnSafeAll,
				btnSafeCore,
				btnToggleAllInstalled,
				btnInvertInstalled,
				E('button', {
					'type': 'button', 'class': 'ota-btn ota-btn-sm',
					'click': function() {
						state.plugins.forEach(function(p) {
							if (p.installed) p.selected = (p.id !== 'network_wifi');
						});
						state.keepMode = 'custom';
						persistKeepSelection();
					}
				}, '仅留插件(重置系统/SSH)'),
				E('button', {
					'type': 'button', 'class': 'ota-btn ota-btn-sm',
					'click': function() {
						manualSaveNote.textContent = '扫描中…';
						callPlugins().then(function(r) {
							state.plugins = (r && r.plugins) || [];
							renderPluginGrid();
							manualSaveNote.textContent = '已刷新';
						}).catch(function() { manualSaveNote.textContent = '刷新失败'; });
					}
				}, '重新扫描')
			])
		]),
		pluginGrid,
		uninstalledDetails
	]);

	var scriptData = state.script;
	var chkPostEnable = E('input', { 'type': 'checkbox', 'checked': scriptData.enabled ? 'checked' : null });
	var scriptArea = E('textarea', {
		'class': 'ota-textarea',
		'spellcheck': 'false',
		'placeholder': '#!/bin/sh\n# 在这里编写固件更新后首次开机自动执行的初始化脚本，例如：\n# /etc/init.d/openbox restart'
	}, scriptData.content || '');
	var scriptOut = E('div', { 'class': 'ota-console', 'style': 'display:none' }, '');
	var scriptStatusPill = E('span', { 'class': 'ota-pill' }, scriptData.enabled ? '已启用' : '未启用');

	var btnTplOpenbox = E('button', { 'type': 'button', 'class': 'ota-btn ota-btn-sm' }, '模板：代理联动');
	var btnTplNet = E('button', { 'type': 'button', 'class': 'ota-btn ota-btn-sm' }, '模板：开机巡检');
	var btnScriptCheck = E('button', { 'type': 'button', 'class': 'ota-btn ota-btn-sm' }, '语法检查');
	var btnScriptDry = E('button', { 'type': 'button', 'class': 'ota-btn ota-btn-sm' }, '模拟运行');
	var btnScriptSave = E('button', { 'type': 'button', 'class': 'ota-btn ota-btn-primary ota-btn-sm' }, '保存脚本');

	var postLogBox = E('details', { 'style': scriptData.last_log ? 'margin-top:4px' : 'display:none' }, [
		E('summary', { 'style': 'cursor:pointer;font-size:12px;color:var(--text-muted,rgba(127,127,127,.85))' }, '查看上次更新后脚本执行日志'),
		E('div', { 'class': 'ota-console', 'style': 'margin-top:8px' }, scriptData.last_log || '')
	]);

	var fullSysStatePill = E('span', { 'class': 'ota-pill' }, state.keepMode === 'full' ? '已启用整份备份' : '当前为手动选择');
	var btnToggleFullSys = E('button', { 'type': 'button', 'class': 'ota-btn ota-btn-warn ota-btn-sm' },
		state.keepMode === 'full' ? '切回手动选择插件' : '切换为保存整份系统配置');

	var advancedPane = E('div', { 'class': 'ota-adv-grid', 'style': 'display:none' }, [
		E('div', { 'class': 'ota-adv-box' }, [
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px' }, [
				E('div', {}, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px' }, [
						E('span', { 'style': 'font-size:14px;font-weight:700' }, '更新后自动执行脚本（首次开机一次性运行）'),
						scriptStatusPill
					]),
					E('div', { 'class': 'ota-pref-desc' }, '保存在 /etc/zwrt-ota-post.sh，升级成功重启后由 S99zwrt-ota-boot 自动执行一次并记录日志（上限 32KB）')
				]),
				makeToggle(chkPostEnable)
			]),
			E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px;align-items:center' }, [
				E('span', { 'style': 'font-size:12px;color:var(--text-muted,rgba(127,127,127,.85))' }, '快捷模板：'),
				btnTplOpenbox, btnTplNet
			]),
			scriptArea,
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px' }, [
				E('span', { 'style': 'font-size:12px;color:var(--text-muted,rgba(127,127,127,.85))' },
					'模拟运行会在隔离沙箱中拦截 uci/rm/reboot/sysupgrade/服务重启 等变更操作，不改动真实系统'),
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:6px' }, [
					btnScriptCheck, btnScriptDry, btnScriptSave
				])
			]),
			scriptOut,
			postLogBox
		]),
		E('div', { 'class': 'ota-adv-box' }, [
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px' }, [
				E('div', { 'style': 'min-width:0;flex:1' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px' }, [
						E('span', { 'style': 'font-size:14px;font-weight:700' }, '保存整份系统配置（原生全量 sysupgrade）'),
						fullSysStatePill
					]),
					E('div', { 'class': 'ota-pref-desc' }, '完整保留 /etc/ 下全部修改文件与 /etc/sysupgrade.conf 清单。适合同分支小版本平移；跨大版本升级建议优先使用「手动选择」，切换需二次确认。')
				]),
				btnToggleFullSys
			])
		])
	]);

	function switchCfgTab(tab) {
		tabBtnManual.className = 'ota-seg-btn' + (tab === 'manual' ? ' is-active' : '');
		tabBtnAdvanced.className = 'ota-seg-btn' + (tab === 'advanced' ? ' is-active' : '');
		manualPane.style.display = tab === 'manual' ? '' : 'none';
		advancedPane.style.display = tab === 'advanced' ? '' : 'none';
	}
	tabBtnManual.addEventListener('click', function() { switchCfgTab('manual'); });
	tabBtnAdvanced.addEventListener('click', function() { switchCfgTab('advanced'); });

	function selectedIds() {
		return state.plugins.filter(function(p) { return p.selected; }).map(function(p) { return p.id; });
	}

	function updateModeIndicators() {
		var mode = state.keepMode;
		keepModePill.textContent = modeLabel(mode);
		keepModePill.className = 'ota-pill ' + (mode === 'full' ? 'is-warn' : (mode === 'wipe' ? 'is-err' : 'is-update'));
		fullModeNotice.style.display = mode === 'full' ? '' : 'none';
		fullSysStatePill.textContent = mode === 'full' ? '已启用整份备份' : '当前为' + modeLabel(mode);
		fullSysStatePill.className = 'ota-pill ' + (mode === 'full' ? 'is-warn' : '');
		btnToggleFullSys.textContent = mode === 'full' ? '切回手动选择插件' : '切换为保存整份系统配置';
		callbacks.onModeUpdated(mode);
	}

	function persistKeepSelection() {
		manualSaveNote.textContent = '保存中…';
		updateModeIndicators();
		renderPluginGrid();
		callSaveKeep(state.keepMode, selectedIds()).then(function(r) {
			if (r && r.ok) {
				manualSaveNote.textContent = '已保存';
				callbacks.onKeepSaved(state.keepMode);
			}
			else {
				manualSaveNote.textContent = (r && r.error) || '保存失败';
			}
		}).catch(function() {
			manualSaveNote.textContent = '保存失败';
		});
	}

	function makePluginCard(item) {
		var cb = E('input', { 'type': 'checkbox', 'checked': item.selected ? 'checked' : null });
		var paths = item.paths || [];
		var card = E('label', {
			'class': 'ota-plugin-item' + (item.selected ? ' is-checked' : ''),
			'title': paths.length ? ('保留路径：\n' + paths.join('\n')) : ''
		}, [
			cb,
			E('div', { 'class': 'ota-plugin-body' }, [
				E('div', { 'class': 'ota-plugin-top' }, [
					E('span', { 'class': 'ota-plugin-name' }, item.name || item.id),
					E('span', { 'class': 'ota-plugin-meta' + (item.installed ? ' is-ok' : '') },
						item.installed ? (kbHuman(item.size_kb) + (paths.length ? ' · ' + paths.length + ' 项路径' : '')) : '未安装')
				]),
				E('div', { 'class': 'ota-plugin-desc' }, item.desc || '')
			])
		]);
		cb.addEventListener('change', function() {
			item.selected = cb.checked;
			state.keepMode = 'custom';
			persistKeepSelection();
		});
		return card;
	}

	function renderPluginGrid() {
		pluginGrid.innerHTML = '';
		var uninstGrid = uninstalledDetails.lastChild;
		uninstGrid.innerHTML = '';
		var installedCount = 0;
		var selectedCount = 0;
		var totalKb = 0;
		var uninstCount = 0;

		state.plugins.forEach(function(item) {
			if (item.installed) {
				installedCount++;
				if (item.selected) {
					selectedCount++;
					totalKb += Number(item.size_kb || 0);
				}
				pluginGrid.appendChild(makePluginCard(item));
			}
			else {
				uninstCount++;
				uninstGrid.appendChild(makePluginCard(item));
			}
		});

		if (installedCount === 0) {
			pluginGrid.appendChild(E('div', { 'class': 'ota-img-empty', 'style': 'grid-column:1/-1' },
				'未检测到已安装插件配置，可点击「重新扫描」重试'));
		}
		uninstalledDetails.style.display = uninstCount > 0 ? '' : 'none';
		var allInstalledSelected = installedCount > 0 && selectedCount === installedCount;
		btnToggleAllInstalled.textContent = allInstalledSelected ? '取消全选' : '全选已装';
		manualSummary.textContent = '已勾选 ' + selectedCount + ' / ' + installedCount + ' 个已安装模块 · 预计保留约 ' + kbHuman(totalKb);
	}

	function showScriptConsole(text, mode) {
		scriptOut.style.display = '';
		scriptOut.className = 'ota-console' + (mode ? ' is-' + mode : '');
		scriptOut.textContent = text;
	}

	btnTplOpenbox.addEventListener('click', function() { scriptArea.value = SCRIPT_TEMPLATES.openbox_tune; });
	btnTplNet.addEventListener('click', function() { scriptArea.value = SCRIPT_TEMPLATES.net_check; });

	btnScriptCheck.addEventListener('click', function() {
		showScriptConsole('正在运行 sh -n 语法与安全扫描…', '');
		callScriptCheck(scriptArea.value).then(function(r) {
			if (!r || r.error) {
				showScriptConsole('检查失败：' + ((r && r.error) || '无响应'), 'err');
				return;
			}
			var lines = [];
			if (r.syntax_ok)
				lines.push('✓ 语法检查通过（' + r.lines + ' 行 / ' + r.bytes + ' 字节）');
			else
				lines.push('✕ 语法错误：\n' + (r.syntax_error || '未知语法问题'));
			(r.warnings || []).forEach(function(w) { lines.push('⚠ ' + w); });
			showScriptConsole(lines.join('\n'), r.syntax_ok ? 'ok' : 'err');
		}).catch(function(e) { showScriptConsole('检查异常：' + e, 'err'); });
	});

	btnScriptDry.addEventListener('click', function() {
		showScriptConsole('正在隔离沙箱中模拟运行（最长 10 秒）…', '');
		callScriptDryrun(scriptArea.value).then(function(r) {
			if (!r || r.error) {
				showScriptConsole('模拟运行失败：' + ((r && r.error) || '无响应'), 'err');
				return;
			}
			var out = [];
			out.push((r.ok ? '✓ 模拟运行完成' : '✕ 模拟运行返回异常') +
				'（退出码 ' + r.exit_code + (r.timed_out ? ' · 已超时中止' : '') + '）');
			var ints = r.intercepted || [];
			if (ints.length > 0) {
				out.push('\n--- 已安全拦截的变更命令 (' + ints.length + ' 条) ---');
				ints.forEach(function(line) { out.push(line); });
			}
			if (r.stdout)
				out.push('\n--- 标准输出 ---\n' + r.stdout.trim());
			if (r.stderr)
				out.push('\n--- 错误输出 ---\n' + r.stderr.trim());
			showScriptConsole(out.join('\n'), r.ok ? 'ok' : 'err');
		}).catch(function(e) { showScriptConsole('模拟运行异常：' + e, 'err'); });
	});

	function doSaveScript() {
		showScriptConsole('正在校验并保存脚本…', '');
		callScriptSave(chkPostEnable.checked, scriptArea.value).then(function(r) {
			if (!r) {
				showScriptConsole('保存失败：无响应', 'err');
				return;
			}
			chkPostEnable.checked = !!r.enabled;
			scriptStatusPill.textContent = r.enabled ? '已启用' : '未启用';
			scriptStatusPill.className = 'ota-pill ' + (r.enabled ? 'is-ok' : '');
			if (r.ok) {
				var msg = r.enabled ? '✓ 已保存并启用更新后自动执行脚本' : '✓ 已保存脚本草稿（当前未启用自动执行）';
				if (r.check && r.check.warnings && r.check.warnings.length)
					msg += '\n⚠ ' + r.check.warnings.join('\n⚠ ');
				showScriptConsole(msg, 'ok');
			}
			else {
				var errMsg = '✕ ' + (r.error || '保存失败');
				if (r.check && r.check.syntax_error)
					errMsg += '\n' + r.check.syntax_error;
				showScriptConsole(errMsg, 'err');
			}
		}).catch(function(e) { showScriptConsole('保存异常：' + e, 'err'); });
	}
	btnScriptSave.addEventListener('click', doSaveScript);
	chkPostEnable.addEventListener('change', doSaveScript);

	btnToggleFullSys.addEventListener('click', function() {
		if (state.keepMode === 'full') {
			state.keepMode = 'custom';
			persistKeepSelection();
			return;
		}
		openSimpleConfirmModal(
			'二次确认：保存整份系统配置',
			'确定要切换为「保存整份系统配置（原生全量 sysupgrade）」模式吗？',
			'该模式将在升级时保留 /etc/ 下全部修改文件及 /etc/sysupgrade.conf 中的所有目录（包括可能跨大版本不兼容的旧系统配置与大体积目录）。如仅需保留部分插件，推荐继续使用「手动选择」。',
			'确认切换为整份系统配置',
			false
		).then(function(ok) {
			if (ok) {
				state.keepMode = 'full';
				persistKeepSelection();
			}
		});
	});

	var card = E('div', { 'class': 'ota-card' }, [
		E('div', { 'class': 'ota-sec-head' }, [
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:8px' }, [
				E('h3', { 'class': 'ota-sec-title' }, '自定义保存配置'),
				keepModePill
			]),
			E('div', { 'class': 'ota-seg' }, [ tabBtnManual, tabBtnAdvanced ])
		]),
		manualPane,
		advancedPane
	]);

	return {
		card: card,
		chkPostEnable: chkPostEnable,
		updateModeIndicators: updateModeIndicators,
		renderPluginGrid: renderPluginGrid
	};
}

function buildBottomSection(st) {
	var imgCountPill = E('span', { 'class': 'ota-pill' }, '0 个本地镜像');
	var imgListWrap = E('div', { 'class': 'ota-img-list' }, '');
	var chkKeep = E('input', { 'type': 'checkbox', 'checked': st.keep_config !== false ? 'checked' : null });
	var chkMirror = E('input', { 'type': 'checkbox', 'checked': st.use_mirror !== false ? 'checked' : null });
	var chkAuto = E('input', { 'type': 'checkbox', 'checked': st.auto_check !== false ? 'checked' : null });

	var sourceSummaryPill = E('span', { 'class': 'ota-pill' }, st.repo || '默认渠道');
	var inpRepo = E('input', {
		'type': 'text', 'class': 'ota-input',
		'value': st.repo || '',
		'placeholder': '例如 AA9skillz-BN/OpenWRT-CI（留空用机型默认）'
	});
	var inpPrefix = E('input', {
		'type': 'text', 'class': 'ota-input',
		'value': st.tag_prefix || '',
		'placeholder': '例如 AP3000M-immortalwrt-master-（留空自动识别）'
	});
	var inpAsset = E('input', {
		'type': 'text', 'class': 'ota-input',
		'value': st.asset_match || '',
		'placeholder': '可选：多机型共享 Release 时的文件名关键字（如 airpi_ap3000m）'
	});
	var sourceNote = E('span', { 'style': 'font-size:12px;color:var(--text-muted,rgba(127,127,127,.85))' }, '留空即自动沿用固件 /etc/zwrt-ota.env');
	var btnSaveSource = E('button', { 'class': 'ota-btn ota-btn-primary ota-btn-sm', 'type': 'button' }, '保存渠道');
	var btnResetSource = E('button', { 'class': 'ota-btn ota-btn-sm', 'type': 'button' }, '恢复机型默认');

	var sourceDetails = E('details', { 'class': 'ota-source-details' }, [
		E('summary', {}, [
			E('span', {}, '固件源与多机型渠道配置（高级）'),
			sourceSummaryPill
		]),
		E('div', { 'class': 'ota-source-grid' }, [
			E('label', { 'class': 'ota-field-label' }, [
				E('span', {}, 'GitHub 固件仓库 (owner/repo)'),
				inpRepo
			]),
			E('label', { 'class': 'ota-field-label' }, [
				E('span', {}, 'Release 标签前缀'),
				inpPrefix
			]),
			E('label', { 'class': 'ota-field-label' }, [
				E('span', {}, '固件文件名匹配串（多机型 Release 过滤）'),
				inpAsset
			]),
			E('div', { 'class': 'ota-source-actions' }, [
				sourceNote,
				E('div', { 'style': 'display:flex;gap:6px;flex-wrap:wrap' }, [
					btnResetSource, btnSaveSource
				])
			])
		])
	]);

	var cliCopyBtn = E('button', { 'class': 'ota-btn ota-btn-sm', 'type': 'button' }, '复制命令');
	cliCopyBtn.addEventListener('click', function() {
		copyText('zwrt-ota preflight', cliCopyBtn, '已复制');
	});

	var btnExportBackup = E('button', {
		'class': 'ota-btn ota-btn-sm',
		'type': 'button',
		'title': '生成并下载当前系统完整配置压缩包到本机'
	}, '导出离线备份');
	btnExportBackup.addEventListener('click', function() { downloadLocalBackup(); });

	var btnMirrorTest = E('button', { 'class': 'ota-btn ota-btn-sm', 'type': 'button' }, '测速优选');
	var mirrorResultWrap = E('div', { 'class': 'ota-mirror-res', 'style': 'display:none' }, '');

	var grid = E('div', { 'class': 'ota-bottom' }, [
		E('div', { 'class': 'ota-card' }, [
			E('div', { 'class': 'ota-sec-head' }, [
				E('h3', { 'class': 'ota-sec-title' }, '本地镜像与回滚'),
				E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap' }, [
					imgCountPill,
					btnExportBackup
				])
			]),
			imgListWrap
		]),
		E('div', { 'class': 'ota-card' }, [
			E('div', { 'class': 'ota-sec-head' }, [
				E('h3', { 'class': 'ota-sec-title' }, '升级偏好'),
				E('span', { 'class': 'ota-pill' }, '自动保存')
			]),
			E('div', { 'class': 'ota-pref-row' }, [
				E('div', {}, [
					E('div', { 'class': 'ota-pref-title' }, '默认保留配置'),
					E('div', { 'class': 'ota-pref-desc' }, '开启后按上方「自定义保存配置」策略保留；关闭则默认清空配置')
				]),
				makeToggle(chkKeep)
			]),
			E('div', { 'class': 'ota-pref-row' }, [
				E('div', {}, [
					E('div', { 'class': 'ota-pref-title' }, '国内镜像加速下载'),
					E('div', { 'class': 'ota-pref-desc' }, '镜像仅加速大文件下载；版本号与 SHA-256 始终来自 api.github.com')
				]),
				E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-shrink:0' }, [
					btnMirrorTest,
					makeToggle(chkMirror)
				])
			]),
			mirrorResultWrap,
			E('div', { 'class': 'ota-pref-row' }, [
				E('div', {}, [
					E('div', { 'class': 'ota-pref-title' }, '每日静默自动检查'),
					E('div', { 'class': 'ota-pref-desc' }, '每日 04:15 同步刷新固件与热更新组件缓存，仪表盘与 OTA 页秒显更新徽章')
				]),
				makeToggle(chkAuto)
			]),
			sourceDetails,
			E('div', { 'class': 'ota-cli-bar' }, [
				E('span', { 'class': 'ota-cli-code' }, 'CLI：zwrt-ota check / preflight / upgrade'),
				cliCopyBtn
			])
		])
	]);

	return {
		grid: grid,
		imgCountPill: imgCountPill,
		imgListWrap: imgListWrap,
		chkKeep: chkKeep,
		chkMirror: chkMirror,
		chkAuto: chkAuto,
		btnMirrorTest: btnMirrorTest,
		mirrorResultWrap: mirrorResultWrap,
		sourceSummaryPill: sourceSummaryPill,
		inpRepo: inpRepo,
		inpPrefix: inpPrefix,
		inpAsset: inpAsset,
		sourceNote: sourceNote,
		btnSaveSource: btnSaveSource,
		btnResetSource: btnResetSource
	};
}

function buildSnapshotsSection(onMsg) {
	var countPill = E('span', { 'class': 'ota-pill' }, '核心快照');
	var btnCreate = E('button', { 'class': 'ota-btn ota-btn-primary ota-btn-sm', 'type': 'button' }, '立即创建快照');
	var btnRefresh = E('button', { 'class': 'ota-btn ota-btn-sm', 'type': 'button' }, '刷新');
	var listWrap = E('div', { 'class': 'ota-snap-list' }, [
		E('div', { 'class': 'ota-img-empty' }, '切换到本页后自动加载本地核心配置快照…')
	]);
	var loadedOnce = false;

	function fmtSnapSize(bytes) {
		var b = Number(bytes || 0);
		if (b >= 1048576) return (b / 1048576).toFixed(2) + ' MB';
		return Math.max(1, Math.round(b / 1024)) + ' KB';
	}

	function loadList() {
		loadedOnce = true;
		btnRefresh.disabled = true;
		return callSnapshotsList().then(function(res) {
			btnRefresh.disabled = false;
			var list = (res && Array.isArray(res.snapshots)) ? res.snapshots : [];
			countPill.textContent = list.length + ' 份快照' + (res && res.total_kb ? (' · ' + kbHuman(res.total_kb)) : '');
			listWrap.innerHTML = '';
			if (list.length === 0) {
				listWrap.appendChild(E('div', { 'class': 'ota-img-empty' },
					'暂无本地核心配置快照（刷机前会自动保存，也可点击右上角随时手动留档）'));
				return;
			}
			list.forEach(function(item) {
				var btnRestore = E('button', { 'class': 'ota-btn ota-btn-sm', 'type': 'button' }, '恢复此快照');
				var btnDel = E('button', { 'class': 'ota-btn ota-btn-sm ota-btn-danger', 'type': 'button' }, '删除');
				btnRestore.addEventListener('click', function() {
					openSimpleConfirmModal(
						'确认恢复配置快照？',
						'即将使用快照 ' + item.name + ' 覆盖当前 /etc/config 与 SSH 核心配置。',
						'恢复后建议在系统管理中重启或重载相关网络服务使全部配置生效。',
						'确认恢复',
						true
					).then(function(ok) {
						if (!ok) return;
						btnRestore.disabled = true;
						callSnapshotRestore(item.name).then(function(r) {
							btnRestore.disabled = false;
							if (!r || !r.ok) {
								onMsg('恢复快照失败：' + ((r && r.error) || '未知错误'), true);
								return;
							}
							onMsg('已恢复快照 ' + item.name + '（共还原 ' + (r.files || 0) + ' 个文件），建议按需重启生效', false);
						}).catch(function(e) {
							btnRestore.disabled = false;
							onMsg('恢复快照异常：' + e, true);
						});
					});
				});
				btnDel.addEventListener('click', function() {
					openSimpleConfirmModal(
						'删除配置快照',
						'确认删除本地快照 ' + item.name + '？',
						'删除仅清理历史留档，不会影响当前运行中的路由器配置。',
						'确认删除',
						true
					).then(function(ok) {
						if (!ok) return;
						btnDel.disabled = true;
						callSnapshotDelete(item.name).then(function(r) {
							if (!r || !r.ok) {
								btnDel.disabled = false;
								onMsg('删除快照失败：' + ((r && r.error) || '未知错误'), true);
								return;
							}
							onMsg('已删除配置快照 ' + item.name, false);
							loadList();
						}).catch(function(e) {
							btnDel.disabled = false;
							onMsg('删除快照异常：' + e, true);
						});
					});
				});
				listWrap.appendChild(E('div', { 'class': 'ota-snap-row' }, [
					E('div', { 'style': 'min-width:0;flex:1' }, [
						E('div', { 'class': 'ota-img-name', 'title': item.name }, item.name),
						E('div', { 'class': 'ota-snap-meta' }, fmtSnapSize(item.size_bytes) + (item.mtime ? (' · ' + fmtTime(item.mtime)) : ''))
					]),
					E('div', { 'style': 'display:flex;gap:6px;flex-shrink:0' }, [ btnRestore, btnDel ])
				]));
			});
		}).catch(function(e) {
			btnRefresh.disabled = false;
			listWrap.innerHTML = '';
			listWrap.appendChild(E('div', { 'class': 'ota-img-empty' }, '加载快照列表失败：' + e));
		});
	}

	btnRefresh.addEventListener('click', loadList);
	btnCreate.addEventListener('click', function() {
		btnCreate.disabled = true;
		btnCreate.textContent = '创建中…';
		callSnapshotCreate().then(function(r) {
			btnCreate.disabled = false;
			btnCreate.textContent = '立即创建快照';
			if (!r || !r.ok) {
				onMsg('创建快照失败：' + ((r && r.error) || '未知错误'), true);
				return;
			}
			onMsg('已创建核心配置快照 ' + r.name + '（' + fmtSnapSize(r.size_bytes) + '）', false);
			loadList();
		}).catch(function(e) {
			btnCreate.disabled = false;
			btnCreate.textContent = '立即创建快照';
			onMsg('创建快照异常：' + e, true);
		});
	});

	var card = E('div', { 'class': 'ota-card' }, [
		E('div', { 'class': 'ota-sec-head' }, [
			E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:8px' }, [
				E('h3', { 'class': 'ota-sec-title' }, '核心配置快照抽屉'),
				countPill
			]),
			E('div', { 'style': 'display:flex;gap:6px;flex-wrap:wrap' }, [ btnRefresh, btnCreate ])
		]),
		E('div', { 'class': 'ota-pref-desc', 'style': 'margin:-4px 0 10px' },
			'仅留存 /etc/config、Dropbear 与系统账号等轻量核心配置（通常 <100 KB，最多保留 5 份），永不递归嵌套打包'),
		listWrap
	]);

	return {
		card: card,
		ensureLoaded: function() { if (!loadedOnce) loadList(); },
		reload: loadList
	};
}

function updatePipelineView(pipeline, st, latest, flags, speedText) {
	var pct = 0;
	if (st.downloading) {
		pct = st.download_size > 0 ? Math.floor(st.download_bytes * 100 / st.download_size) : 0;
		pct = Math.max(0, Math.min(100, pct));
		pipeline.barFill.style.width = pct + '%';
		pipeline.progPct.textContent = pct + '%';
		pipeline.progLabel.textContent = '下载镜像中（' + mb(st.download_bytes) + ' / ' + mb(st.download_size) +
			(speedText ? (' · ' + speedText) : '') + '）';
		pipeline.setStepState(0, 'done');
		pipeline.setStepState(1, 'active');
		pipeline.setStepState(2, '');
		pipeline.setStepState(3, '');
	}
	else if (flags.flashing) {
		pipeline.barFill.style.width = '100%';
		pipeline.progPct.textContent = '100%';
		pipeline.progLabel.textContent = (st.operation && st.operation.detail) || '镜像校验通过，正在提交刷写并准备重启…';
		pipeline.setStepState(0, 'done');
		pipeline.setStepState(1, 'done');
		pipeline.setStepState(2, 'done');
		pipeline.setStepState(3, 'active');
	}
	else if (flags.opState === 'running') {
		var opDetail = String((st.operation && st.operation.detail) || '').trim();
		var isPacking = /备份|配置包|打包/.test(opDetail);
		pipeline.barFill.style.width = isPacking ? '85%' : '65%';
		pipeline.progPct.textContent = isPacking ? '打包中' : '校验中';
		pipeline.progLabel.textContent = opDetail || '后台任务运行中（下载 / SHA-256 校验）…';
		pipeline.setStepState(0, 'done');
		pipeline.setStepState(1, 'done');
		pipeline.setStepState(2, isPacking ? 'done' : 'active');
		pipeline.setStepState(3, isPacking ? 'active' : '');
	}
	else if (flags.ready) {
		pipeline.barFill.style.width = '100%';
		pipeline.progPct.textContent = '就绪';
		pipeline.progLabel.textContent = '本地镜像已通过 SHA-256 校验，点击「立即升级」将自动运行刷前检查';
		pipeline.setStepState(0, 'done');
		pipeline.setStepState(1, 'done');
		pipeline.setStepState(2, 'done');
		pipeline.setStepState(3, '');
	}
	else if (latest && latest.latest) {
		pipeline.barFill.style.width = latest.update ? '25%' : '100%';
		pipeline.progPct.textContent = latest.update ? '待下载' : '最新';
		pipeline.progLabel.textContent = latest.update ? '发现新版本，等待下载' : '当前已是最新正式版';
		pipeline.setStepState(0, 'done');
		pipeline.setStepState(1, '');
		pipeline.setStepState(2, '');
		pipeline.setStepState(3, '');
	}
	else {
		pipeline.barFill.style.width = '0%';
		pipeline.progPct.textContent = '空闲';
		pipeline.progLabel.textContent = '当前空闲';
		pipeline.setStepState(0, '');
		pipeline.setStepState(1, '');
		pipeline.setStepState(2, '');
		pipeline.setStepState(3, '');
	}

	if (flags.customMsgErr)
		pipeline.setStepState(st.downloading ? 1 : (flags.ready ? 3 : 2), 'err');

	if (pipeline.opTailEl) {
		var tailTxt = (flags.opState === 'running' || flags.flashing) ? String(st.op_log_tail || '').trim() : '';
		if (tailTxt) {
			pipeline.opTailEl.textContent = '▸ ' + tailTxt;
			pipeline.opTailEl.title = tailTxt;
			pipeline.opTailEl.style.display = 'block';
		} else {
			pipeline.opTailEl.style.display = 'none';
		}
	}

	var showPipe = !!(flags.running || flags.ready || flags.customMsgErr ||
		(latest && latest.update) ||
		(pipeline.inlinePfWrap && pipeline.inlinePfWrap.style.display !== 'none'));
	pipeline.card.style.display = showPipe ? '' : 'none';
	return pct;
}

function updateHeroBanner(hero, st, latest, flags, pct, prefix) {
	if (st.device_model) {
		hero.devicePill.textContent = st.device_model;
		hero.devicePill.style.display = '';
	}
	else {
		hero.devicePill.style.display = 'none';
	}

	if (flags.disabled) {
		hero.orb.className = 'ota-orb is-err';
		hero.orb.textContent = '!';
		hero.title.textContent = 'OTA 页面操作已关闭';
		hero.pill.className = 'ota-pill is-warn';
		hero.pill.textContent = '已禁用';
	}
	else if (flags.running) {
		hero.orb.className = 'ota-orb is-busy';
		hero.orb.textContent = '↓';
		hero.title.textContent = flags.flashing ? '正在提交固件刷写' : (st.downloading ? '正在下载固件 ' + pct + '%' : '后台任务执行中');
		hero.pill.className = 'ota-pill is-update';
		hero.pill.textContent = flags.flashing ? '请勿断电' : '处理中';
	}
	else if (flags.ready) {
		hero.orb.className = 'ota-orb is-ok';
		hero.orb.textContent = '✓';
		hero.title.textContent = '新固件已就绪，可立即升级';
		hero.pill.className = 'ota-pill is-ok';
		hero.pill.textContent = shortTag(flags.target, prefix);
	}
	else if (latest && latest.update) {
		hero.orb.className = 'ota-orb is-update';
		hero.orb.textContent = '↑';
		hero.title.textContent = '发现新的 ZWRT 固件';
		hero.pill.className = 'ota-pill is-update';
		hero.pill.textContent = shortTag(latest.latest, prefix);
	}
	else if (latest && latest.latest) {
		hero.orb.className = 'ota-orb is-ok';
		hero.orb.textContent = '✓';
		hero.title.textContent = '当前固件已是最新版本';
		hero.pill.className = 'ota-pill is-ok';
		hero.pill.textContent = '最新';
	}
	else {
		hero.orb.className = 'ota-orb';
		hero.orb.textContent = '⟳';
		hero.title.textContent = 'ZWRT 在线固件升级';
		hero.pill.className = 'ota-pill';
		hero.pill.textContent = '尚未检查';
	}

	hero.btnCheck.disabled = flags.disabled || flags.running;
	hero.btnCheck.textContent = (latest && latest.latest) ? '重新检查' : '检查更新';
	hero.btnCheck.className = (latest && (latest.update || flags.ready)) ? 'ota-btn' : 'ota-btn ota-btn-primary';

	hero.btnDownload.style.display = (!flags.disabled && latest && latest.latest && !flags.ready) ? '' : 'none';
	hero.btnDownload.disabled = flags.disabled || flags.running || !latest;

	hero.btnKeep.style.display = (!flags.disabled && flags.ready) ? '' : 'none';
	hero.btnKeep.disabled = flags.disabled || flags.running || !flags.ready;

	hero.btnWipe.style.display = (!flags.disabled && flags.ready) ? '' : 'none';
	hero.btnWipe.disabled = flags.disabled || flags.running || !flags.ready;

	hero.btnRunPreflight.disabled = flags.disabled || flags.running;
}

function buildHotUpdateSection(initialHot, onCountChange) {
	var data = (initialHot && Array.isArray(initialHot.plugins))
		? initialHot
		: { ok: true, checked_at: 0, channel: 'release', updates_count: 0, plugins: [], operation: null };
	var channel = data.channel === 'main' ? 'main' : 'release';
	var busyId = '';
	var opRunning = !!(data.operation && data.operation.state === 'running');
	var lastOpAt = (data.operation && data.operation.updated_at) || 0;
	var pollTimer = null;
	var checking = false;
	var pageDisabled = false;

	var summaryPill = E('span', { 'class': 'ota-pill' }, '免刷机 · 免重启');
	var filterMode = 'all';
	var btnFilterAll = E('button', { 'type': 'button', 'class': 'ota-seg-btn is-active' }, '全部');
	var btnFilterUpd = E('button', { 'type': 'button', 'class': 'ota-seg-btn' }, '可更新');
	var btnRel = E('button', { 'type': 'button', 'class': 'ota-seg-btn' }, '正式版 Release');
	var btnMain = E('button', { 'type': 'button', 'class': 'ota-seg-btn' }, '开发主干 main');
	var btnCheck = E('button', { 'type': 'button', 'class': 'ota-btn ota-btn-sm' }, '检查插件更新');
	var btnApplyAll = E('button', { 'type': 'button', 'class': 'ota-btn ota-btn-primary ota-btn-sm', 'style': 'display:none' }, '一键热更新全部');
	var banner = E('div', { 'class': 'ota-banner', 'style': 'display:none;margin-bottom:12px' }, '');
	var grid = E('div', { 'class': 'ota-hot-grid' }, '');
	var footNote = E('div', { 'class': 'ota-hot-foot' },
		'热更新在后台异步执行，仅覆盖纯脚本插件文件并自动跳过现有 /etc/config/* 用户配置；每次更新前自动备份旧版并校验语法，支持一键回滚。');

	function setBanner(text, kind, showReload) {
		banner.innerHTML = '';
		if (!text) {
			banner.style.display = 'none';
			return;
		}
		banner.style.display = 'flex';
		banner.className = 'ota-banner ota-hot-banner' + (kind === 'err' ? ' is-err' : (kind === 'warn' ? ' is-warn' : ' is-ok'));
		banner.appendChild(E('span', { 'style': 'flex:1;min-width:0' }, text));
		if (showReload) {
			var relBtn = E('button', {
				'type': 'button',
				'class': 'ota-btn ota-btn-sm ota-btn-primary',
				'click': function() { window.location.reload(); }
			}, '立即刷新页面');
			banner.appendChild(relBtn);
		}
	}

	function syncChannelButtons() {
		btnRel.classList.toggle('is-active', channel === 'release');
		btnMain.classList.toggle('is-active', channel === 'main');
	}

	function stopHotPoll() {
		if (pollTimer) {
			clearInterval(pollTimer);
			pollTimer = null;
		}
	}

	function applyOperationSnapshot(op) {
		if (!op || !op.state) return;
		if (op.state === 'running') {
			opRunning = true;
			busyId = op.current_id || 'batch';
			setBanner(op.message || '后台热更新任务执行中…', 'warn', false);
			return;
		}
		if (op.updated_at && op.updated_at <= lastOpAt && !opRunning)
			return;
		lastOpAt = op.updated_at || Date.now();
		opRunning = false;
		busyId = '';
		stopHotPoll();
		if (op.state === 'completed') {
			setBanner('✓ ' + (op.message || '插件热更新完成'), 'ok', !!op.need_reload);
		} else if (op.state === 'failed') {
			setBanner(op.message || '后台热更新任务失败', 'err', !!op.need_reload);
		}
	}

	function startHotPoll() {
		stopHotPoll();
		var errStreak = 0;
		pollTimer = setInterval(function() {
			callHotList().then(function(fresh) {
				errStreak = 0;
				if (!fresh || !Array.isArray(fresh.plugins)) return;
				data = fresh;
				applyOperationSnapshot(fresh.operation);
				render();
			}).catch(function() {
				// Tolerate brief rpcd reload gap without falsely reporting failure
				errStreak++;
				if (errStreak >= 12) {
					opRunning = false;
					busyId = '';
					stopHotPoll();
					setBanner('与路由器通信短暂中断（可能正在重载 rpcd），请刷新页面确认最新状态。', 'warn', true);
					render();
				}
			});
		}, 1500);
	}

	function applyOne(plugin) {
		var targetRef = plugin.remote_ref || (channel === 'main' ? 'main' : '');
		var verHint = plugin.remote_version || (channel === 'main' ? 'main 最新提交' : '最新正式版');
		openSimpleConfirmModal(
			(plugin.installed ? '确认热更新：' : '确认热安装：') + plugin.name,
			'将在路由器后台从 ' + plugin.repo + ' 拉取 ' + verHint + '，执行 JSON/Shell 语法预检并自动创建旧版回滚备份后覆盖安装，全程不触碰 /etc/config/* 用户配置，无需重启路由器。',
			'完成后会自动清理 LuCI 缓存并安全重载 rpcd；若更新的是主题或 OTA 页面本身，刷新浏览器即可看到新版界面。',
			plugin.installed ? '开始热更新' : '开始热安装',
			false
		).then(function(ok) {
			if (!ok) return;
			opRunning = true;
			busyId = plugin.id;
			setBanner('正在启动后台热更新：' + plugin.name + '（' + verHint + '）…', 'warn', false);
			render();
			callHotApply(plugin.id, targetRef, channel).then(function(res) {
				if (!res || !res.ok) {
					opRunning = false;
					busyId = '';
					setBanner((plugin.name || plugin.id) + ' 热更新启动失败：' + ((res && res.error) || '未收到有效响应'), 'err', false);
					render();
					return;
				}
				if (res.started) {
					setBanner('正在下载、校验并热更新 ' + plugin.name + '…', 'warn', false);
					startHotPoll();
				} else {
					opRunning = false;
					busyId = '';
					setBanner('✓ ' + (res.message || (plugin.name + ' 热更新完成')), 'ok', plugin.id === 'zwrt' || plugin.id === 'zwrt-ota');
					callHotList().then(function(fresh) { if (fresh && Array.isArray(fresh.plugins)) data = fresh; render(); });
				}
			}).catch(function(err) {
				opRunning = false;
				busyId = '';
				setBanner((plugin.name || plugin.id) + ' 热更新异常：' + err, 'err', false);
				render();
			});
		});
	}

	function rollbackOne(plugin) {
		openSimpleConfirmModal(
			'确认回滚：' + plugin.name,
			'即将把 ' + plugin.name + ' 恢复至热更新前的版本' + (plugin.backup_version ? '（' + plugin.backup_version + '）' : '') + '，并自动清理本次新增文件与缓存。',
			'回滚过程不修改用户配置文件，无需重启路由器。',
			'确认回滚',
			true
		).then(function(ok) {
			if (!ok) return;
			opRunning = true;
			busyId = plugin.id;
			setBanner('正在后台回滚 ' + plugin.name + '…', 'warn', false);
			render();
			callHotRollback(plugin.id).then(function(res) {
				if (!res || !res.ok) {
					opRunning = false;
					busyId = '';
					setBanner(plugin.name + ' 回滚失败：' + ((res && res.error) || '未收到有效响应'), 'err', false);
					render();
					return;
				}
				if (res.started) {
					startHotPoll();
				} else {
					opRunning = false;
					busyId = '';
					setBanner('✓ ' + (res.message || (plugin.name + ' 已回滚')), 'ok', plugin.id === 'zwrt' || plugin.id === 'zwrt-ota');
					callHotList().then(function(fresh) { if (fresh && Array.isArray(fresh.plugins)) data = fresh; render(); });
				}
			}).catch(function(err) {
				opRunning = false;
				busyId = '';
				setBanner(plugin.name + ' 回滚异常：' + err, 'err', false);
				render();
			});
		});
	}

	function renderInlineMd(text) {
		var nodes = [];
		var re = /(`[^`]+`|\*\*[^*]+\*\*)/g;
		var last = 0, m;
		while ((m = re.exec(text)) !== null) {
			if (m.index > last)
				nodes.push(text.slice(last, m.index));
			var tok = m[0];
			if (tok.charAt(0) === '`')
				nodes.push(E('code', { 'class': 'ota-notes-code' }, tok.slice(1, -1)));
			else
				nodes.push(E('strong', {}, tok.slice(2, -2)));
			last = re.lastIndex;
		}
		if (last < text.length)
			nodes.push(text.slice(last));
		return nodes;
	}

	function renderReleaseMarkdown(raw) {
		var lines = String(raw || '').replace(/\r\n?/g, '\n').split('\n');
		var out = [];
		var listEl = null;
		function flushList() {
			if (listEl) {
				out.push(listEl);
				listEl = null;
			}
		}
		lines.forEach(function(line) {
			var trimmed = line.trim();
			if (!trimmed) {
				flushList();
				return;
			}
			var hm = trimmed.match(/^#{1,4}\s+(.+)$/);
			if (hm) {
				flushList();
				out.push(E('h5', { 'class': 'ota-notes-h' }, renderInlineMd(hm[1])));
				return;
			}
			var bm = trimmed.match(/^(?:[-*]|\d+\.)\s+(.+)$/);
			if (bm) {
				if (!listEl)
					listEl = E('ul', { 'class': 'ota-notes-ul' }, []);
				listEl.appendChild(E('li', {}, renderInlineMd(bm[1])));
				return;
			}
			flushList();
			out.push(E('p', { 'class': 'ota-notes-p' }, renderInlineMd(trimmed)));
		});
		flushList();
		return out.length ? out : [E('p', { 'class': 'ota-notes-p' }, '暂无详细更新日志。')];
	}

	function openReleaseNotesModal(plugin) {
		var rawNotes = plugin.notes_full || plugin.notes || '';
		var metaNodes = [];
		if (plugin.installed && plugin.local_version)
			metaNodes.push(E('span', { 'class': 'ota-chip' }, '当前 ' + plugin.local_version));
		if (plugin.remote_version)
			metaNodes.push(E('span', { 'class': 'ota-chip is-hot-new' }, '远端 ' + plugin.remote_version));
		if (plugin.published_at)
			metaNodes.push(E('span', { 'class': 'ota-notes-date' }, '发布于 ' + String(plugin.published_at).replace('T', ' ').replace('Z', ' UTC')));

		var footBtns = [];
		if (plugin.html_url && /^https:\/\/github\.com\//.test(plugin.html_url)) {
			footBtns.push(E('a', {
				'class': 'ota-btn ota-btn-sm',
				'href': plugin.html_url,
				'target': '_blank',
				'rel': 'noreferrer'
			}, '在 GitHub 查看'));
		}
		footBtns.push(E('button', {
			'type': 'button',
			'class': 'ota-btn ota-btn-sm',
			'click': function() { ui.hideModal(); }
		}, '关闭'));
		if (plugin.has_update && !pageDisabled && !(checking || opRunning || !!busyId)) {
			footBtns.push(E('button', {
				'type': 'button',
				'class': 'ota-btn ota-btn-sm ota-btn-primary',
				'click': function() {
					ui.hideModal();
					applyOne(plugin);
				}
			}, '立即热更新'));
		}

		ui.showModal((plugin.name || plugin.id) + ' · 更新日志', [
			E('div', { 'class': 'ota-notes-modal' }, [
				E('div', { 'class': 'ota-notes-meta' }, metaNodes),
				E('div', { 'class': 'ota-notes-body' }, renderReleaseMarkdown(rawNotes)),
				E('div', { 'class': 'right', 'style': 'display:flex;justify-content:flex-end;gap:8px;margin-top:14px' }, footBtns)
			])
		]);
	}

	function render() {
		syncChannelButtons();
		var list = (data && Array.isArray(data.plugins)) ? data.plugins : [];
		var updatable = list.filter(function(p) { return p.installed && p.has_update; });
		var anyBusy = checking || opRunning || !!busyId;

		btnCheck.disabled = pageDisabled || anyBusy;
		btnCheck.textContent = checking ? '检查中…' : '检查插件更新';
		btnRel.disabled = pageDisabled || anyBusy;
		btnMain.disabled = pageDisabled || anyBusy;

		if (updatable.length > 0) {
			summaryPill.className = 'ota-pill is-update';
			summaryPill.textContent = updatable.length + ' 个插件可热更新';
			btnApplyAll.style.display = '';
			btnApplyAll.disabled = pageDisabled || anyBusy;
			btnApplyAll.textContent = '一键热更新全部 (' + updatable.length + ')';
		} else if (data.checked_at > 0) {
			summaryPill.className = 'ota-pill is-ok';
			summaryPill.textContent = '已检查 · 全部最新';
			btnApplyAll.style.display = 'none';
		} else {
			summaryPill.className = 'ota-pill';
			summaryPill.textContent = '免刷机 · 免重启';
			btnApplyAll.style.display = 'none';
		}

		if (typeof onCountChange === 'function')
			onCountChange(updatable.length, data.checked_at > 0);

		grid.innerHTML = '';
		var shownList = (filterMode === 'updatable')
			? list.filter(function(p) { return p.installed && p.has_update; })
			: list;
		if (shownList.length === 0 && filterMode === 'updatable') {
			grid.appendChild(E('div', { 'class': 'ota-img-empty' }, '当前没有待更新的插件（可切换至「全部」查看全部 5 个组件）'));
		}
		shownList.forEach(function(p) {
			var isThisBusy = busyId === p.id;
			var stPill;
			if (!p.installed) {
				stPill = E('span', { 'class': 'ota-pill' }, '未安装');
			} else if (p.error) {
				stPill = E('span', { 'class': 'ota-pill is-warn', 'title': p.error }, '检查失败');
			} else if (p.has_update) {
				stPill = E('span', { 'class': 'ota-pill is-update' }, '可热更新');
			} else if (p.remote_version) {
				stPill = E('span', { 'class': 'ota-pill is-ok' }, '已是最新');
			} else {
				stPill = E('span', { 'class': 'ota-pill' }, '待检查');
			}

			var verNodes = [];
			if (p.installed) {
				verNodes.push(E('div', { 'class': 'ota-hot-vercol' }, [
					E('span', { 'class': 'ota-hot-verlbl' }, '当前版本'),
					E('div', { 'class': 'ota-hot-verval' }, [
						E('span', { 'class': 'ota-chip' }, p.local_version || '未知'),
						E('span', { 'class': 'ota-hot-src ' + (p.local_source === 'hot' ? 'is-hot' : '') },
							p.local_source === 'hot' ? '已热更' : '固件内置')
					])
				]));
			}
			if (p.remote_version) {
				if (p.installed)
					verNodes.push(E('span', { 'class': 'ota-hot-arrow' }, '→'));
				verNodes.push(E('div', { 'class': 'ota-hot-vercol' }, [
					E('span', { 'class': 'ota-hot-verlbl' }, channel === 'main' ? '远端主干' : '最新正式版'),
					E('div', { 'class': 'ota-hot-verval' }, [
						E('span', { 'class': 'ota-chip' + (p.has_update ? ' is-hot-new' : '') }, p.remote_version)
					])
				]));
			}

			var actBtns = [];
			if (p.notes_full || p.notes) {
				var btnNotes = E('button', {
					'type': 'button',
					'class': 'ota-btn ota-btn-sm',
					'title': '查看该版本的完整更新日志'
				}, '日志');
				btnNotes.addEventListener('click', function() { openReleaseNotesModal(p); });
				actBtns.push(btnNotes);
			}
			var btnGo = E('button', {
				'type': 'button',
				'class': 'ota-btn ota-btn-sm' + (p.has_update ? ' ota-btn-primary' : ''),
				'disabled': (pageDisabled || anyBusy) ? 'disabled' : null
			}, isThisBusy ? '处理中…' : (p.installed ? (p.has_update ? '立即热更新' : '同步覆盖') : '热安装'));
			btnGo.addEventListener('click', function() { applyOne(p); });
			actBtns.push(btnGo);

			if (p.has_backup) {
				var btnRb = E('button', {
					'type': 'button',
					'class': 'ota-btn ota-btn-sm ota-btn-warn',
					'title': p.backup_version ? ('回滚至 ' + p.backup_version) : '回滚至热更新前版本',
					'disabled': (pageDisabled || anyBusy) ? 'disabled' : null
				}, '回滚');
				btnRb.addEventListener('click', function() { rollbackOne(p); });
				actBtns.push(btnRb);
			}

			var glyph = HOT_PLUGIN_ICONS[p.id] || '◈';
			var bodyChildren = [
				E('div', { 'class': 'ota-hot-desc' }, p.desc || '')
			];
			if (verNodes.length > 0)
				bodyChildren.push(E('div', { 'class': 'ota-hot-verbox' }, verNodes));
			if (p.notes) {
				var notesEl = E('div', { 'class': 'ota-hot-notes is-clickable', 'title': '点击查看完整更新日志' }, p.notes);
				notesEl.addEventListener('click', function() { openReleaseNotesModal(p); });
				bodyChildren.push(notesEl);
			}

			var cardItem = E('div', {
				'class': 'ota-hot-item' + (p.has_update ? ' is-update' : '') + (!p.installed ? ' is-uninstalled' : '')
			}, [
				E('div', { 'class': 'ota-hot-head' }, [
					E('div', { 'class': 'ota-hot-ident' }, [
						E('span', { 'class': 'ota-hot-icon' + (p.has_update ? ' is-update' : (p.installed ? ' is-ok' : '')) }, glyph),
						E('div', { 'style': 'min-width:0' }, [
							E('div', { 'class': 'ota-hot-name' }, p.name),
							E('div', { 'class': 'ota-hot-pkg' }, p.pkg)
						])
					]),
					stPill
				]),
				E('div', { 'class': 'ota-hot-body' }, bodyChildren),
				E('div', { 'class': 'ota-hot-actions' }, [
					E('span', { 'class': 'ota-hot-time', 'title': p.repo }, p.updated_at ? ('热更于 ' + fmtTime(p.updated_at)) : p.repo),
					E('div', { 'class': 'ota-hot-btns' }, actBtns)
				])
			]);
			grid.appendChild(cardItem);
		});
	}

	function runCheck() {
		checking = true;
		setBanner('正在通过 api.github.com 检查 5 个 ZWRT 插件最新' + (channel === 'main' ? ' main 分支提交' : '正式版 Release') + '…', 'warn', false);
		render();
		callHotCheck('', channel).then(function(res) {
			checking = false;
			if (!res || !res.ok || !Array.isArray(res.plugins)) {
				setBanner('插件检查失败：' + ((res && res.error) || '未收到有效响应'), 'err', false);
				render();
				return;
			}
			data = res;
			var cnt = Number(res.updates_count || 0);
			setBanner(cnt > 0
				? ('检查完成：发现 ' + cnt + ' 个 ZWRT 插件可免重启热更新。')
				: '检查完成：所有已安装的 ZWRT 插件均已是最新版本。', 'ok', false);
			render();
		}).catch(function(err) {
			checking = false;
			setBanner('插件检查异常：' + err, 'err', false);
			render();
		});
	}

	btnFilterAll.addEventListener('click', function() {
		filterMode = 'all';
		btnFilterAll.classList.add('is-active');
		btnFilterUpd.classList.remove('is-active');
		render();
	});
	btnFilterUpd.addEventListener('click', function() {
		filterMode = 'updatable';
		btnFilterUpd.classList.add('is-active');
		btnFilterAll.classList.remove('is-active');
		render();
	});
	btnRel.addEventListener('click', function() {
		if (channel === 'release') return;
		channel = 'release';
		runCheck();
	});
	btnMain.addEventListener('click', function() {
		if (channel === 'main') return;
		channel = 'main';
		runCheck();
	});
	btnCheck.addEventListener('click', runCheck);

	btnApplyAll.addEventListener('click', function() {
		var targets = (data.plugins || []).filter(function(p) { return p.installed && p.has_update; });
		if (!targets.length) return;
		openSimpleConfirmModal(
			'确认一键热更新 ' + targets.length + ' 个插件',
			'将在路由器后台依次热更新：' + targets.map(function(p) { return p.name + ' (' + p.remote_version + ')'; }).join('、') + '。',
			'每个插件都会单独执行语法预检与旧版备份，全部完成后统一重载一次 rpcd，不阻塞浏览器且无需重启路由器。',
			'全部热更新',
			false
		).then(function(ok) {
			if (!ok) return;
			opRunning = true;
			busyId = 'batch';
			setBanner('正在启动批量热更新（共 ' + targets.length + ' 个插件）…', 'warn', false);
			render();
			var idsCsv = targets.map(function(p) { return p.id; }).join(',');
			callHotApplyAll(idsCsv, channel).then(function(res) {
				if (!res || !res.ok || !res.started) {
					opRunning = false;
					busyId = '';
					setBanner('批量热更新启动失败：' + ((res && res.error) || '未收到有效响应'), 'err', false);
					render();
					return;
				}
				startHotPoll();
			}).catch(function(err) {
				opRunning = false;
				busyId = '';
				setBanner('批量热更新异常：' + err, 'err', false);
				render();
			});
		});
	});

	var card = E('div', { 'class': 'ota-card' }, [
		E('div', { 'class': 'ota-sec-head' }, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap' }, [
				E('h3', { 'class': 'ota-sec-title' }, '⚡ ZWRT 插件在线热更新'),
				summaryPill
			]),
			E('div', { 'class': 'ota-hot-head-ctrl' }, [
				E('div', { 'class': 'ota-seg' }, [ btnFilterAll, btnFilterUpd ]),
				E('div', { 'class': 'ota-seg' }, [ btnRel, btnMain ]),
				btnApplyAll,
				btnCheck
			])
		]),
		banner,
		grid,
		footNote
	]);

	if (opRunning) {
		applyOperationSnapshot(data.operation);
		startHotPoll();
	}
	render();

	return {
		card: card,
		setDisabled: function(flag) {
			var next = !!flag;
			if (pageDisabled !== next) {
				pageDisabled = next;
				render();
			}
		},
		updateData: function(fresh) {
			if (!fresh || !Array.isArray(fresh.plugins))
				return;
			data = fresh;
			channel = (data.channel === 'main') ? 'main' : 'release';
			if (data.operation && data.operation.state === 'running') {
				applyOperationSnapshot(data.operation);
				startHotPoll();
			}
			render();
		}
	};
}

return view.extend({
	load: function() {
		var cached = readOtaCache();
		if (cached && cached.st) {
			return Promise.resolve([
				cached.st,
				cached.plugins || { plugins: [] },
				cached.script || { enabled: false, content: '', last_log: '' },
				cached.hot || { ok: true, checked_at: 0, channel: 'release', updates_count: 0, plugins: [] },
				true
			]);
		}
		/* 首次冷进入仅等待轻量状态与脚本元数据，插件扫描与热更新列表异步回填，避免首屏卡顿 */
		return Promise.all([
			callStatus(),
			callScriptGet().catch(function() { return { enabled: false, content: '', last_log: '' }; })
		]).then(function(res) {
			writeOtaCache({ st: res[0], script: res[1] });
			return [
				res[0],
				{ plugins: [] },
				res[1],
				{ ok: true, checked_at: 0, channel: 'release', updates_count: 0, plugins: [] },
				false,
				true
			];
		});
	},

	render: function(loaded) {
		loadStylesheet();

		var st = (loaded && loaded[0]) || {};
		var fromCache = !!(loaded && loaded[4]);
		var needDeferred = !!(loaded && loaded[5]);
		var state = {
			plugins: (loaded && loaded[1] && loaded[1].plugins) || [],
			script: (loaded && loaded[2]) || { enabled: false, content: '', last_log: '' },
			keepMode: st.keep_mode || (st.keep_config === false ? 'wipe' : 'custom')
		};
		var latest = null;
		var prefix = st.tag_prefix || 'ZWRT-';
		var customMsg = '';
		var customMsgErr = false;
		var lastDlBytes = 0;
		var lastDlTs = 0;
		var dlSpeedText = '';
		var rebootGuardian = createRebootGuardian();

		var hero = buildHeroSection();
		var version = buildVersionSection();
		var pipeline = buildPipelineSection();
		var summaryKeepVal = E('strong', {}, modeLabel(state.keepMode));
		var summaryImgVal = E('strong', {}, '0 个');
		var summaryHotVal = E('strong', {}, '免重启热更');
		var tabHotBadge = E('span', { 'class': 'ota-tab-badge', 'style': 'display:none' }, '');

		var hotUpdate = buildHotUpdateSection(loaded && loaded[3], function(cnt, checked) {
			if (cnt > 0) {
				tabHotBadge.textContent = String(cnt);
				tabHotBadge.style.display = '';
				summaryHotVal.textContent = cnt + ' 个可更新';
				summaryHotVal.className = 'is-accent';
			} else {
				tabHotBadge.style.display = 'none';
				summaryHotVal.textContent = checked ? '全部最新' : '免重启热更';
				summaryHotVal.className = '';
			}
		});
		var bottom = buildBottomSection(st);
		var backup = buildCustomBackupSection(state, {
			onModeUpdated: function(mode) {
				hero.btnKeep.textContent = mode === 'full' ? '立即升级（整份配置）' : '立即升级（按已选保留）';
				summaryKeepVal.textContent = modeLabel(mode);
			},
			onKeepSaved: function(mode) {
				bottom.chkKeep.checked = mode !== 'wipe';
			}
		});

		function setMsg(text, isError) {
			customMsg = text || '';
			customMsgErr = !!isError;
			renderHeroSub();
		}

		function renderHeroSub() {
			if (customMsg) {
				hero.sub.textContent = customMsg;
				hero.sub.className = 'ota-sub' + (customMsgErr ? ' is-err' : '');
				return;
			}
			if (st.enabled === false) {
				hero.sub.textContent = '可通过 UCI enabled 开关重新启用；命令行 zwrt-ota 仍可手动操作。';
				hero.sub.className = 'ota-sub';
				return;
			}
			if (latest && latest.checked_at) {
				hero.sub.textContent = '上次检查：' + fmtTime(latest.checked_at) +
					(latest.update ? ' · 检测到新版本，建议先点击「下载并校验」' : ' · 当前已与最新正式版一致');
				hero.sub.className = 'ota-sub';
				return;
			}
			hero.sub.textContent = '版本信息与 SHA-256 来自 api.github.com，升级前强制执行七项刷前安全预检。';
			hero.sub.className = 'ota-sub';
		}

		function renderLatestMeta(info) {
			version.newMeta.innerHTML = '';
			if (!info || !info.latest)
				return;
			if (info.size)
				version.newMeta.appendChild(E('span', { 'class': 'ota-chip' }, mb(info.size)));
			if (info.sha256) {
				var fullSha = String(info.sha256);
				var shaBtn = E('button', {
					'type': 'button',
					'class': 'ota-chip ota-chip-copy',
					'title': '点击复制完整 SHA-256：' + fullSha
				}, 'sha256: ' + fullSha.substring(0, 12) + '…');
				shaBtn.addEventListener('click', function() {
					copyText(fullSha, shaBtn, '已复制 SHA-256');
				});
				version.newMeta.appendChild(shaBtn);
			}
			if (info.release_notes) {
				var notesBtn = E('button', {
					'type': 'button',
					'class': 'ota-chip ota-chip-copy',
					'title': '查看该固件版本的更新日志'
				}, '更新日志');
				notesBtn.addEventListener('click', function() {
					openFirmwareNotesModal(info, st.repo || '', prefix);
				});
				version.newMeta.appendChild(notesBtn);
			}
			if (st.repo)
				version.newMeta.appendChild(E('span', { 'class': 'ota-chip' }, st.repo));
		}

		function rebuildRollback(busy, disabled) {
			var cur = st.current || '';
			var imgs = (st.images || []).filter(function(t) { return t && t !== cur; });
			var otaUsed = st.storage && st.storage.ota_used_kb ? (' · ' + kbHuman(st.storage.ota_used_kb)) : '';
			bottom.imgCountPill.textContent = imgs.length + ' 个本地镜像' + otaUsed;
			summaryImgVal.textContent = imgs.length + ' 个';
			bottom.imgListWrap.innerHTML = '';
			if (imgs.length === 0) {
				bottom.imgListWrap.appendChild(E('div', { 'class': 'ota-img-empty' },
					'暂无可回滚的本地镜像（下载过的其它版本会自动保留在本地目录）'));
				return;
			}
			imgs.forEach(function(tag) {
				var btn = E('button', {
					'type': 'button',
					'class': 'ota-btn ota-btn-sm',
					'disabled': (disabled || busy) ? 'disabled' : null
				}, '回滚此版本');
				btn.addEventListener('click', function() {
					var rbMode = bottom.chkKeep.checked ? (state.keepMode === 'wipe' ? 'custom' : state.keepMode) : 'wipe';
					openPreflightUpgradeModal(
						'刷前检查与确认回滚',
						'即将回滚到 ' + shortTag(tag, prefix) + '（保留策略：' + modeLabel(rbMode) + '）。',
						tag,
						rbMode,
						rbMode === 'wipe'
					).then(function(ok) {
						if (ok)
							callUpgradeTag(tag, rbMode !== 'wipe', rbMode).then(function(r) { taskAccepted(r, 'upgrade', tag); }).catch(taskFailed);
					});
				});
				var btnDel = E('button', {
					'type': 'button',
					'class': 'ota-btn ota-btn-sm ota-btn-danger',
					'title': '删除该本地镜像释放空间',
					'disabled': (disabled || busy) ? 'disabled' : null
				}, '删除');
				btnDel.addEventListener('click', function() {
					openSimpleConfirmModal('删除本地镜像', '确认删除本地缓存的镜像 ' + shortTag(tag, prefix) + ' 以释放空间？（不会影响当前运行系统）', '确认删除', true).then(function(ok) {
						if (!ok) return;
						btnDel.disabled = true;
						callDeleteImage(tag).then(function(r) {
							if (!r || !r.ok) {
								setMsg('删除失败：' + ((r && r.error) || '未知错误'), true);
								return;
							}
							setMsg('已清理本地镜像 ' + shortTag(tag, prefix), false);
							return callStatus().then(applyStatus);
						}).catch(taskFailed);
					});
				});
				bottom.imgListWrap.appendChild(E('div', { 'class': 'ota-img-row' }, [
					E('div', { 'style': 'min-width:0' }, [
						E('div', { 'class': 'ota-img-name', 'title': tag }, shortTag(tag, prefix)),
						E('div', { 'class': 'ota-ver-full' }, tag)
					]),
					E('div', { 'style': 'display:flex;gap:6px;flex-shrink:0' }, [ btn, btnDel ])
				]));
			});
		}

		function syncSourceInputs(s, force) {
			bottom.sourceSummaryPill.textContent = s.repo || '默认渠道';
			var active = document.activeElement;
			if (force || (active !== bottom.inpRepo && active !== bottom.inpPrefix && active !== bottom.inpAsset)) {
				if (force) {
					bottom.inpRepo.value = s.repo || '';
					bottom.inpPrefix.value = s.tag_prefix || '';
					bottom.inpAsset.value = s.asset_match || '';
				}
			}
		}

		function applyStatus(s) {
			st = s || {};
			prefix = st.tag_prefix || prefix;
			if (st.keep_mode)
				state.keepMode = st.keep_mode;
			syncSourceInputs(st, false);

			version.curShort.textContent = shortTag(st.current, prefix);
			version.curFull.textContent = st.current || '未知版本';
			version.lastBadge.innerHTML = '';
			var lr = fmtLastResult(st.last_result, prefix);
			if (lr)
				version.lastBadge.appendChild(E('span', { 'class': 'ota-pill ' + (lr.ok ? 'is-ok' : 'is-err') }, lr.text));

			if (st.enabled !== false && st.cached && st.cached.latest)
				latest = st.cached;
			else if (!st.cached)
				latest = null;

			var op = st.operation || null;
			var opState = op ? op.state : '';
			var flashing = opState === 'flashing';
			var running = !!st.downloading || opState === 'running' || flashing;
			var disabled = st.enabled === false;
			var target = (latest && latest.latest) || st.downloading || '';
			var ready = !running && !!target && (st.images || []).indexOf(target) >= 0;

			if (st.download_result) {
				var r = String(st.download_result);
				customMsg = r;
				customMsgErr = r.indexOf('failed') === 0;
			}
			if (opState === 'failed') {
				customMsg = (op && op.detail) || '后台任务失败';
				customMsgErr = true;
			}

			if (disabled) {
				latest = null;
				version.newBadge.className = 'ota-pill is-warn';
				version.newBadge.textContent = '已停用';
				version.newShort.textContent = 'OTA 页面已关闭';
				version.newFull.textContent = '—';
				version.newMeta.innerHTML = '';
			}
			else if (latest && latest.latest) {
				version.newShort.textContent = shortTag(latest.latest, prefix);
				version.newFull.textContent = latest.latest;
				renderLatestMeta(latest);
				if (ready) {
					version.newBadge.className = 'ota-pill is-ok';
					version.newBadge.textContent = '已校验就绪';
				}
				else if (latest.update) {
					version.newBadge.className = 'ota-pill is-update';
					version.newBadge.textContent = '可更新';
				}
				else {
					version.newBadge.className = 'ota-pill is-ok';
					version.newBadge.textContent = '已是最新';
				}
			}
			else {
				version.newBadge.className = 'ota-pill';
				version.newBadge.textContent = '待检查';
				version.newShort.textContent = '尚未检查';
				version.newFull.textContent = '—';
				version.newMeta.innerHTML = '';
			}

			if (st.storage && (st.storage.tmp_free_kb > 0 || st.storage.overlay_free_kb > 0)) {
				hero.storagePill.textContent = 'RAM ' + kbHuman(st.storage.tmp_free_kb) + ' · 闪存 ' + kbHuman(st.storage.overlay_free_kb);
				hero.storagePill.style.display = '';
			} else {
				hero.storagePill.style.display = 'none';
			}

			if (st.downloading) {
				var now = Date.now();
				var curBytes = Number(st.download_bytes || 0);
				if (lastDlTs > 0 && now > lastDlTs && curBytes >= lastDlBytes) {
					var bps = (curBytes - lastDlBytes) * 1000 / (now - lastDlTs);
					if (bps >= 1048576) dlSpeedText = (bps / 1048576).toFixed(2) + ' MB/s';
					else if (bps >= 1024) dlSpeedText = Math.round(bps / 1024) + ' KB/s';
				}
				lastDlBytes = curBytes;
				lastDlTs = now;
			} else {
				lastDlBytes = 0;
				lastDlTs = 0;
				dlSpeedText = '';
			}

			if (flashing && !rebootGuardian.isActive()) {
				rebootGuardian.start(target || (latest && latest.latest) || '', prefix);
			}

			var flags = {
				opState: opState,
				flashing: flashing,
				running: running,
				disabled: disabled,
				target: target,
				ready: ready,
				customMsgErr: customMsgErr
			};
			var pct = updatePipelineView(pipeline, st, latest, flags, dlSpeedText);
			updateHeroBanner(hero, st, latest, flags, pct, prefix);
			hotUpdate.setDisabled(disabled || running);
			backup.updateModeIndicators();
			renderHeroSub();
			rebuildRollback(running, disabled);
		}

		function taskFailed(e) {
			setMsg('任务失败：' + e, true);
			applyStatus(st);
		}

		function taskAccepted(r, action, targetTag) {
			if (!r || r.error || !r.started) {
				taskFailed((r && r.error) || '无有效响应');
				return;
			}
			st.operation = { state: 'running', action: action || 'upgrade' };
			setMsg(action === 'download'
				? '后台下载任务已启动，完成后将自动校验 SHA-256。'
				: '刷前检查已通过，后台升级任务正在提交，校验完成后设备将自动重启。', false);
			applyStatus(st);
			if (action === 'upgrade' && targetTag && !rebootGuardian.isActive()) {
				/* 提交刷写后若很快进入 flashing，轮询会自动拉起守护浮层 */
				st._pendingUpgradeTarget = targetTag;
			}
		}

		hero.btnRunPreflight.addEventListener('click', function() {
			pipeline.card.style.display = '';
			pipeline.inlinePfWrap.style.display = '';
			pipeline.inlinePfWrap.innerHTML = '';
			pipeline.inlinePfWrap.appendChild(E('div', { 'class': 'ota-banner' }, '正在运行刷前检查…'));
			var targetTag = (latest && latest.latest) || '';
			callPreflight(targetTag, state.keepMode).then(function(pf) {
				renderPreflightRows(pipeline.inlinePfWrap, pf);
			}).catch(function(e) {
				pipeline.inlinePfWrap.innerHTML = '';
				pipeline.inlinePfWrap.appendChild(E('div', { 'class': 'ota-banner is-err' }, '刷前检查失败：' + e));
			});
		});

		hero.btnCheck.addEventListener('click', function() {
			hero.btnCheck.disabled = true;
			setMsg('正在连接 api.github.com 检查最新版本…', false);
			callCheck().then(function(r) {
				hero.btnCheck.disabled = false;
				if (!r || r.error || !r.latest) {
					setMsg((r && r.error) || '检查失败：未收到有效响应', true);
					applyStatus(st);
					return;
				}
				latest = r;
				st.cached = r;
				setMsg(r.update ? '发现新版本，可点击「下载并校验」' : '当前已是最新正式版', false);
				applyStatus(st);
			}).catch(function(e) {
				hero.btnCheck.disabled = false;
				setMsg('检查失败：' + e, true);
				applyStatus(st);
			});
		});

		hero.btnDownload.addEventListener('click', function() {
			if (!latest || !latest.latest)
				return;
			callDownload(latest.latest).then(function(r) { taskAccepted(r, 'download'); }).catch(taskFailed);
		});

		function upgradeLatest(forceWipe) {
			var tag = latest && latest.latest;
			if (!tag)
				return;
			var useMode = forceWipe ? 'wipe' : (state.keepMode === 'wipe' ? 'custom' : state.keepMode);
			openPreflightUpgradeModal(
				forceWipe ? '刷前检查与清空配置升级' : '刷前检查与确认升级',
				'即将升级到 ' + shortTag(tag, prefix) + '（策略：' + modeLabel(useMode) +
				(backup.chkPostEnable.checked ? ' + 更新后自动执行脚本' : '') + '）。',
				tag,
				useMode,
				useMode === 'wipe'
			).then(function(ok) {
				if (ok)
					callUpgrade(useMode !== 'wipe', tag, useMode).then(function(r) { taskAccepted(r, 'upgrade', tag); }).catch(taskFailed);
			});
		}

		hero.btnKeep.addEventListener('click', function() { upgradeLatest(false); });
		hero.btnWipe.addEventListener('click', function() { upgradeLatest(true); });

		function savePrefs() {
			callSettings(bottom.chkKeep.checked, bottom.chkMirror.checked, bottom.chkAuto.checked);
		}
		bottom.chkKeep.addEventListener('change', function() {
			state.keepMode = bottom.chkKeep.checked ? (state.keepMode === 'full' ? 'full' : 'custom') : 'wipe';
			backup.updateModeIndicators();
			savePrefs();
		});
		bottom.chkMirror.addEventListener('change', savePrefs);
		bottom.chkAuto.addEventListener('change', savePrefs);

		bottom.btnMirrorTest.addEventListener('click', function() {
			bottom.btnMirrorTest.disabled = true;
			bottom.btnMirrorTest.textContent = '测速中…';
			bottom.mirrorResultWrap.style.display = '';
			bottom.mirrorResultWrap.innerHTML = '';
			bottom.mirrorResultWrap.appendChild(E('span', { 'class': 'ota-mirror-note' }, '正在并发探测 GitHub 直连与加速镜像延迟…'));
			callMirrorTest().then(function(res) {
				bottom.btnMirrorTest.disabled = false;
				bottom.btnMirrorTest.textContent = '测速优选';
				bottom.mirrorResultWrap.innerHTML = '';
				var list = (res && Array.isArray(res.results)) ? res.results : [];
				if (!list.length) {
					bottom.mirrorResultWrap.appendChild(E('span', { 'class': 'ota-mirror-note' }, (res && res.error) || '测速无返回'));
					return;
				}
				list.forEach(function(item) {
					var isBest = res.best && item.id === res.best;
					var txt = item.label.replace(/^https?:\/\//, '').replace(/\/$/, '') + ' · ' +
						(item.ok ? (item.latency_ms + 'ms') : '超时');
					bottom.mirrorResultWrap.appendChild(E('span', {
						'class': 'ota-chip' + (isBest ? ' is-hot-new' : '') + (!item.ok ? ' is-mirror-fail' : '')
					}, (isBest ? '★ ' : '') + txt));
				});
			}).catch(function(e) {
				bottom.btnMirrorTest.disabled = false;
				bottom.btnMirrorTest.textContent = '测速优选';
				bottom.mirrorResultWrap.innerHTML = '';
				bottom.mirrorResultWrap.appendChild(E('span', { 'class': 'ota-mirror-note' }, '测速异常：' + e));
			});
		});

		function saveSource(repoVal, prefixVal, assetVal) {
			bottom.sourceNote.textContent = '保存中…';
			callSetSource(repoVal, prefixVal, assetVal).then(function(r) {
				if (!r || r.error) {
					bottom.sourceNote.textContent = (r && r.error) || '保存失败';
					return;
				}
				latest = null;
				bottom.sourceNote.textContent = '✓ 已更新渠道，请点击「检查更新」刷新';
				callStatus().then(function(s) {
					syncSourceInputs(s || {}, true);
					applyStatus(s);
				});
			}).catch(function(e) {
				bottom.sourceNote.textContent = '保存异常：' + e;
			});
		}
		bottom.btnSaveSource.addEventListener('click', function() {
			saveSource(bottom.inpRepo.value.trim(), bottom.inpPrefix.value.trim(), bottom.inpAsset.value.trim());
		});
		bottom.btnResetSource.addEventListener('click', function() {
			saveSource('', '', '');
		});

		poll.add(function() {
			return callStatus().then(applyStatus);
		}, 3);

		backup.renderPluginGrid();
		applyStatus(st);

		/* 后台异步刷新：SWR 缓存秒开后无缝校准状态，冷进入后异步填充插件与热更新清单 */
		if (fromCache) {
			callStatus().then(function(s) {
				if (s) {
					writeOtaCache({ st: s });
					applyStatus(s);
				}
			}).catch(function() {});
			callScriptGet().then(function(sc) {
				if (sc) writeOtaCache({ script: sc });
			}).catch(function() {});
		}
		if (fromCache || needDeferred) {
			callHotList().then(function(hl) {
				if (hl && Array.isArray(hl.plugins)) {
					writeOtaCache({ hot: hl });
					hotUpdate.updateData(hl);
				}
			}).catch(function() {});
			callPlugins().then(function(pl) {
				if (pl && Array.isArray(pl.plugins)) {
					state.plugins = pl.plugins;
					writeOtaCache({ plugins: pl });
					backup.renderPluginGrid();
				}
			}).catch(function() {});
		}

		/* ---- Clean 3-Tab Shell (Firmware / Hot-Update / Backup & Settings) ---- */
		var hashTab = (window.location.hash || '').replace(/^#/, '');
		var activeTab = (hashTab === 'hot' || hashTab === 'settings') ? hashTab : 'firmware';
		var tabBtnFw = E('button', { 'type': 'button', 'class': 'ota-tab-btn is-active', 'role': 'tab', 'aria-selected': 'true' }, '固件升级');
		var tabBtnHot = E('button', { 'type': 'button', 'class': 'ota-tab-btn', 'role': 'tab', 'aria-selected': 'false' }, [ '组件热更新', tabHotBadge ]);
		var tabBtnCfg = E('button', { 'type': 'button', 'class': 'ota-tab-btn', 'role': 'tab', 'aria-selected': 'false' }, '备份与设置');

		var fwMainCard = E('div', { 'class': 'ota-card ota-fw-main' }, [
			hero.card,
			version.card
		]);

		var summaryStrip = E('div', { 'class': 'ota-summary-strip' }, [
			E('button', { 'type': 'button', 'class': 'ota-sum-item', 'click': function() { switchMainTab('settings'); } }, [
				E('span', { 'class': 'ota-sum-lbl' }, '保留策略'),
				summaryKeepVal
			]),
			E('button', { 'type': 'button', 'class': 'ota-sum-item', 'click': function() { switchMainTab('settings'); } }, [
				E('span', { 'class': 'ota-sum-lbl' }, '本地镜像'),
				summaryImgVal
			]),
			E('button', { 'type': 'button', 'class': 'ota-sum-item', 'click': function() { switchMainTab('hot'); } }, [
				E('span', { 'class': 'ota-sum-lbl' }, '组件热更新'),
				summaryHotVal
			])
		]);

		var paneFw = E('div', { 'class': 'ota-pane' }, [
			fwMainCard,
			pipeline.card,
			summaryStrip
		]);
		var paneHot = E('div', { 'class': 'ota-pane', 'style': 'display:none' }, [
			hotUpdate.card
		]);
		var snapshots = buildSnapshotsSection(setMsg);
		var paneCfg = E('div', { 'class': 'ota-pane', 'style': 'display:none' }, [
			backup.card,
			snapshots.card,
			bottom.grid
		]);

		function switchMainTab(id) {
			activeTab = id;
			try {
				if (window.history && window.history.replaceState)
					window.history.replaceState(null, '', '#' + id);
			} catch (e) {}
			var map = [
				['firmware', tabBtnFw, paneFw],
				['hot', tabBtnHot, paneHot],
				['settings', tabBtnCfg, paneCfg]
			];
			map.forEach(function(item) {
				var on = item[0] === activeTab;
				item[1].classList.toggle('is-active', on);
				item[1].setAttribute('aria-selected', on ? 'true' : 'false');
				item[2].style.display = on ? '' : 'none';
			});
			if (activeTab === 'settings')
				snapshots.ensureLoaded();
		}

		tabBtnFw.addEventListener('click', function() { switchMainTab('firmware'); });
		tabBtnHot.addEventListener('click', function() { switchMainTab('hot'); });
		tabBtnCfg.addEventListener('click', function() { switchMainTab('settings'); });
		if (activeTab !== 'firmware') switchMainTab(activeTab);

		var navBar = E('div', { 'class': 'ota-nav-bar', 'role': 'tablist', 'aria-label': 'OTA 功能分区' }, [
			E('div', { 'class': 'ota-nav-tabs' }, [ tabBtnFw, tabBtnHot, tabBtnCfg ])
		]);

		return E('div', { 'class': 'ota-page' }, [
			navBar,
			paneFw,
			paneHot,
			paneCfg
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
